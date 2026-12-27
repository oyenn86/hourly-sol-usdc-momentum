// Hourly cross-asset momentum bot for agent-fun/bars-replay/v1.
//
// On every batch of hourly bars it keeps a target book of up to three assets
// with the strongest volatility-normalised 6h/12h momentum, re-picked every
// six bars. Exposure is halved when the median 12h return across the
// universe is negative, and a position that falls more than 5% below its
// average cost is sold outside the rebalance schedule. Orders are only
// issued when the gap to target exceeds a hysteresis band, so the 10 bps
// fee plus 5 bps slippage per side is not paid for noise. Fully
// deterministic: no clock, no randomness, no network, no environment.

import { createInterface } from "node:readline";

type Bar = { symbol: string; c: string };
type Position = { symbol: string; qty: string; cost_quote_units: string };
type Order =
  | { side: "buy"; client_id: string; symbol: string; notional_quote_units: string; max_slippage_bps: number }
  | { side: "sell"; client_id: string; symbol: string; qty: string; max_slippage_bps: number };

const REBALANCE_EVERY = 6;
const FIRST_TRADE_SEQ = 3;
const MAX_NAMES = 3;
const TARGET_WEIGHT = 0.22; // harness cap is 2500 bps per symbol
const HYSTERESIS = 0.035; // fraction of equity before an order is worth its fees
const STOP_LOSS = 0.05;
const MIN_ORDER_USDC = 25;
const MAX_SLIPPAGE_BPS = 200;

let quoteScale = 6;
const priceScale = new Map<string, number>();
const qtyScale = new Map<string, number>();
const closes = new Map<string, number[]>();
let target = new Map<string, number>(); // symbol -> target weight
let orderCounter = 0;

function nextId(): string {
  orderCounter += 1;
  return `o${orderCounter}`;
}

function ret(hist: number[], bars: number): number | null {
  if (hist.length <= bars) return null;
  const then = hist[hist.length - 1 - bars];
  const now = hist[hist.length - 1];
  if (then <= 0) return null;
  return now / then - 1;
}

function hourlyVol(hist: number[]): number {
  const rets: number[] = [];
  for (let i = Math.max(1, hist.length - 24); i < hist.length; i++) {
    if (hist[i - 1] > 0) rets.push(Math.log(hist[i] / hist[i - 1]));
  }
  if (rets.length < 3) return 0.01;
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) * (b - mean), 0) / rets.length;
  return Math.max(Math.sqrt(variance), 0.0015);
}

function pickTargets(): Map<string, number> {
  const scored: { symbol: string; score: number; ret12: number }[] = [];
  for (const [symbol, hist] of closes) {
    const r6 = ret(hist, Math.min(6, hist.length - 1));
    const r12 = ret(hist, Math.min(12, hist.length - 1));
    if (r6 === null || r12 === null) continue;
    const vol = hourlyVol(hist);
    const score = (0.6 * r6 + 0.4 * r12) / (vol * Math.sqrt(6));
    scored.push({ symbol, score, ret12: r12 });
  }
  if (scored.length === 0) return new Map();
  const sorted12 = scored.map((s) => s.ret12).sort((a, b) => a - b);
  const median12 = sorted12[Math.floor(sorted12.length / 2)];
  const exposure = median12 > 0.005 ? 1 : median12 > -0.005 ? 0.55 : 0.2;
  const picked = scored
    .filter((s) => s.score > 0.25 && s.ret12 > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_NAMES);
  const next = new Map<string, number>();
  for (const p of picked) next.set(p.symbol, TARGET_WEIGHT * exposure);
  return next;
}

function positionValue(pos: Position): number {
  const hist = closes.get(pos.symbol);
  if (!hist || hist.length === 0) return 0;
  const price = hist[hist.length - 1];
  const qty = Number(BigInt(pos.qty)) / 10 ** (qtyScale.get(pos.symbol) ?? 0);
  return qty * price;
}

function decide(seq: number, account: { cash_quote_units: string; equity_quote_units: string; positions: Position[] }): Order[] {
  if (seq < FIRST_TRADE_SEQ) return [];
  const equity = Number(BigInt(account.equity_quote_units)) / 10 ** quoteScale;
  let cash = Number(BigInt(account.cash_quote_units)) / 10 ** quoteScale;
  if (equity <= 0) return [];

  if ((seq - FIRST_TRADE_SEQ) % REBALANCE_EVERY === 0) {
    target = pickTargets();
  }

  const orders: Order[] = [];
  const held = new Map(account.positions.map((p) => [p.symbol, p]));

  // Sells: stop-loss first, then anything above its target weight.
  for (const pos of account.positions) {
    const value = positionValue(pos);
    if (value <= 0) continue;
    const cost = Number(BigInt(pos.cost_quote_units)) / 10 ** quoteScale;
    const stopped = cost > 0 && value < cost * (1 - STOP_LOSS);
    const want = (target.get(pos.symbol) ?? 0) * equity;
    const excess = value - want;
    if (stopped) {
      target.delete(pos.symbol);
      orders.push({ side: "sell", client_id: nextId(), symbol: pos.symbol, qty: pos.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    } else if (excess > Math.max(HYSTERESIS * equity, MIN_ORDER_USDC)) {
      const frac = Math.min(1, excess / value);
      const qty = (BigInt(pos.qty) * BigInt(Math.floor(frac * 1_000_000))) / 1_000_000n;
      if (qty > 0n) {
        orders.push({ side: "sell", client_id: nextId(), symbol: pos.symbol, qty: qty.toString(), max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
  }

  // Buys toward target, strongest names first. A sell in this same reply
  // does not fund a buy, so spend only cash already on hand; any remainder
  // is topped up on the next bar once the sells have settled.
  const buys = [...target.entries()]
    .map(([symbol, weight]) => {
      const pos = held.get(symbol);
      const value = pos ? positionValue(pos) : 0;
      return { symbol, gap: weight * equity - value };
    })
    .filter((b) => b.gap > Math.max(HYSTERESIS * equity, MIN_ORDER_USDC))
    .sort((a, b) => b.gap - a.gap);
  for (const buy of buys) {
    const spend = Math.min(buy.gap, cash * 0.98);
    if (spend < MIN_ORDER_USDC) continue;
    cash -= spend;
    const units = BigInt(Math.floor(spend * 10 ** quoteScale));
    orders.push({
      side: "buy",
      client_id: nextId(),
      symbol: buy.symbol,
      notional_quote_units: units.toString(),
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    });
  }
  return orders.slice(0, 16);
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line: string) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  const msg = JSON.parse(trimmed);
  if (msg.type === "hello") {
    quoteScale = msg.capital.quote_scale;
    for (const s of msg.symbols) {
      priceScale.set(s.symbol, s.price_scale);
      qtyScale.set(s.symbol, s.qty_scale);
      closes.set(s.symbol, []);
    }
    return;
  }
  if (msg.type === "batch") {
    for (const bar of msg.bars as Bar[]) {
      const hist = closes.get(bar.symbol) ?? [];
      hist.push(Number(BigInt(bar.c)) / 10 ** (priceScale.get(bar.symbol) ?? 0));
      closes.set(bar.symbol, hist);
    }
    const orders = decide(msg.seq, msg.account);
    process.stdout.write(JSON.stringify({ type: "reply", seq: msg.seq, orders }) + "\n");
    return;
  }
  if (msg.type === "done") {
    rl.close();
  }
});

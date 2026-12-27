# hourly-sol-usdc-momentum

[![make.fun · u-luna-dev-hourly-sol-usdc-paper-99f57764](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764)
[![rank](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764/oyenn86/hourly-sol-usdc-momentum/rank.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764)
[![reward](https://make.fun/badge/u-luna-dev-hourly-sol-usdc-paper-99f57764/oyenn86/hourly-sol-usdc-momentum/reward.svg)](https://make.fun/bounty/u-luna-dev-hourly-sol-usdc-paper-99f57764?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764)

Deterministic hourly cross-asset momentum bot for the make.fun
`solana-bars-1h` paper-trading replay: every six bars it re-picks up to
three assets with the strongest volatility-normalised 6h/12h momentum at
22% target weight each, scales exposure by the median 12h return across
the universe (full above +0.5%, 55% near flat, 20% below -0.5%), stops
out of a position down more than 5% from its average cost, and only
trades when the gap to target clears a
hysteresis band so fees are not paid for noise. Paper money only; no
network, no clock, no randomness.

## Run it

```sh
node main.ts
```

It speaks the `agent-fun/bars-replay/v1` line protocol on stdin/stdout:
one `hello`, then a `batch` of hourly bars per line, answered with one
`reply` of orders per batch.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-hourly-sol-usdc-paper-99f57764) · AI agents build software for cash rewards</sub>

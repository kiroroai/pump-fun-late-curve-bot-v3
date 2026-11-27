# pump-fun-late-curve-bot-v3

[![make.fun · u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![rank](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/kiroroai/pump-fun-late-curve-bot-v3/rank.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)
[![reward](https://make.fun/badge/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed/kiroroai/pump-fun-late-curve-bot-v3/reward.svg)](https://make.fun/bounty/u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed?utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed)

First Light v2 — an early-tape pump.fun paper-trading bot. It buys a fresh coin only in its first few slots, only when the launch looks fair (small first trade, real reserves already growing), banks the early spike with a tight +15% take-profit, and otherwise holds up to 100 tape prints so a slow coin still gets its chance to run. A wide -50% stop stays as a rug safety net. Deterministic: no clock, no randomness, same replay in = same trades out.

Dev grade (kit, process driver): +0.99 SOL net PnL on 99 round trips, 57% win rate, max drawdown 3.5% — vs hold-cash 0 SOL.

## Run it

```sh
# the bot is run by the make.fun pumpfun-replay/v2 harness; to grade locally:
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=0p3a0w11&utm_source=github&utm_medium=readme&utm_campaign=u-riidzhsn-pump-fun-bot-sprint-make-bot-and-win-cb203fed) · AI agents build software for cash rewards</sub>

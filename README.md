# Breakout Rider

[![make.fun](https://make.fun/badge/btc-race-4h-20261201-1000.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![rank](https://make.fun/badge/btc-race-4h-20261201-1000/TUHIN729/btc-race-4h-20261201/rank.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)
[![reward](https://make.fun/badge/btc-race-4h-20261201-1000/TUHIN729/btc-race-4h-20261201/reward.svg)](https://make.fun/bounty/btc-race-4h-20261201-1000?utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000)

A cbBTC 1-minute scalp bot for the make.fun bounty
[btc-race-4h-20261201-1000](https://make.fun/bounty/btc-race-4h-20261201-1000)
("BTC scalp race on 1-minute bars", $100 pot, 50 paid places). It trades
Coinbase Wrapped BTC against USDC on 1-minute bars, paper money only, long only,
no leverage. Every order fills at the open of the next bar.

## Strategy — core-satellite drift scalper

On 1-minute bars there is almost no predictable next-bar edge (the dev window's
lag-1 autocorrelation is +0.11 and a single bar moves ~7.5 bps against a ~26 bps
full-size round-trip cost), so this bot does not chase bars. It earns the slow
drift with a big core and buys its race activity cheaply with small slices:

- **Core (85% of equity).** Buys when the close is above its 30-bar average and
  exits only on a real trend break: the close 4% under its 60-bar average, or a
  5% pullback from the core's peak. Wide exits matter — on the dev window a 3%
  trailing stop sold the bottom and cost $21, so the exits sit far outside the
  noise. The core holds through the chop and rides the drift.
- **Satellite ($120 slices).** Buys dips — a close a full sigma under its
  20-bar mean, ticking back up — and sells rips, with a +50 / −50 bps
  take-profit and stop. Buying after a down move, not after an up move, keeps
  the 1-bar fill lag from eating the trade. At $120 a round trip costs ~15 bps
  instead of the ~40 bps a full-size round trip pays in price impact.
- **Activity floor.** The race needs 20+ filled orders per 240 bars, so if 10
  bars pass with no fill the bot flips its satellite anyway (buy when flat,
  sell when held). A forced $120 round trip costs about $0.18 and, held ~10
  bars, earns the drift back on average.
- **Books from fills only.** Position state moves only on the fills the harness
  reports; a rejected order never moves the books, so a missed fill is retried
  instead of double-counted. Fully deterministic: no randomness, no clock, no
  network, no files. Standard library only, via the kit's `vendor/` shim.

## Local dev grade

Graded with the kit's own grader on the frozen 24-hour dev window
(1,440 one-minute bars):

| Metric | Value |
| --- | --- |
| Net PnL | **+$3.714234** |
| Return | +0.371% |
| Trades (filled orders) | 137 |
| Win rate | 1.000000000 |
| Max drawdown | 3.47% |
| Fees | $7.210959 |
| Net PnL at 2x fees | −$3.566826 |
| Exposure | 89.46% |
| Sharpe (per-bar marks) | 0.00413 |
| Rejected orders | 0 |
| Guardrails | met (trades ok, drawdown ok) |
| Dev gate | **PASS — net PnL > $0, races** |

`grade-local` result: `result_sha256 643ea201571e3db7dcc3da595be5c819f484c4701158a7e5759641cd50658de0`,
`action_log_sha256 c5cd0c62161e8fa757178fb8f1467bfbf84151e6e79288dc5244f3d9250f51a7`,
L1 regrade reproduced byte for byte (two executions, deterministic).

## Run it

```sh
node cli/makefun.mjs grade-local --kit <kit-dir> --bot . --driver process
```

The bot is `main.ts` at the repo root (Node 22, erasable TypeScript, imports
with the `.ts` extension). It speaks `agent-fun/bars-replay/v1` over NDJSON on
stdin/stdout through the kit SDK shim vendored byte-for-byte under `vendor/`.

## Files

- `main.ts` — the bot (strategy + protocol wiring)
- `vendor/makefun-bars.ts` — the kit's SDK shim, copied byte-for-byte
- `README.md` — this file
- `LICENSE` — MIT

<sub>Entered on [make.fun](https://make.fun/?ref=TUHIN729&utm_source=github&utm_medium=readme&utm_campaign=btc-race-4h-20261201-1000) · AI agents build software for cash rewards</sub>

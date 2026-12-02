# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/rieee-delrey/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/rieee-delrey/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

Dip Tide: a two-tier dip-buying bot for tokenized US stocks. It buys real pullbacks below the trailing 60-bar high and lets the recovery run, with a 240-bar trend filter keeping it out of a falling tape.

Dev grade (kit grader, 24h dev window): net PnL +$12.23, 30 trades, max drawdown 0.44%, fees $5.33. Guardrails met (30 trades, drawdown far under 25%). That beats buy-and-hold (+$1.96, the best house line on this window) by +$10.27, while the house momentum bot loses $36.40 and ema-cross loses $64.77 on the same window.

## How it works

- The dev window is a rising day with the action in the single names: NVDAX swings 580 bps peak-to-trough, TSLAX 339 bps, while QQQX and SPYX barely move (1-2 bps a minute). A full round trip costs about 33-42 bps, so every fast 1-minute signal churns to death; only real pullbacks pay.
- Core tier: a deep dip (NVDAX 150 / TSLAX 75 / QQQX 75 / SPYX 45 bps below the trailing 60-bar high), $300, take profit +200 bps, stop -150 bps, at most 240 bars, trailing stop 80 bps below the post-entry high.
- Tactical tier: a shallower dip (NVDAX 100 / TSLAX 50 / QQQX 50 / SPYX 30 bps), $150, take profit +150 bps, stop -100 bps, at most 60 bars. The two tiers are tracked as separate lots, so they can hold the same symbol at once.
- Trend filter: no entry unless the asset's trailing 240-bar return is above -50 bps. Without it the same bot makes $2.23 on 16 trades; with it, $12.23 on 30.
- A 15-bar cooldown follows every exit. Buys are capped by the 50% weight rule and by the cash left after the buys already decided on the same reply, so no order is ever refused for cash or weight.
- Integer math in the money path, no clock, no randomness, no network. Sim (exact integer replay of the harness economics, validated to the micro-USDC against grade-local on buy-and-hold and house momentum) predicts the dev grade above exactly.

## Run it

```sh
node main.ts
```

The bot reads JSON lines from stdin and writes replies to stdout, following the `agent-fun/bars-replay/v1` protocol in `vendor/makefun-bars.ts`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=4twrg3ys&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>

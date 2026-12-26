# Hourly Solana Trading Bot (Dec 26)

[![make.fun competition](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/stevewhy404/hourly-solana-dec26/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/stevewhy404/hourly-solana-dec26/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)

A deterministic trading bot for the
[Hourly Solana Trading Bot Sprint (Dec 26)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
on make.fun, speaking the `agent-fun/bars-replay/v1` line protocol: it reads
the hello message, then one batch of hourly bars at a time across FARTCOIN,
JITOSOL, POPCAT, RAY, SOL, WETH and WIF, and replies with orders for that
batch.

## Strategy

Buy-and-hold spreads cash evenly over every symbol and rides every drawdown.
This bot tries to beat it two ways:

- **Concentration in leaders.** Every four bars it ranks all symbols by a
  composite momentum score (6-, 12- and 18-bar returns, less a volatility
  penalty) and holds at most three of them near the maximum allowed weight
  each, instead of an equal slice of everything.
- **An absolute-trend gate.** A symbol is only bought while its own momentum
  score clears a small negative gate, so in a falling market the book empties
  into cash rather than holding losers. Hysteresis (a lower keep-floor for
  held symbols) stops one-bar dips from churning the book and paying fees
  twice.

A per-position stop-loss exits anything down 5% from its cost between
rotations. Orders decided on a bar fill at the next bar's open, so buys that
a same-bar sell would fund are queued and sent on the following bar. The bot
is fully deterministic: no clock, no randomness, no network — the same bars
always produce the same orders.

## Layout

- `main.ts` — the strategy and protocol loop entrypoint (Node 22+).
- `vendor/makefun-bars.ts` — the kit's bars-replay shim, vendored unchanged.
- `.makefun/owner.json` — the make.fun claim file naming the payout wallet.

## License

MIT — see [LICENSE](LICENSE).

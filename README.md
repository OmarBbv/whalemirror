# WhaleMirror

Copy Hyperliquid whales in one click. Static site (Vite + TypeScript) on GitHub Pages.

- `scripts/build-data.mjs` (every 15 min in Actions): leaderboard → top whales → live positions → `public/data/*.json`, posts big moves to Telegram.
- `src/trade.ts`: non-custodial trading. The user approves an in-browser agent key (cannot withdraw) and a builder fee cap. Orders carry the builder code (`vars.BUILDER_ADDRESS`, fee 0.04%).

Repo variables: `BUILDER_ADDRESS`, `TG_CHANNEL`. Secret: `TG_BOT_TOKEN`.

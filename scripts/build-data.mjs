// Builds public/data/*.json for the static site and posts whale moves to Telegram.
// Runs in GitHub Actions on a schedule. Node 22.18+ (imports TypeScript directly).
import { mkdir, writeFile } from "node:fs/promises";
import { parseLeaderboardRow, selectWhales, parsePosition, consensus, diffPositions, usd, shortAddr, px } from "../src/lib.ts";

const INFO = "https://api.hyperliquid.xyz/info";
const LEADERBOARD = "https://stats-data.hyperliquid.xyz/Mainnet/leaderboard";
const SITE = process.env.SITE_URL || "https://omarbbv.github.io/whalemirror/";
const LIMIT = Number(process.env.WHALE_LIMIT || 80);
const ALERT_MIN_USD = Number(process.env.ALERT_MIN_USD || 250_000);

async function getJson(url, body) {
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(url, body ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {});
      if (r.ok) return await r.json();
      if (r.status === 404) return null;
      console.warn(url, r.status);
    } catch (e) { console.warn(url, e.message); }
    await new Promise((res) => setTimeout(res, 1500 * (i + 1)));
  }
  throw new Error(`failed ${url}`);
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
}

const lb = await getJson(LEADERBOARD);
const rows = (lb.leaderboardRows || []).map(parseLeaderboardRow);
const whales = selectWhales(rows, { limit: LIMIT });
console.log(`leaderboard rows ${rows.length}, selected ${whales.length}`);

await pool(whales, 6, async (w) => {
  const st = await getJson(INFO, { type: "clearinghouseState", user: w.address });
  w.positions = (st?.assetPositions || []).map(parsePosition).filter((p) => p.szi !== 0).sort((a, b) => b.positionValue - a.positionValue);
  if (st?.marginSummary?.accountValue) w.accountValue = Number(st.marginSummary.accountValue);
});

const prev = await getJson(new URL("data/whales.json", SITE).href).catch(() => null);
const prevAlerts = (await getJson(new URL("data/alerts.json", SITE).href).catch(() => null))?.alerts || [];
const now = new Date().toISOString();
const changes = prev?.whales ? diffPositions(prev.whales, whales, ALERT_MIN_USD) : [];
const alerts = [...changes.map((c) => ({ ...c, at: now })), ...prevAlerts].slice(0, 300);

await mkdir("public/data", { recursive: true });
await writeFile("public/data/whales.json", JSON.stringify({ updatedAt: now, whales, consensus: consensus(whales).slice(0, 40) }));
await writeFile("public/data/alerts.json", JSON.stringify({ updatedAt: now, alerts }));
console.log(`changes ${changes.length}`);

const token = process.env.TG_BOT_TOKEN;
const chat = process.env.TG_CHANNEL;
if (token && chat && changes.length) {
  const verb = { open: "opened", close: "closed", flip: "flipped to", add: "added to", cut: "cut" };
  const emoji = (c) => (c.kind === "close" || c.kind === "cut" ? "⚪️" : c.side === "long" ? "🟢" : "🔴");
  const byAddr = new Map(whales.map((w) => [w.address, w]));
  for (const c of changes.slice(0, 8)) {
    const w = byAddr.get(c.address);
    const text = `${emoji(c)} Whale ${shortAddr(c.address)} ${verb[c.kind]} ${c.side.toUpperCase()} ${c.coin} ${usd(c.usd)} @ ${px(c.px)}\n` +
      (w ? `30d PnL ${usd(w.pnlMonth)} · account ${usd(w.accountValue)}\n` : "") +
      `Mirror it: ${SITE}?w=${c.address}`;
    const r = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, disable_web_page_preview: true }),
    });
    if (!r.ok) console.warn("telegram", r.status, await r.text());
  }
}

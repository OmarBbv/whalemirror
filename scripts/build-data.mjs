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

// ---------- SEO: one static page per whale + sitemap ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const pageCss = "body{margin:0;background:#0b0f14;color:#e6edf3;font:15px/1.5 -apple-system,Segoe UI,Roboto,sans-serif}main{max-width:900px;margin:0 auto;padding:24px}a{color:#3ea6ff}table{width:100%;border-collapse:collapse;margin:16px 0}td,th{padding:8px;border-bottom:1px solid #1f2937;text-align:left}.up{color:#2ecc71}.down{color:#ff5c5c}.btn{display:inline-block;background:#3ea6ff;color:#001;padding:10px 16px;border-radius:8px;font-weight:600;text-decoration:none}.muted{color:#8b98a5}h1,.muted{overflow-wrap:anywhere}.wrap{overflow-x:auto}@media(max-width:600px){main{padding:16px}h1{font-size:22px}td,th{padding:6px;font-size:13px}}";
const urls = [SITE];
await mkdir("public/w", { recursive: true });
for (const w of whales) {
  const label = w.name || shortAddr(w.address);
  const ps = w.positions || [];
  const longUsd = ps.filter((p) => p.szi > 0).reduce((a, p) => a + p.positionValue, 0);
  const shortUsd = ps.filter((p) => p.szi < 0).reduce((a, p) => a + p.positionValue, 0);
  const title = `${label} Hyperliquid positions, PnL and trades (live) | WhaleMirror`;
  const desc = `${label} (${w.address}) on Hyperliquid: 30d PnL ${usd(w.pnlMonth)}, account ${usd(w.accountValue)}, ${ps.length} open positions (${usd(longUsd)} long, ${usd(shortUsd)} short). See live positions and mirror a trade.`;
  const rows = ps.slice(0, 25).map((p) => `<tr><td>${esc(p.coin)}</td><td class="${p.szi > 0 ? "up" : "down"}">${p.szi > 0 ? "LONG" : "SHORT"}</td><td>${usd(p.positionValue)}</td><td>${px(p.entryPx)}</td><td>${p.leverage}x</td><td class="${p.unrealizedPnl >= 0 ? "up" : "down"}">${usd(p.unrealizedPnl)}</td></tr>`).join("");
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><meta name="description" content="${esc(desc)}"><link rel="canonical" href="${SITE}w/${w.address}/">
<meta property="og:title" content="${esc(title)}"><meta property="og:description" content="${esc(desc)}"><style>${pageCss}</style></head>
<body><main><p><a href="../../">🐋 WhaleMirror</a></p><h1>${esc(label)} on Hyperliquid</h1>
<p class="muted">${w.address} · snapshot ${now.slice(0, 16).replace("T", " ")} UTC</p>
<p>30d PnL <b class="${w.pnlMonth >= 0 ? "up" : "down"}">${usd(w.pnlMonth)}</b> · 30d ROI ${(w.roiMonth * 100).toFixed(1)}% · all-time PnL ${usd(w.pnlAllTime)} · account ${usd(w.accountValue)}</p>
<p><a class="btn" href="../../?w=${w.address}">See live positions and mirror a trade →</a></p>
<h2>Open positions</h2>${rows ? `<div class="wrap"><table><tr><th>Market</th><th>Side</th><th>Size</th><th>Entry</th><th>Leverage</th><th>uPnL</th></tr>${rows}</table></div>` : "<p>No open positions right now.</p>"}
<p class="muted">Data from Hyperliquid's public API. Not financial advice. <a href="https://t.me/whalemirror_hl">Telegram alerts</a></p></main></body></html>`;
  await mkdir(`public/w/${w.address}`, { recursive: true });
  await writeFile(`public/w/${w.address}/index.html`, html);
  urls.push(`${SITE}w/${w.address}/`);
}
await writeFile("public/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${u}</loc><lastmod>${now.slice(0, 10)}</lastmod></url>`).join("")}</urlset>\n`);
await writeFile("public/robots.txt", `User-agent: *\nAllow: /\nSitemap: ${SITE}sitemap.xml\n`);
console.log(`seo pages ${whales.length}`);

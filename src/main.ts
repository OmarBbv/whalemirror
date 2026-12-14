import "./style.css";
import { consensus as calcConsensus, px, shortAddr, usd, type Consensus, type Position, type Whale } from "./lib";
import { BUILDER, BUILDER_FEE, connect, info, enableTrading, getMeta, getPositions, hasWallet, marketClose, marketOpen, session, tradingStatus } from "./trade";

type Data = { updatedAt: string; whales: Whale[]; consensus: Consensus[] };
type Alert = { address: string; coin: string; kind: string; side: string; usd: number; px: number; at: string };

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const cls = (n: number) => (n > 0 ? "up" : n < 0 ? "down" : "");
const ago = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000);
  return m < 60 ? `${m}m ago` : m < 1440 ? `${Math.round(m / 60)}h ago` : `${Math.round(m / 1440)}d ago`;
};

let data: Data | null = null;
let tab = "whales";

async function load() {
  const r = await fetch(`data/whales.json?t=${Date.now()}`);
  data = await r.json();
  $("#updated").textContent = data ? `Whale list updated ${ago(data.updatedAt)} · positions load live` : "";
}

function toast(msg: string, kind: "ok" | "err" = "ok") {
  const t = document.createElement("div");
  t.className = `toast ${kind}`;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 6000);
}

// ---------- views ----------

function posChips(ps: Position[] = [], n = 3) {
  if (!ps.length) return `<span class="muted">flat</span>`;
  return ps.slice(0, n).map((p) => `<span class="chip ${p.szi > 0 ? "long" : "short"}">${p.szi > 0 ? "▲" : "▼"} ${esc(p.coin)} ${usd(p.positionValue)}</span>`).join("") + (ps.length > n ? `<span class="muted"> +${ps.length - n}</span>` : "");
}

function renderWhales() {
  if (!data) return;
  const list = [...data.whales].sort((a, b) => Number((b.positions?.length ?? 0) > 0) - Number((a.positions?.length ?? 0) > 0));
  const rows = list.map((w, i) => `
    <tr data-w="${w.address}">
      <td class="muted rank">${i + 1}</td>
      <td class="span2 name"><a href="w/${w.address}/" class="addr">${esc(w.name || shortAddr(w.address))}</a></td>
      <td class="${cls(w.pnlMonth)}">${usd(w.pnlMonth)}</td>
      <td class="${cls(w.roiMonth)}">${(w.roiMonth * 100).toFixed(1)}%</td>
      <td class="${cls(w.pnlWeek)}">${usd(w.pnlWeek)}</td>
      <td>${usd(w.accountValue)}</td>
      <td class="chips span2">${posChips(w.positions)}</td>
    </tr>`).join("");
  $("#view").innerHTML = `
    <p class="lead">The ${data.whales.length} most profitable Hyperliquid traders of the last 30 days (accounts over $250K). Open one to see their live positions and mirror a trade with your own wallet.</p>
    <div class="tablewrap"><table class="grid">
      <thead><tr><th>#</th><th>Trader</th><th>30d PnL</th><th>30d ROI</th><th>7d PnL</th><th>Account</th><th>Biggest positions</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  $("#view").querySelectorAll<HTMLTableRowElement>("tr[data-w]").forEach((tr) => tr.addEventListener("click", (e) => {
    e.preventDefault();
    openWhale(tr.dataset.w!);
  }));
}

function renderConsensus() {
  if (!data) return;
  const list = data.consensus?.length ? data.consensus : calcConsensus(data.whales);
  $("#view").innerHTML = `
    <p class="lead">Where the top ${data.whales.length} whales have their money right now. Bar = share of whale notional that is long.</p>
    <div class="cons">${list.slice(0, 30).map((c) => {
      const longPct = Math.round((100 * c.longUsd) / Math.max(1, c.longUsd + c.shortUsd));
      return `<div class="crow"><b>${esc(c.coin)}</b>
        <div class="bar"><span class="l" style="width:${longPct}%"></span></div>
        <span class="${c.bias > 0 ? "up" : "down"}">${longPct}% long</span>
        <span class="muted">${c.whalesLong}▲ ${c.whalesShort}▼ · ${usd(c.longUsd + c.shortUsd)}</span></div>`;
    }).join("")}</div>`;
}

async function renderMoves() {
  $("#view").innerHTML = `<p class="muted">Loading…</p>`;
  const r = await fetch(`data/alerts.json?t=${Date.now()}`).then((x) => x.json()).catch(() => ({ alerts: [] }));
  const alerts: Alert[] = r.alerts || [];
  $("#view").innerHTML = `
    <p class="lead">Big position changes by tracked whales (over $250K). Also posted live to our Telegram channel.</p>
    ${alerts.length ? `<div class="tablewrap"><table class="grid"><thead><tr><th>When</th><th>Trader</th><th>Move</th><th>Size</th><th>Price</th></tr></thead><tbody>
    ${alerts.slice(0, 100).map((a) => `<tr data-w="${a.address}"><td class="muted">${ago(a.at)}</td><td class="addr">${shortAddr(a.address)}</td>
      <td><span class="chip ${a.kind === "close" || a.kind === "cut" ? "" : a.side}">${esc(a.kind)} ${esc(a.side)} ${esc(a.coin)}</span></td><td>${usd(a.usd)}</td><td>${px(a.px)}</td></tr>`).join("")}
    </tbody></table></div>` : `<p class="muted">No moves recorded yet. Check back in an hour.</p>`}`;
  $("#view").querySelectorAll<HTMLTableRowElement>("tr[data-w]").forEach((tr) => tr.addEventListener("click", () => openWhale(tr.dataset.w!)));
}

async function renderMine() {
  if (!session.address) {
    $("#view").innerHTML = `<p class="lead">Connect your wallet to see and close your Hyperliquid positions.</p><button class="btn" id="c2">Connect wallet</button>`;
    $("#c2").onclick = () => doConnect().then(renderMine);
    return;
  }
  $("#view").innerHTML = `<p class="muted">Loading…</p>`;
  const me = await getPositions(session.address);
  $("#view").innerHTML = `
    <p class="lead">Account value <b>${usd(me.accountValue, 2)}</b> · withdrawable ${usd(me.withdrawable, 2)}.
      ${me.accountValue < 1 ? `Deposit USDC on <a href="https://app.hyperliquid.xyz/" target="_blank" rel="noopener">Hyperliquid</a> first.` : ""}</p>
    ${positionsTable(me.positions, "close")}`;
  bindPositionButtons(me.positions, "close");
}

function positionsTable(ps: Position[], action: "mirror" | "close") {
  if (!ps.length) return `<p class="muted">No open positions.</p>`;
  return `<div class="tablewrap"><table class="grid"><thead><tr><th>Market</th><th>Side</th><th>Size</th><th>Entry</th><th>Lev</th><th>uPnL</th><th>Liq.</th><th></th></tr></thead><tbody>
  ${ps.map((p, i) => `<tr><td class="name"><b>${esc(p.coin)}</b></td><td class="${p.szi > 0 ? "up" : "down"}">${p.szi > 0 ? "LONG" : "SHORT"}</td>
    <td>${usd(p.positionValue)}</td><td>${px(p.entryPx)}</td><td>${p.leverage}x</td>
    <td class="${cls(p.unrealizedPnl)}">${usd(p.unrealizedPnl)} <span class="muted">(${(p.returnOnEquity * 100).toFixed(0)}%)</span></td>
    <td>${p.liquidationPx ? px(p.liquidationPx) : "–"}</td>
    <td class="span2 act"><button class="btn sm ${action === "close" ? "ghost" : ""}" data-i="${i}">${action === "close" ? "Close" : "Mirror"}</button></td></tr>`).join("")}
  </tbody></table></div>`;
}

function bindPositionButtons(ps: Position[], action: "mirror" | "close", whale?: string) {
  document.querySelectorAll<HTMLButtonElement>("button[data-i]").forEach((b) => b.addEventListener("click", async () => {
    const p = ps[Number(b.dataset.i)];
    if (action === "mirror") return mirrorDialog(p, whale!);
    b.disabled = true;
    try {
      const r = await marketClose(p);
      "error" in r ? toast(r.error, "err") : toast(`Closed ${p.coin}`);
      renderMine();
    } catch (e: any) { toast(e.message || String(e), "err"); b.disabled = false; }
  }));
}

async function openWhale(addr: string) {
  history.replaceState(null, "", `?w=${addr}`);
  const w = data?.whales.find((x) => x.address === addr);
  $("#view").innerHTML = `<p><a href="./" id="back">← All whales</a></p><h2 class="addr whale-title">${esc(w?.name || addr)}</h2>
    ${w ? `<p class="stats"><span>30d PnL <b class="${cls(w.pnlMonth)}">${usd(w.pnlMonth)}</b></span><span>30d ROI <b class="${cls(w.roiMonth)}">${(w.roiMonth * 100).toFixed(1)}%</b></span><span>All-time PnL <b class="${cls(w.pnlAllTime)}">${usd(w.pnlAllTime)}</b></span></p>` : ""}
    <p class="muted"><a href="https://app.hyperliquid.xyz/explorer/address/${addr}" target="_blank" rel="noopener">View on explorer ↗</a></p>
    <div id="wpos"><p class="muted">Loading live positions…</p></div>`;
  $("#back").onclick = (e) => { e.preventDefault(); history.replaceState(null, "", "./"); show("whales"); };
  try {
    const st = await getPositions(addr);
    st.positions.sort((a, b) => b.positionValue - a.positionValue);
    $("#wpos").innerHTML = `<p>Account <b>${usd(st.accountValue)}</b> · ${st.positions.length} open positions (live)</p>${positionsTable(st.positions, "mirror")}`;
    bindPositionButtons(st.positions, "mirror", addr);
  } catch (e: any) {
    $("#wpos").innerHTML = `<p class="down">Could not load positions: ${esc(e.message || String(e))}</p>`;
  }
}

// ---------- mirror dialog ----------

async function mirrorDialog(p: Position, whale: string) {
  const meta = (await getMeta()).get(p.coin);
  const maxLev = Math.min(meta?.maxLeverage ?? 10, 25);
  const isLong = p.szi > 0;
  const dlg = document.createElement("dialog");
  dlg.className = "dlg";
  dlg.innerHTML = `
    <h3>Mirror ${isLong ? "LONG" : "SHORT"} ${esc(p.coin)}</h3>
    <p class="muted">Whale ${shortAddr(whale)}: ${usd(p.positionValue)} at ${px(p.entryPx)}, ${p.leverage}x</p>
    <p class="small" id="m-px">Checking price…</p>
    <label>Your size (USD notional)<input id="m-usd" type="number" min="11" step="1" value="100"></label>
    <label>Leverage <b id="m-levv">${Math.min(p.leverage, 5, maxLev)}x</b><input id="m-lev" type="range" min="1" max="${maxLev}" value="${Math.min(p.leverage, 5, maxLev)}"></label>
    <p class="muted small" id="m-cost"></p>
    <label class="chk"><input type="checkbox" id="m-terms"> I understand this is not financial advice, I can lose my whole margin, and I am not a resident of the US or another restricted region.</label>
    <div class="row"><button class="btn ghost" id="m-cancel">Cancel</button><button class="btn ${isLong ? "long" : "short"}" id="m-go">Connect wallet</button></div>`;
  document.body.appendChild(dlg);
  dlg.showModal();
  const usdIn = dlg.querySelector<HTMLInputElement>("#m-usd")!;
  const levIn = dlg.querySelector<HTMLInputElement>("#m-lev")!;
  const go = dlg.querySelector<HTMLButtonElement>("#m-go")!;
  const terms = dlg.querySelector<HTMLInputElement>("#m-terms")!;
  terms.checked = localStorage.getItem("wm_terms") === "1";
  const update = () => {
    const n = Number(usdIn.value) || 0;
    const lev = Number(levIn.value);
    dlg.querySelector("#m-levv")!.textContent = `${lev}x`;
    const fee = BUILDER ? (n * BUILDER_FEE) / 1e5 : 0;
    dlg.querySelector("#m-cost")!.textContent = `Margin needed ≈ ${usd(n / lev, 2)} · Hyperliquid taker fee ≈ ${usd(n * 0.00045, 2)}${BUILDER ? ` · WhaleMirror fee ${(BUILDER_FEE / 1000).toFixed(2)}% ≈ ${usd(fee, 2)}` : ""}`;
  };
  const setLabel = async () => {
    if (!session.address) { go.textContent = "Connect wallet"; return; }
    const st = await tradingStatus().catch(() => ({ agent: false, builder: false }));
    go.textContent = st.agent && st.builder ? `Mirror ${isLong ? "long" : "short"}` : "Enable one-click trading";
  };
  usdIn.oninput = update; levIn.oninput = update; update(); setLabel();
  info.allMids().then((m: any) => {
    const now = Number(m[p.coin]);
    const move = ((now - p.entryPx) / p.entryPx) * (isLong ? 1 : -1) * 100;
    dlg.querySelector("#m-px")!.innerHTML = `Price now <b>${px(now)}</b> vs whale entry ${px(p.entryPx)}: the whale is already <b class="${move >= 0 ? "up" : "down"}">${move >= 0 ? "+" : ""}${move.toFixed(1)}%</b> on price. You would enter at today's price.`;
  }).catch(() => {});
  dlg.querySelector<HTMLButtonElement>("#m-cancel")!.onclick = () => { dlg.close(); dlg.remove(); };
  go.onclick = async () => {
    go.disabled = true;
    try {
      if (!session.address) { await doConnect(); return; }
      const st = await tradingStatus();
      if (!st.agent || !st.builder) {
        toast("Approve in your wallet (2 signatures, no gas, no funds moved).");
        await enableTrading();
        toast("One-click trading enabled.");
        return;
      }
      if (!terms.checked) { toast("Please tick the box first.", "err"); return; }
      localStorage.setItem("wm_terms", "1");
      const n = Number(usdIn.value);
      if (!(n >= 11)) { toast("Hyperliquid's minimum order is about $10.", "err"); return; }
      const r = await marketOpen(p.coin, isLong, n, Number(levIn.value));
      if ("error" in r) toast(r.error, "err");
      else { toast("filledSz" in r ? `Filled ${r.filledSz} ${p.coin} @ ${r.avgPx}` : "Order placed"); dlg.close(); dlg.remove(); }
    } catch (e: any) {
      toast(e.shortMessage || e.message || String(e), "err");
    } finally {
      go.disabled = false;
      setLabel();
    }
  };
}

// ---------- shell ----------

async function doConnect() {
  try {
    const a = await connect();
    $("#connect").textContent = shortAddr(a);
  } catch (e: any) { toast(e.message || String(e), "err"); }
}

function show(t: string) {
  tab = t;
  document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === t));
  if (t === "whales") renderWhales();
  else if (t === "consensus") renderConsensus();
  else if (t === "moves") renderMoves();
  else renderMine();
}

// Copy table headers onto cells so tables can render as cards on phones.
function labelCells() {
  document.querySelectorAll<HTMLTableElement>("table.grid").forEach((t) => {
    const hs = [...t.querySelectorAll("thead th")].map((h) => h.textContent || "");
    t.querySelectorAll("tbody tr").forEach((tr) => [...tr.children].forEach((td, i) => td.setAttribute("data-label", hs[i] || "")));
  });
}

async function init() {
  new MutationObserver(labelCells).observe($("#view"), { childList: true, subtree: true });
  document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) => (b.onclick = () => { history.replaceState(null, "", "./"); show(b.dataset.t!); }));
  $("#connect").onclick = () => doConnect();
  if (!hasWallet()) $("#connect").title = "Install Rabby or MetaMask to trade";
  $("#feeinfo").textContent = BUILDER ? `${(BUILDER_FEE / 1000).toFixed(2)}% per trade on top of Hyperliquid's own fee` : "no extra fee during beta";
  await load().catch(() => ($("#view").innerHTML = `<p class="down">Could not load whale data.</p>`));
  const w = new URLSearchParams(location.search).get("w");
  if (w && /^0x[0-9a-fA-F]{40}$/.test(w)) openWhale(w.toLowerCase());
  else show(tab);
}

init();

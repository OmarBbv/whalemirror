// Pure helpers (no DOM, no network) so they can be unit-tested in Node.

export type Position = {
  coin: string;
  szi: number; // signed size: + long, - short
  entryPx: number;
  positionValue: number;
  unrealizedPnl: number;
  returnOnEquity: number;
  liquidationPx: number | null;
  leverage: number;
  leverageType: string;
};

export type Whale = {
  address: string;
  name?: string | null;
  accountValue: number;
  pnlDay: number;
  pnlWeek: number;
  pnlMonth: number;
  pnlAllTime: number;
  roiMonth: number;
  volumeMonth: number;
  positions?: Position[];
};

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Normalise one entry of clearinghouseState.assetPositions. */
export function parsePosition(ap: any): Position {
  const p = ap?.position ?? ap;
  return {
    coin: String(p.coin),
    szi: num(p.szi),
    entryPx: num(p.entryPx),
    positionValue: num(p.positionValue),
    unrealizedPnl: num(p.unrealizedPnl),
    returnOnEquity: num(p.returnOnEquity),
    liquidationPx: p.liquidationPx == null ? null : num(p.liquidationPx),
    leverage: num(p.leverage?.value) || 1,
    leverageType: String(p.leverage?.type ?? "cross"),
  };
}

/** Normalise one row of stats-data.hyperliquid.xyz/Mainnet/leaderboard. */
export function parseLeaderboardRow(row: any): Whale {
  const w: Record<string, any> = {};
  for (const [win, perf] of row.windowPerformances ?? []) w[win] = perf;
  return {
    address: String(row.ethAddress).toLowerCase(),
    name: row.displayName ?? null,
    accountValue: num(row.accountValue),
    pnlDay: num(w.day?.pnl),
    pnlWeek: num(w.week?.pnl),
    pnlMonth: num(w.month?.pnl),
    pnlAllTime: num(w.allTime?.pnl),
    roiMonth: num(w.month?.roi),
    volumeMonth: num(w.month?.vlm),
  };
}

/** Pick whales worth copying: big accounts that are actually winning lately. */
export function selectWhales(rows: Whale[], opts: { minAccount?: number; limit?: number } = {}): Whale[] {
  const minAccount = opts.minAccount ?? 250_000;
  const limit = opts.limit ?? 100;
  return rows
    .filter((w) => w.accountValue >= minAccount && w.pnlMonth > 0 && w.pnlAllTime > 0 && w.volumeMonth > 0)
    .sort((a, b) => b.pnlMonth - a.pnlMonth)
    .slice(0, limit);
}

export type Consensus = { coin: string; longUsd: number; shortUsd: number; whalesLong: number; whalesShort: number; bias: number };

/** Net long/short notional of tracked whales per coin. bias = (long - short) / (long + short). */
export function consensus(whales: Whale[]): Consensus[] {
  const m = new Map<string, Consensus>();
  for (const w of whales) {
    for (const p of w.positions ?? []) {
      const c = m.get(p.coin) ?? { coin: p.coin, longUsd: 0, shortUsd: 0, whalesLong: 0, whalesShort: 0, bias: 0 };
      if (p.szi > 0) { c.longUsd += p.positionValue; c.whalesLong++; }
      else if (p.szi < 0) { c.shortUsd += p.positionValue; c.whalesShort++; }
      m.set(p.coin, c);
    }
  }
  return [...m.values()]
    .map((c) => ({ ...c, bias: (c.longUsd - c.shortUsd) / Math.max(1, c.longUsd + c.shortUsd) }))
    .sort((a, b) => b.longUsd + b.shortUsd - (a.longUsd + a.shortUsd));
}

export type Change = { address: string; coin: string; kind: "open" | "close" | "flip" | "add" | "cut"; side: "long" | "short"; usd: number; px: number };

/** Diff two snapshots of the same whales to find what they did (for alerts). */
export function diffPositions(prev: Whale[], next: Whale[], minUsd = 100_000): Change[] {
  const before = new Map(prev.map((w) => [w.address, new Map((w.positions ?? []).map((p) => [p.coin, p]))]));
  const out: Change[] = [];
  for (const w of next) {
    const old = before.get(w.address);
    if (!old) continue; // new to the list: no baseline, avoid false "open" alerts
    const now = new Map((w.positions ?? []).map((p) => [p.coin, p]));
    for (const [coin, p] of now) {
      const o = old.get(coin);
      const side = p.szi > 0 ? "long" : "short";
      if (!o) { if (p.positionValue >= minUsd) out.push({ address: w.address, coin, kind: "open", side, usd: p.positionValue, px: p.entryPx }); continue; }
      if (Math.sign(o.szi) !== Math.sign(p.szi)) { if (p.positionValue >= minUsd) out.push({ address: w.address, coin, kind: "flip", side, usd: p.positionValue, px: p.entryPx }); continue; }
      const dUsd = Math.abs(Math.abs(p.szi) - Math.abs(o.szi)) * (p.positionValue / Math.max(1e-12, Math.abs(p.szi)));
      if (dUsd >= minUsd) out.push({ address: w.address, coin, kind: Math.abs(p.szi) > Math.abs(o.szi) ? "add" : "cut", side, usd: dUsd, px: p.entryPx });
    }
    for (const [coin, o] of old) {
      if (!now.has(coin) && o.positionValue >= minUsd) out.push({ address: w.address, coin, kind: "close", side: o.szi > 0 ? "long" : "short", usd: o.positionValue, px: o.entryPx });
    }
  }
  return out.sort((a, b) => b.usd - a.usd);
}

// ---------- Hyperliquid order formatting ----------

/** Perp price: at most 5 significant figures and at most (6 - szDecimals) decimals; integers always allowed. */
export function formatPrice(px: number, szDecimals: number): string {
  if (!(px > 0)) throw new Error("bad price");
  if (Number.isInteger(px) && px >= 1e5) return String(px);
  const maxDec = Math.max(0, 6 - szDecimals);
  let s = Number(px.toPrecision(5));
  s = Number(s.toFixed(maxDec));
  return trimZeros(s.toFixed(maxDec));
}

/** Size rounded DOWN to the coin's szDecimals (never buy more than the user asked). */
export function formatSize(sz: number, szDecimals: number): string {
  const f = 10 ** szDecimals;
  const v = Math.floor(sz * f + 1e-9) / f;
  return trimZeros(v.toFixed(szDecimals));
}

function trimZeros(s: string): string {
  return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s;
}

/** Aggressive limit price for an IOC "market" order. */
export function marketPrice(mid: number, isBuy: boolean, slippage = 0.01): number {
  return isBuy ? mid * (1 + slippage) : mid * (1 - slippage);
}

// ---------- display ----------

export function usd(n: number, digits = 0): string {
  const a = Math.abs(n);
  const sign = n < 0 ? "-" : "";
  if (a >= 1e9) return `${sign}$${(a / 1e9).toFixed(2)}B`;
  if (a >= 1e6) return `${sign}$${(a / 1e6).toFixed(2)}M`;
  if (a >= 1e4) return `${sign}$${(a / 1e3).toFixed(1)}K`;
  return `${sign}$${a.toLocaleString("en-US", { maximumFractionDigits: digits })}`;
}

export function shortAddr(a: string): string {
  return `${a.slice(0, 6)}…${a.slice(-4)}`;
}

export function px(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "–";
  const d = n >= 1000 ? 1 : n >= 1 ? 3 : 6;
  return n.toLocaleString("en-US", { maximumFractionDigits: d });
}

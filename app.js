/* Wolfpack: one codebase for the Chrome extension popup and the installable web app. */
(() => {
  "use strict";

  const CFG = window.STOCKWATCH_CONFIG || {};
  const IS_EXT = location.protocol === "chrome-extension:";
  if (IS_EXT) document.documentElement.classList.add("ext");

  const HAS_CLOUD = !!(CFG.supabaseUrl && CFG.supabaseAnonKey && window.supabase);
  const sb = HAS_CLOUD
    ? window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: !IS_EXT },
      })
    : null;

  const YAHOO = "https://query1.finance.yahoo.com";
  const YAHOO2 = "https://query2.finance.yahoo.com";
  const REFRESH_MS = Math.max(15, CFG.refreshSeconds || 60) * 1000;
  const INSIGHT_TTL = 12 * 3600 * 1000;

  // ---------- state ----------
  const state = {
    mode: "local",
    user: null,
    items: [],              // [{symbol, name, position, type, shares, avg_cost}]
    quotes: new Map(),
    insights: new Map(),    // symbol -> normalized analyst / fund data
    fx: new Map(),          // currency -> USD per 1 unit
    charts: new Map(),      // "SYM:range" -> series
    sort: safeGet("sw.sort") || "added",
    filter: safeGet("sw.filter") || "all",
    tab: safeGet("sw.tab") || "watch",
    lastUpdated: null,
    fresh: new Set(),
    chat: loadJSON("sw.chat", []),
    legacySchema: false,
  };

  // ---------- dom ----------
  const $ = (id) => document.getElementById(id);
  const el = {
    auth: $("view-auth"), main: $("view-main"),
    authForm: $("auth-form"), authEmail: $("auth-email"), authPass: $("auth-password"),
    authSubmit: $("auth-submit"), authMsg: $("auth-msg"), authToggle: $("auth-toggle"),
    authSwitchText: $("auth-switch-text"), useLocal: $("use-local"),
    sync: $("sync"), syncText: $("sync-text"), refresh: $("refresh"),
    menuBtn: $("menu-btn"), menu: $("menu"), menuEmail: $("menu-email"),
    menuSignin: $("menu-signin"), menuSignout: $("menu-signout"),
    tabWatch: $("tab-watch"), tabPort: $("tab-port"), tabAsk: $("tab-ask"),
    sumCount: $("sum-count"), sumBreadth: $("sum-breadth"), sumUp: $("sum-up"), sumDown: $("sum-down"), sumUpdated: $("sum-updated"),
    portValue: $("port-value"), portDay: $("port-day"), portTotal: $("port-total"),
    alloc: $("alloc"), allocBar: $("alloc-bar"), allocLegend: $("alloc-legend"), allocSplit: $("alloc-split"),
    addForm: $("add-form"), addInput: $("add-input"), suggest: $("suggest"),
    toolbar: $("toolbar"), sortSelect: $("sort-select"),
    list: $("list"), empty: $("empty"), emptyTitle: $("empty-title"), emptyText: $("empty-text"),
    chat: $("chat"), starters: $("ask-starters"), askForm: $("ask-form"), askInput: $("ask-input"), askSend: $("ask-send"), askClear: $("ask-clear"),
    sheetWrap: $("sheet-wrap"), sheet: $("sheet"),
    toast: $("toast"), toastText: $("toast-text"), toastAction: $("toast-action"),
  };

  document.body.insertAdjacentHTML("afterbegin",
    `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
      <linearGradient id="gu" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--up);stop-opacity:.24"/><stop offset="1" style="stop-color:var(--up);stop-opacity:0"/></linearGradient>
      <linearGradient id="gd" x1="0" y1="0" x2="0" y2="1"><stop offset="0" style="stop-color:var(--down);stop-opacity:.22"/><stop offset="1" style="stop-color:var(--down);stop-opacity:0"/></linearGradient>
    </defs></svg>`);

  // ---------- utils ----------
  function safeGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
  function safeSet(k, v) { try { localStorage.setItem(k, v); } catch { /* storage unavailable */ } }
  function safeDel(k) { try { localStorage.removeItem(k); } catch { /* storage unavailable */ } }
  function loadJSON(k, d) { try { return JSON.parse(safeGet(k)) ?? d; } catch { return d; } }
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const normSym = (s) => String(s || "").trim().toUpperCase().replace(/\s+/g, "");
  const num = (v) => (v === "" || v == null || !isFinite(+v) ? null : +v);
  function hue(sym) { let h = 0; for (const c of sym) h = (h * 31 + c.charCodeAt(0)) % 360; return h; }
  const initials = (sym) => sym.replace(/^\^/, "").charAt(0);

  async function pool(list, n, fn) {
    const out = []; let i = 0;
    await Promise.all(Array.from({ length: Math.min(n, list.length) }, async () => {
      while (i < list.length) { const k = i++; out[k] = await fn(list[k]).catch((e) => ({ error: e })); }
    }));
    return out;
  }

  const CUR_SYM = { USD: "$", EUR: "€", GBP: "£", JPY: "¥", ILS: "₪" };
  function fmtNum(v, d = 2) { return v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d }); }
  function fmtPrice(v, cur) {
    if (v == null || !isFinite(v)) return null;
    const n = fmtNum(v, Math.abs(v) < 1 ? 4 : 2);
    if (cur === "ILA") return `${n}<small>ILA</small>`;
    const s = CUR_SYM[cur];
    return s ? `${s}${n}` : `${n}${cur ? `<small>${esc(cur)}</small>` : ""}`;
  }
  const fmtUsd = (v, sign) => (v == null || !isFinite(v) ? "n/a" : `${sign && v > 0 ? "+" : v < 0 ? "-" : ""}$${fmtNum(Math.abs(v))}`);
  const fmtPct = (p, d = 2) => (p == null || !isFinite(p) ? "" : `${p > 0 ? "+" : ""}${p.toFixed(d)}%`);
  function fmtBig(v) {
    if (v == null || !isFinite(v)) return "n/a";
    const a = Math.abs(v);
    if (a >= 1e12) return `${(v / 1e12).toFixed(2)}T`;
    if (a >= 1e9) return `${(v / 1e9).toFixed(2)}B`;
    if (a >= 1e6) return `${(v / 1e6).toFixed(1)}M`;
    return fmtNum(v, 0);
  }
  const dirOf = (p) => (p == null || !isFinite(p) ? "flat" : p > 0.0001 ? "up" : p < -0.0001 ? "down" : "flat");

  function kindOf(t) {
    t = String(t || "").toUpperCase();
    if (t === "EQUITY") return "stock";
    if (t === "ETF" || t === "MUTUALFUND") return "etf";
    if (t === "CRYPTOCURRENCY") return "crypto";
    if (t === "INDEX") return "index";
    return t ? "other" : "";
  }
  const itemKind = (it) => kindOf(it.type || state.quotes.get(it.symbol)?.type || state.insights.get(it.symbol)?.type);

  function yahooUrl(sym) { return `https://finance.yahoo.com/quote/${encodeURIComponent(sym)}/`; }
  function openUrl(url) {
    if (IS_EXT && window.chrome?.tabs) chrome.tabs.create({ url });
    else window.open(url, "_blank", "noopener");
  }

  // ---------- Yahoo (direct; used by the extension) ----------
  const RANGES = { "1d": "5m", "5d": "30m", "1mo": "1d", "1y": "1wk", "5y": "1mo" };

  function parseChart(sym, j) {
    const r = j?.chart?.result?.[0];
    if (!r) { const e = new Error("not found"); e.notFound = true; throw e; }
    const m = r.meta || {};
    const rawC = r.indicators?.quote?.[0]?.close || [];
    const rawT = r.timestamp || [];
    const t = [], c = [];
    rawC.forEach((v, i) => { if (v != null) { c.push(v); t.push(rawT[i] ?? i); } });
    const price = m.regularMarketPrice ?? c[c.length - 1];
    const prev = m.chartPreviousClose ?? m.previousClose;
    const change = price != null && prev ? price - prev : null;
    return {
      symbol: sym, price, prev, change, pct: change != null ? (change / prev) * 100 : null,
      currency: m.currency, name: m.shortName || m.longName || "", type: m.instrumentType || "",
      spark: c, t, ts: Date.now(),
    };
  }

  async function yChart(sym, range = "1d") {
    const res = await fetch(`${YAHOO}/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=${RANGES[range] || "1d"}&includePrePost=false`);
    if (res.status === 404) { const e = new Error("not found"); e.notFound = true; throw e; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return parseChart(sym, await res.json());
  }

  async function ySearch(q) {
    const res = await fetch(`${YAHOO}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0&listsCount=0`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    return (j.quotes || [])
      .filter((x) => x.symbol && ["EQUITY", "ETF", "INDEX", "MUTUALFUND", "CRYPTOCURRENCY"].includes(x.quoteType))
      .map((x) => ({ symbol: x.symbol, name: x.shortname || x.longname || "", exchange: x.exchDisp || x.exchange || "", type: x.quoteType }));
  }

  let crumbP = null;
  function yCrumb() {
    if (!crumbP) {
      crumbP = (async () => {
        try { await fetch("https://fc.yahoo.com/", { credentials: "include" }); } catch { /* sets cookie even on 404 */ }
        const r = await fetch(`${YAHOO}/v1/test/getcrumb`, { credentials: "include" });
        const t = (await r.text()).trim();
        if (!r.ok || !t || t.includes("<") || t.length > 40) throw new Error("no crumb");
        return t;
      })().catch((e) => { crumbP = null; throw e; });
    }
    return crumbP;
  }

  const MODULES = "price,summaryDetail,financialData,recommendationTrend,defaultKeyStatistics,fundProfile,topHoldings";
  async function yInsights(sym) {
    const crumb = await yCrumb();
    const res = await fetch(`${YAHOO2}/v10/finance/quoteSummary/${encodeURIComponent(sym)}?modules=${MODULES}&crumb=${encodeURIComponent(crumb)}`, { credentials: "include" });
    if (res.status === 401) { crumbP = null; throw new Error("crumb expired"); }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const r = j?.quoteSummary?.result?.[0];
    if (!r) throw new Error("no data");
    return normInsights(sym, r);
  }

  // Same shape is produced by the Supabase "quotes" function.
  function normInsights(symbol, r) {
    const v = (o) => (o == null ? null : typeof o === "object" ? (o.raw ?? null) : o);
    const p = r.price || {}, sd = r.summaryDetail || {}, fd = r.financialData || {}, ks = r.defaultKeyStatistics || {};
    const fp = r.fundProfile || {}, th = r.topHoldings || {};
    const trend = r.recommendationTrend?.trend || [];
    const t0 = trend.find((t) => t.period === "0m") || trend[0];
    const key = fd.recommendationKey && fd.recommendationKey !== "none" ? fd.recommendationKey : null;
    const type = p.quoteType || "";
    const isFund = type === "ETF" || type === "MUTUALFUND";
    return {
      symbol, type, name: p.longName || p.shortName || "", ts: Date.now(),
      rating: key ? {
        key, mean: v(fd.recommendationMean), analysts: v(fd.numberOfAnalystOpinions),
        counts: t0 ? { sb: t0.strongBuy || 0, b: t0.buy || 0, h: t0.hold || 0, s: t0.sell || 0, ss: t0.strongSell || 0 } : null,
        target: { mean: v(fd.targetMeanPrice), high: v(fd.targetHighPrice), low: v(fd.targetLowPrice) },
      } : null,
      stats: {
        marketCap: v(sd.marketCap) ?? v(p.marketCap), pe: v(sd.trailingPE), fpe: v(sd.forwardPE) ?? v(ks.forwardPE),
        div: v(sd.dividendYield) ?? v(sd.yield), low52: v(sd.fiftyTwoWeekLow), high52: v(sd.fiftyTwoWeekHigh),
        beta: v(sd.beta) ?? v(ks.beta), margin: v(fd.profitMargins), growth: v(fd.revenueGrowth),
      },
      fund: isFund ? {
        expense: v(fp.feesExpensesInvestment?.annualReportExpenseRatio) ?? v(ks.annualReportExpenseRatio) ?? v(sd.expenseRatio),
        category: fp.categoryName || ks.category || "", family: fp.family || ks.fundFamily || "",
        assets: v(sd.totalAssets) ?? v(ks.totalAssets), yield: v(sd.yield), ytd: v(ks.ytdReturn),
        holdings: (th.holdings || []).slice(0, 8).map((h) => ({ symbol: h.symbol, name: h.holdingName, pct: v(h.holdingPercent) })),
      } : null,
    };
  }

  // ---------- data API: picks direct Yahoo or the Supabase function ----------
  async function fn(name, body) {
    const { data, error } = await sb.functions.invoke(name, { body });
    if (error) {
      const status = error.context?.status;
      let msg = error.message;
      try { const j = await error.context?.json?.(); if (j?.error) msg = j.error; } catch { /* not json */ }
      const e = new Error(msg); e.status = status; throw e;
    }
    return data;
  }
  const viaFn = () => !IS_EXT && !!sb;

  async function fetchQuotes(symbols) {
    if (!symbols.length) return [];
    if (viaFn()) return (await fn("quotes", { symbols })).quotes || [];
    const out = await Promise.allSettled(symbols.map((s) => yChart(s, "1d")));
    return out.map((r, i) => (r.status === "fulfilled" ? r.value : { symbol: symbols[i], error: r.reason?.notFound ? "notfound" : "error" }));
  }
  async function fetchChart(sym, range) {
    if (viaFn()) return (await fn("quotes", { chart: { symbol: sym, range } })).chart;
    return yChart(sym, range);
  }
  async function searchSymbols(q) {
    if (viaFn()) return ((await fn("quotes", { search: q })).results || []).slice(0, 8);
    return (await ySearch(q)).slice(0, 8);
  }
  async function fetchInsights(sym) {
    if (IS_EXT) {
      try { return await yInsights(sym); }
      catch (e) { if (!sb) throw e; }
    } else if (!sb) {
      return yInsights(sym);
    }
    return (await fn("quotes", { insights: sym })).insights;
  }

  function cachedInsights(sym) {
    const c = loadJSON(`sw.ins.${sym}`, null);
    return c && Date.now() - c.ts < INSIGHT_TTL ? c : null;
  }
  async function ensureInsights(symbols, force) {
    const need = symbols.filter((s) => {
      if (force) return true;
      const c = cachedInsights(s);
      if (c) { state.insights.set(s, c); return false; }
      return true;
    });
    if (!need.length) return;
    await pool(need, 3, async (s) => {
      const d = await fetchInsights(s);
      if (d) { state.insights.set(s, d); safeSet(`sw.ins.${s}`, JSON.stringify(d)); }
    });
    render();
  }

  // ---------- FX ----------
  function curBase(cur) {
    if (cur === "ILA") return { base: "ILS", div: 100 };
    if (cur === "GBp") return { base: "GBP", div: 100 };
    if (cur === "ZAc") return { base: "ZAR", div: 100 };
    return { base: cur || "USD", div: 1 };
  }
  function toUsdMult(cur) {
    const { base, div } = curBase(cur);
    if (base === "USD") return 1 / div;
    const r = state.fx.get(base);
    return r ? r / div : null;
  }
  async function refreshFx() {
    const bases = new Set();
    for (const it of state.items) {
      if (!(it.shares > 0)) continue;
      const b = curBase(state.quotes.get(it.symbol)?.currency).base;
      if (b !== "USD") bases.add(b);
    }
    if (!bases.size) return;
    const qs = await fetchQuotes([...bases].map((b) => `USD${b}=X`)).catch(() => []);
    for (const q of qs) if (q?.price) state.fx.set(q.symbol.slice(3, 6), 1 / q.price);
  }

  let refreshing = false;
  async function refreshQuotes() {
    if (refreshing || !state.items.length) { render(); return; }
    refreshing = true;
    el.refresh.classList.add("spin");
    try {
      const qs = await fetchQuotes(state.items.map((i) => i.symbol));
      for (const q of qs) if (q && !q.error && q.price != null) state.quotes.set(q.symbol, q);
      state.lastUpdated = new Date();
      await refreshFx();
      backfillTypes();
    } catch (e) {
      console.warn("quotes failed", e);
    } finally {
      refreshing = false;
      el.refresh.classList.remove("spin");
      render();
    }
    ensureInsights(state.items.map((i) => i.symbol)).catch(() => {});
  }

  function backfillTypes() {
    for (const it of state.items) {
      const t = state.quotes.get(it.symbol)?.type;
      if (!it.type && t) { it.type = t; persistUpdate(it.symbol, { type: t }, true).catch(() => {}); }
      const n = state.quotes.get(it.symbol)?.name;
      if (!it.name && n) it.name = n;
    }
    saveCache();
  }

  // ---------- storage ----------
  const cacheKey = () => (state.mode === "cloud" && state.user ? `sw.cache.${state.user.id}` : "sw.items");
  function saveCache() { safeSet(cacheKey(), JSON.stringify(state.items)); }
  function loadCache() { return loadJSON(cacheKey(), []); }
  const COLS = "symbol,name,position,type,shares,avg_cost";

  async function cloudLoad() {
    setSync("busy");
    let { data, error } = await sb.from("watchlist").select(COLS).order("position", { ascending: true });
    if (error && error.code === "42703") {
      // Table from v1 without the portfolio columns.
      state.legacySchema = true;
      ({ data, error } = await sb.from("watchlist").select("symbol,name,position").order("position", { ascending: true }));
      toast("Run the updated supabase/schema.sql to sync your portfolio");
    }
    if (error) { setSync("err"); throw error; }
    setSync("live");
    return data.map((r) => ({ ...r, shares: num(r.shares), avg_cost: num(r.avg_cost) }));
  }

  const rowFor = (it) => {
    const r = { symbol: it.symbol, name: it.name || null, position: it.position };
    if (!state.legacySchema) Object.assign(r, { type: it.type || null, shares: it.shares ?? null, avg_cost: it.avg_cost ?? null });
    return r;
  };

  async function persistAdd(item) {
    saveCache();
    if (state.mode !== "cloud") return;
    setSync("busy");
    const { error } = await sb.from("watchlist").insert(rowFor(item));
    if (error && error.code !== "23505") { setSync("err"); throw error; }
    setSync("live");
  }
  async function persistUpdate(sym, patch, quiet) {
    saveCache();
    if (state.mode !== "cloud") return;
    if (state.legacySchema) { const { name } = patch; if (name === undefined) return; patch = { name }; }
    if (!quiet) setSync("busy");
    const { error } = await sb.from("watchlist").update(patch).eq("symbol", sym);
    if (error) { setSync("err"); throw error; }
    if (!quiet) setSync("live");
  }
  async function persistRemove(sym) {
    saveCache();
    if (state.mode !== "cloud") return;
    setSync("busy");
    const { error } = await sb.from("watchlist").delete().eq("symbol", sym);
    if (error) { setSync("err"); throw error; }
    setSync("live");
  }

  let channel = null;
  function subscribeRealtime() {
    if (channel) sb.removeChannel(channel);
    const reload = debounce(() => reloadFromCloud().catch((e) => console.warn(e)), 300);
    channel = sb.channel("watchlist-changes")
      .on("postgres_changes", { event: "*", schema: "public", table: "watchlist" }, reload)
      .subscribe((status) => { if (status === "CHANNEL_ERROR") setSync("err"); });
  }
  async function reloadFromCloud() {
    const before = new Set(state.items.map((i) => i.symbol));
    state.items = await cloudLoad();
    saveCache();
    const added = state.items.filter((i) => !before.has(i.symbol)).map((i) => i.symbol);
    added.forEach((s) => state.fresh.add(s));
    render();
    if (added.some((s) => !state.quotes.has(s))) refreshQuotes();
  }

  // ---------- actions ----------
  async function addSymbol(raw, known = {}) {
    const sym = normSym(raw);
    if (!sym) return null;
    const existing = state.items.find((i) => i.symbol === sym);
    if (existing) {
      if (state.tab === "port") { openSheet(sym, { focusShares: true }); return existing; }
      toast(`${sym} is already on your list`); flashRow(sym); return existing;
    }
    let quote = null;
    try { [quote] = await fetchQuotes([sym]); } catch { /* quotes unavailable; still allow adding */ }
    if (quote?.error === "notfound") { toast(`Couldn't find "${sym}" on Yahoo Finance`); return null; }
    if (quote && !quote.error) state.quotes.set(sym, quote);

    const position = state.items.reduce((m, i) => Math.max(m, i.position ?? 0), 0) + 1;
    const item = { symbol: sym, name: known.name || quote?.name || "", type: known.type || quote?.type || "", position, shares: null, avg_cost: null };
    state.items.push(item);
    state.fresh.add(sym);
    render();
    if (state.tab === "port") openSheet(sym, { focusShares: true });
    try { await persistAdd(item); } catch (e) { toast("Couldn't save. Check your connection."); console.error(e); }
    ensureInsights([sym]).catch(() => {});
    return item;
  }

  async function removeSymbol(sym) {
    const idx = state.items.findIndex((i) => i.symbol === sym);
    if (idx < 0) return;
    const [item] = state.items.splice(idx, 1);
    render();
    toast(`Removed ${sym}`, "Undo", async () => {
      if (state.items.some((i) => i.symbol === sym)) return;
      state.items.push(item); state.fresh.add(sym); render();
      try { await persistAdd(item); } catch (e) { console.error(e); }
    });
    try { await persistRemove(sym); } catch (e) { toast("Couldn't remove. Check your connection."); console.error(e); }
  }

  async function setPosition(sym, shares, avg) {
    const it = state.items.find((i) => i.symbol === sym);
    if (!it) return;
    it.shares = shares; it.avg_cost = avg;
    await refreshFx().catch(() => {});
    render();
    try { await persistUpdate(sym, { shares, avg_cost: avg }); toast(shares ? `Saved ${sym} position` : `Removed ${sym} from portfolio`); }
    catch (e) { toast("Couldn't save. Check your connection."); console.error(e); }
  }

  // ---------- portfolio math ----------
  function holdingOf(it) {
    if (!(it.shares > 0)) return null;
    const q = state.quotes.get(it.symbol);
    const mult = q ? toUsdMult(q.currency) : null;
    const value = q && mult != null ? it.shares * q.price * mult : null;
    const cost = it.avg_cost > 0 && mult != null ? it.shares * it.avg_cost * mult : null;
    const day = q && mult != null && q.change != null ? it.shares * q.change * mult : null;
    return { value, cost, day, pl: value != null && cost != null ? value - cost : null, plPct: value != null && cost ? ((value - cost) / cost) * 100 : null };
  }
  function portfolio() {
    const rows = state.items.filter((i) => i.shares > 0).map((it) => ({ it, h: holdingOf(it) }));
    const known = rows.filter((r) => r.h.value != null);
    const total = known.reduce((s, r) => s + r.h.value, 0);
    const day = known.reduce((s, r) => s + (r.h.day || 0), 0);
    const withCost = known.filter((r) => r.h.cost != null);
    const cost = withCost.reduce((s, r) => s + r.h.cost, 0);
    const pl = withCost.reduce((s, r) => s + r.h.pl, 0);
    return { rows, known, total, day, dayPct: total - day ? (day / (total - day)) * 100 : null, cost, pl, plPct: cost ? (pl / cost) * 100 : null, missing: rows.length - known.length };
  }

  // ---------- render ----------
  function visibleItems() {
    let items = state.tab === "port" ? state.items.filter((i) => i.shares > 0) : [...state.items];
    if (state.filter !== "all") items = items.filter((i) => itemKind(i) === state.filter);
    const val = (i) => holdingOf(i)?.value ?? -1;
    if (state.sort === "az") items.sort((a, b) => a.symbol.localeCompare(b.symbol));
    else if (state.sort === "movers") items.sort((a, b) => Math.abs(state.quotes.get(b.symbol)?.pct ?? -1) - Math.abs(state.quotes.get(a.symbol)?.pct ?? -1));
    else if (state.sort === "value") items.sort((a, b) => val(b) - val(a));
    else items.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    return items;
  }

  function sparkSvg(q) {
    const pts = q?.spark || [];
    if (pts.length < 2) return `<svg class="spark" viewBox="0 0 76 30"></svg>`;
    const W = 76, H = 30, P = 2;
    const vals = q.prev ? [...pts, q.prev] : pts;
    const min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
    const x = (i) => P + (i / (pts.length - 1)) * (W - 2 * P);
    const y = (v) => P + (1 - (v - min) / span) * (H - 2 * P);
    const d = pts.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("");
    const area = `${d}L${x(pts.length - 1).toFixed(1)} ${H}L${x(0).toFixed(1)} ${H}Z`;
    const base = q.prev ? `<line x1="0" x2="${W}" y1="${y(q.prev).toFixed(1)}" y2="${y(q.prev).toFixed(1)}"/>` : "";
    return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">${base}<path class="a" d="${area}"/><path class="l" d="${d}"/></svg>`;
  }

  const RATING = { strong_buy: ["Strong buy", "buy"], buy: ["Buy", "buy"], hold: ["Hold", "hold"], underperform: ["Underperform", "sell"], sell: ["Sell", "sell"] };
  function tagFor(it) {
    const k = itemKind(it);
    if (k === "etf") return `<span class="tag">ETF</span>`;
    if (k === "crypto") return `<span class="tag">Crypto</span>`;
    if (k === "index") return `<span class="tag">Index</span>`;
    const r = state.insights.get(it.symbol)?.rating;
    if (r && RATING[r.key]) return `<span class="tag ${RATING[r.key][1]}" title="Analyst consensus">${RATING[r.key][0]}</span>`;
    return "";
  }

  function rowHtml(item) {
    const q = state.quotes.get(item.symbol);
    const name = item.name || q?.name || "";
    const inPort = state.tab === "port";
    const h = inPort ? holdingOf(item) : null;
    const dir = inPort && h?.plPct != null ? dirOf(h.plPct) : dirOf(q?.pct);
    let px, sub = esc(name) || "&nbsp;";
    if (inPort) {
      const w = h?.value != null && portTotal ? ` · ${((h.value / portTotal) * 100).toFixed(1)}%` : "";
      sub = `${fmtNum(item.shares, item.shares % 1 ? 3 : 0)} sh${w}`;
      px = h?.value != null
        ? `<div class="price">${fmtUsd(h.value)}</div><span class="chg">${h.plPct != null ? fmtPct(h.plPct) : fmtPct(q?.pct)}</span>`
        : `<div class="price"><span class="skel" style="width:64px"></span></div>`;
    } else {
      const price = q ? fmtPrice(q.price, q.currency) : null;
      px = price
        ? `<div class="price">${price}</div><span class="chg">${fmtPct(q.pct)}</span>`
        : `<div class="price"><span class="skel" style="width:58px"></span></div><span class="skel" style="width:44px;margin-top:6px"></span>`;
    }
    return `<li class="row ${dir}${state.fresh.has(item.symbol) ? " enter" : ""}" tabindex="0" data-sym="${esc(item.symbol)}" aria-label="${esc(item.symbol)} ${esc(name)}">
      <div class="avatar" style="--h:${hue(item.symbol)}">${esc(initials(item.symbol))}</div>
      <div class="who">
        <div class="sym"><span class="t">${esc(item.symbol)}</span>${tagFor(item)}</div>
        <div class="name">${inPort ? "" : tagFor(item)}${sub}</div>
      </div>
      <div class="${dirOf(q?.pct)}">${sparkSvg(q)}</div>
      <div class="px">${px}</div>
    </li>`;
  }

  function renderSummary() {
    const n = state.items.length;
    el.sumCount.textContent = `${n} ${n === 1 ? "item" : "items"}`;
    let up = 0, down = 0;
    for (const i of state.items) { const p = state.quotes.get(i.symbol)?.pct; if (p > 0) up++; else if (p < 0) down++; }
    el.sumBreadth.hidden = up + down === 0;
    el.sumUp.textContent = up; el.sumDown.textContent = down;
    el.sumUpdated.textContent = state.lastUpdated ? `Updated ${state.lastUpdated.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}` : "";
  }

  function renderPortfolio() {
    const p = portfolio();
    el.portValue.textContent = p.known.length ? fmtUsd(p.total) : "$0.00";
    el.portDay.className = `pill ${dirOf(p.day)}`;
    el.portDay.textContent = `Today ${fmtUsd(p.day, true)}${p.dayPct != null ? ` (${fmtPct(p.dayPct)})` : ""}`;
    el.portTotal.className = `pill ${p.plPct != null ? dirOf(p.pl) : ""}`;
    el.portTotal.textContent = p.plPct != null ? `All time ${fmtUsd(p.pl, true)} (${fmtPct(p.plPct)})` : "Add average cost to see returns";
    el.alloc.hidden = p.known.length === 0;
    if (!p.known.length) return;
    const sorted = [...p.known].sort((a, b) => b.h.value - a.h.value);
    const top = sorted.slice(0, 6);
    const other = sorted.slice(6).reduce((s, r) => s + r.h.value, 0);
    const PAL = ["#8B5CF6", "#30D158", "#FFB340", "#38BDF8", "#FF6B6B", "#2DD4BF", "#E879F9"];
    const seg = top.map((r, i) => ({ label: r.it.symbol, c: PAL[i % PAL.length], w: r.h.value / p.total }));
    if (other > 0) seg.push({ label: "Other", c: "var(--muted)", w: other / p.total });
    el.allocBar.innerHTML = seg.map((s) => `<span style="flex:${s.w};background:${s.c}" title="${esc(s.label)} ${(s.w * 100).toFixed(1)}%"></span>`).join("");
    el.allocLegend.innerHTML = seg.map((s) => `<span><i style="background:${s.c}"></i>${esc(s.label)}<b>${(s.w * 100).toFixed(1)}%</b></span>`).join("");
    const by = { stock: 0, etf: 0, other: 0 };
    for (const r of p.known) { const k = itemKind(r.it); by[k === "stock" ? "stock" : k === "etf" ? "etf" : "other"] += r.h.value; }
    const parts = [["Stocks", by.stock], ["ETFs", by.etf], ["Other", by.other]].filter(([, v]) => v > 0).map(([l, v]) => `${l} ${((v / p.total) * 100).toFixed(0)}%`);
    el.allocSplit.textContent = parts.join("  ·  ") + (p.missing ? `  ·  ${p.missing} without a price yet` : "");
  }

  let portTotal = 0;
  function render() {
    const isAsk = state.tab === "ask";
    el.tabWatch.hidden = state.tab !== "watch";
    el.tabPort.hidden = state.tab !== "port";
    el.tabAsk.hidden = !isAsk;
    el.addForm.hidden = isAsk;
    el.addInput.placeholder = state.tab === "port" ? "Add a holding: ticker or name" : "Add a stock or ETF: ticker or name";
    document.querySelectorAll(".tabs button").forEach((b) => { const on = b.dataset.tab === state.tab; b.classList.toggle("on", on); b.setAttribute("aria-selected", on); });
    document.querySelectorAll("#filter-seg button").forEach((b) => b.classList.toggle("on", b.dataset.filter === state.filter));
    el.sortSelect.value = state.sort;

    if (isAsk) {
      el.list.hidden = el.empty.hidden = el.toolbar.hidden = true;
      renderChat();
      return;
    }
    const items = visibleItems();
    portTotal = state.tab === "port" ? portfolio().total : 0;
    const base = state.tab === "port" ? state.items.filter((i) => i.shares > 0) : state.items;
    el.toolbar.hidden = base.length === 0;
    el.list.innerHTML = items.map(rowHtml).join("");
    el.list.hidden = items.length === 0;
    el.empty.hidden = items.length !== 0;
    if (!items.length) {
      if (base.length) { el.emptyTitle.textContent = `No ${state.filter === "etf" ? "ETFs" : "stocks"} here`; el.emptyText.textContent = "Try another filter."; }
      else if (state.tab === "port") { el.emptyTitle.textContent = "Add your first holding"; el.emptyText.textContent = "Search a ticker above, then enter how many shares you own and what you paid. Or open any watchlist item and add a position."; }
      else { el.emptyTitle.textContent = "Start your watchlist"; el.emptyText.innerHTML = `Type a ticker like <button class="chip-btn" type="button" data-quick="AAPL">AAPL</button> <button class="chip-btn" type="button" data-quick="VOO">VOO</button> <button class="chip-btn" type="button" data-quick="TEVA">TEVA</button> above.`; }
    }
    state.fresh.clear();
    if (state.tab === "port") renderPortfolio(); else renderSummary();
    if (openSym) renderSheet();
  }

  function flashRow(sym) {
    const row = el.list.querySelector(`[data-sym="${CSS.escape(sym)}"]`);
    if (!row) return;
    row.classList.remove("enter"); void row.offsetWidth; row.classList.add("enter");
    row.scrollIntoView({ block: "nearest" });
  }

  function setSync(s) {
    if (state.mode !== "cloud") { el.sync.className = "sync"; el.syncText.textContent = "Local"; el.sync.title = "Saved on this device only"; return; }
    el.sync.className = `sync ${s}`;
    el.syncText.textContent = { live: "Synced", busy: "Syncing", err: "Offline" }[s] || "Synced";
    el.sync.title = s === "err" ? "Can't reach the sync server. Changes are kept here." : "Synced across your devices";
  }

  let toastTimer;
  function toast(text, actionLabel, onAction) {
    clearTimeout(toastTimer);
    el.toastText.textContent = text;
    el.toastAction.hidden = !actionLabel;
    el.toastAction.textContent = actionLabel || "";
    el.toastAction.onclick = onAction ? () => { el.toast.hidden = true; onAction(); } : null;
    el.toast.hidden = false;
    toastTimer = setTimeout(() => { el.toast.hidden = true; }, actionLabel ? 5000 : 2800);
  }

  // ---------- detail sheet ----------
  let openSym = null, sheetRange = "1d", sheetOpts = {};
  function openSheet(sym, opts = {}) {
    openSym = sym; sheetRange = "1d"; sheetOpts = opts;
    el.sheetWrap.hidden = false;
    document.documentElement.classList.add("sheet-open");
    renderSheet();
    loadSheetChart();
    ensureInsights([sym], !state.insights.has(sym)).catch(() => renderSheet());
    if (opts.focusShares) setTimeout(() => $("pos-shares")?.focus(), 60);
  }
  function closeSheet() {
    openSym = null; el.sheetWrap.hidden = true; el.sheet.innerHTML = "";
    document.documentElement.classList.remove("sheet-open");
  }

  async function loadSheetChart() {
    const sym = openSym, range = sheetRange, key = `${sym}:${range}`;
    if (range === "1d" && state.quotes.get(sym)?.spark?.length) state.charts.set(key, state.quotes.get(sym));
    if (!state.charts.has(key)) {
      try { state.charts.set(key, await fetchChart(sym, range)); } catch { /* shown as empty */ }
    }
    if (openSym === sym && sheetRange === range) drawSheetChart();
  }

  function drawSheetChart() {
    const box = $("chart-box");
    if (!box) return;
    const s = state.charts.get(`${openSym}:${sheetRange}`);
    const c = s?.spark || [];
    const label = $("sh-range-chg");
    if (c.length < 2) { box.innerHTML = `<div class="chart" style="display:grid;place-items:center;color:var(--muted);font-size:13px">No chart data</div>`; return; }
    const base = sheetRange === "1d" && s.prev ? s.prev : c[0];
    const last = c[c.length - 1];
    const pct = ((last - base) / base) * 100;
    const dir = dirOf(pct);
    const rl = { "1d": "today", "5d": "past week", "1mo": "past month", "1y": "past year", "5y": "past 5 years" }[sheetRange];
    if (label) { label.className = `sh-range-chg ${dir}-t`; label.textContent = sheetRange === "1d" ? "" : `${fmtPct(pct)} ${rl}`; }
    const W = 600, H = 150, P = 6;
    const vals = [...c, base], min = Math.min(...vals), max = Math.max(...vals), span = max - min || 1;
    const x = (i) => P + (i / (c.length - 1)) * (W - 2 * P);
    const y = (v) => P + (1 - (v - min) / span) * (H - 2 * P - 10) + 10;
    const d = c.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join("");
    box.innerHTML = `<svg class="chart ${dir}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <line class="base" x1="0" x2="${W}" y1="${y(base)}" y2="${y(base)}" vector-effect="non-scaling-stroke"/>
      <path class="a" d="${d}L${x(c.length - 1)} ${H}L${x(0)} ${H}Z"/>
      <path class="l" d="${d}" vector-effect="non-scaling-stroke"/>
      <line class="x" x1="0" x2="0" y1="0" y2="${H}" vector-effect="non-scaling-stroke" visibility="hidden"/>
    </svg><div class="chart-tip" hidden></div>`;
    const svg = box.querySelector("svg"), xl = svg.querySelector("line.x"), tip = box.querySelector(".chart-tip");
    const q = state.quotes.get(openSym);
    const move = (e) => {
      const rect = svg.getBoundingClientRect();
      const fx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const i = Math.round(fx * (c.length - 1));
      xl.setAttribute("x1", x(i)); xl.setAttribute("x2", x(i)); xl.setAttribute("visibility", "visible");
      const t = s.t?.[i];
      const when = t > 1e9 ? new Date(t * 1000).toLocaleString([], sheetRange === "1d" || sheetRange === "5d" ? { weekday: "short", hour: "2-digit", minute: "2-digit" } : { day: "numeric", month: "short", year: "numeric" }) : "";
      tip.hidden = false;
      tip.innerHTML = `${fmtPrice(c[i], q?.currency || s.currency)} <span class="muted">${esc(when)}</span>`;
      tip.style.left = `${Math.max(60, Math.min(rect.width - 60, fx * rect.width))}px`;
    };
    svg.addEventListener("pointermove", move);
    svg.addEventListener("pointerdown", move);
    svg.addEventListener("pointerleave", () => { xl.setAttribute("visibility", "hidden"); tip.hidden = true; });
  }

  function ratingBlock(ins, q) {
    const r = ins?.rating;
    if (!r) return "";
    const [label, cls] = RATING[r.key] || [r.key, "hold"];
    const pos = r.mean ? Math.max(0, Math.min(1, (r.mean - 1) / 4)) : 0.5;
    const c = r.counts, total = c ? c.sb + c.b + c.h + c.s + c.ss : 0;
    const dist = c && total ? `<div class="dist">${[["sb", c.sb], ["b", c.b], ["h", c.h], ["s", c.s], ["ss", c.ss]].filter(([, n]) => n).map(([k, n]) => `<span class="${k}" style="flex:${n}"></span>`).join("")}</div>
      <div class="dist-legend"><span class="up-t">${c.sb + c.b} buy</span><span>${c.h} hold</span><span class="down-t">${c.s + c.ss} sell</span></div>` : "";
    let target = "";
    const t = r.target;
    if (t?.mean && t.low && t.high && q?.price) {
      const lo = Math.min(t.low, q.price), hi = Math.max(t.high, q.price), sp = hi - lo || 1;
      const at = (v) => `${(((v - lo) / sp) * 100).toFixed(1)}%`;
      const up = ((t.mean - q.price) / q.price) * 100;
      target = `<div class="target">
        <h3>Price target <small class="${dirOf(up)}-t">${fmtPct(up, 1)} to average</small></h3>
        <div class="t-track"><span class="t-mark cur" style="left:${at(q.price)}"><span>Now</span></span><span class="t-mark avg" style="left:${at(t.mean)}"><span>${fmtPrice(t.mean, q.currency)}</span></span></div>
        <div class="t-ends"><span>Low ${fmtPrice(t.low, q.currency)}</span><span>High ${fmtPrice(t.high, q.currency)}</span></div>
      </div>`;
    }
    return `<section class="block">
      <h3>Analyst consensus <small>${r.analysts ? `${r.analysts} analysts` : ""}</small></h3>
      <div class="verdict ${cls}">
        <div class="big">${esc(label)}</div>
        <div class="gauge"><div class="gauge-track"><span class="gauge-dot" style="left:${(pos * 100).toFixed(1)}%"></span></div>
          <div class="gauge-labels"><span>Strong buy</span><span>Hold</span><span>Sell</span></div></div>
      </div>
      ${dist}${target}
      <p class="note">Wall Street analyst ratings via Yahoo Finance. A starting point for research, not a recommendation to trade.</p>
    </section>`;
  }

  function fundBlock(ins) {
    const f = ins?.fund;
    if (!f) return "";
    const pc = (v) => (v == null ? "n/a" : `${(v * 100).toFixed(2)}%`);
    const hold = f.holdings?.length ? `<h3 style="margin-top:14px">Top holdings</h3><ul class="holdings-list">${f.holdings.map((h) => `<li><b>${esc(h.symbol || "")}</b><div class="bar"><i style="width:${Math.min(100, (h.pct || 0) * 100 * 4)}%"></i></div><span class="w">${pc(h.pct)}</span></li>`).join("")}</ul>` : "";
    return `<section class="block">
      <h3>Fund profile <small>${esc(f.family)}</small></h3>
      <dl class="kv">
        <div><dt>Expense ratio</dt><dd>${pc(f.expense)}</dd></div>
        <div><dt>Category</dt><dd>${esc(f.category) || "n/a"}</dd></div>
        <div><dt>Total assets</dt><dd>${f.assets ? `$${fmtBig(f.assets)}` : "n/a"}</dd></div>
        <div><dt>Yield</dt><dd>${pc(f.yield)}</dd></div>
        <div><dt>YTD return</dt><dd>${pc(f.ytd)}</dd></div>
      </dl>${hold}
      <p class="note">ETFs don't get analyst buy/sell ratings. Compare cost, what's inside, and overlap with what you already own.</p>
    </section>`;
  }

  function statsBlock(ins, q) {
    const s = ins?.stats;
    if (!s || ins.fund) return "";
    const pc = (v) => (v == null ? "n/a" : `${(v * 100).toFixed(2)}%`);
    const f2 = (v) => (v == null ? "n/a" : v.toFixed(2));
    return `<section class="block"><h3>Key stats</h3><dl class="kv">
      <div><dt>Market cap</dt><dd>${fmtBig(s.marketCap)}</dd></div>
      <div><dt>P/E (trailing / fwd)</dt><dd>${f2(s.pe)} / ${f2(s.fpe)}</dd></div>
      <div><dt>52-week range</dt><dd>${s.low52 != null ? `${fmtPrice(s.low52, q?.currency)} to ${fmtPrice(s.high52, q?.currency)}` : "n/a"}</dd></div>
      <div><dt>Dividend yield</dt><dd>${pc(s.div)}</dd></div>
      <div><dt>Revenue growth</dt><dd>${pc(s.growth)}</dd></div>
      <div><dt>Beta</dt><dd>${f2(s.beta)}</dd></div>
    </dl></section>`;
  }

  function renderSheet() {
    const sym = openSym;
    const it = state.items.find((i) => i.symbol === sym);
    if (!it) return closeSheet();
    const q = state.quotes.get(sym), ins = state.insights.get(sym);
    const h = holdingOf(it);
    const kind = itemKind(it);
    const name = it.name || q?.name || ins?.name || "";
    const insLoading = !ins && kind !== "crypto" && kind !== "index";
    const activeEl = document.activeElement?.id;
    const shVal = $("pos-shares")?.value, avVal = $("pos-avg")?.value;
    el.sheet.innerHTML = `
      <div class="grabber"></div>
      <div class="sh-head">
        <div class="avatar" style="--h:${hue(sym)}">${esc(initials(sym))}</div>
        <div class="sh-id"><h2 class="sh-sym" id="sh-sym">${esc(sym)} ${tagFor(it)}</h2><div class="sh-name">${esc(name)}</div></div>
        <button class="icon-btn sh-close" data-close type="button" aria-label="Close"><svg viewBox="0 0 24 24" width="18" height="18"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button>
      </div>
      <div class="sh-price"><span class="big">${q ? fmtPrice(q.price, q.currency) : "n/a"}</span>${q ? `<span class="chg ${dirOf(q.pct)}">${fmtPct(q.pct)} today</span>` : ""}</div>
      <div id="sh-range-chg" class="sh-range-chg muted">&nbsp;</div>
      <div id="chart-box" class="chart-box"><div class="chart"></div></div>
      <div class="ranges">${["1d", "5d", "1mo", "1y", "5y"].map((r) => `<button type="button" data-range="${r}" class="${r === sheetRange ? "on" : ""}">${{ "1d": "1D", "5d": "1W", "1mo": "1M", "1y": "1Y", "5y": "5Y" }[r]}</button>`).join("")}</div>

      ${ratingBlock(ins, q)}${fundBlock(ins)}${statsBlock(ins, q)}
      ${insLoading ? `<section class="block"><span class="skel" style="width:40%"></span><br><span class="skel" style="width:80%;margin-top:10px"></span></section>` : ""}

      <section class="block">
        <h3>Your position ${h?.value != null ? `<small>${fmtUsd(h.value)}</small>` : ""}</h3>
        <form id="pos-form" class="pos-form">
          <label class="field"><span>Shares</span><input id="pos-shares" type="number" inputmode="decimal" step="any" min="0" placeholder="0" value="${it.shares ?? ""}"></label>
          <label class="field"><span>Avg cost${q?.currency && q.currency !== "USD" ? ` (${esc(q.currency)})` : ""}</span><input id="pos-avg" type="number" inputmode="decimal" step="any" min="0" placeholder="Optional" value="${it.avg_cost ?? ""}"></label>
          <button class="btn btn-primary" type="submit">Save</button>
        </form>
        ${h?.value != null ? `<div class="pos-stats">
          <span class="pill ${dirOf(h.day)}">Today ${fmtUsd(h.day, true)}</span>
          ${h.plPct != null ? `<span class="pill ${dirOf(h.pl)}">Return ${fmtUsd(h.pl, true)} (${fmtPct(h.plPct)})</span>` : ""}
          ${it.shares > 0 ? `<button class="link" type="button" data-clear-pos>Clear position</button>` : ""}
        </div>` : ""}
      </section>

      <div class="sh-actions">
        <button class="btn btn-primary wide" type="button" data-yahoo>Open on Yahoo Finance</button>
        <button class="btn btn-soft" type="button" data-ask-about>Ask about ${esc(sym)}</button>
        <button class="btn btn-danger" type="button" data-remove>Remove</button>
      </div>`;
    if (shVal !== undefined && activeEl?.startsWith("pos-")) { $("pos-shares").value = shVal; $("pos-avg").value = avVal; $(activeEl)?.focus(); }
    drawSheetChart();
  }

  el.sheetWrap.addEventListener("click", (e) => {
    if (e.target.closest("[data-close]")) return closeSheet();
    const rb = e.target.closest("[data-range]");
    if (rb) { sheetRange = rb.dataset.range; el.sheet.querySelectorAll("[data-range]").forEach((b) => b.classList.toggle("on", b === rb)); $("chart-box").innerHTML = `<div class="chart"></div>`; loadSheetChart(); return; }
    if (e.target.closest("[data-yahoo]")) return openUrl(yahooUrl(openSym));
    if (e.target.closest("[data-remove]")) { const s = openSym; closeSheet(); return removeSymbol(s); }
    if (e.target.closest("[data-clear-pos]")) return setPosition(openSym, null, null);
    if (e.target.closest("[data-ask-about]")) {
      const s = openSym, k = itemKind(state.items.find((i) => i.symbol === s) || {});
      closeSheet(); switchTab("ask");
      el.askInput.value = k === "etf" ? `Is ${s} a good ETF to hold given my portfolio? How does it compare to alternatives?` : `Should I buy, hold or sell ${s} given my portfolio? What are the main risks?`;
      el.askInput.focus(); autosize();
    }
  });
  el.sheetWrap.addEventListener("submit", (e) => {
    if (e.target.id !== "pos-form") return;
    e.preventDefault();
    const shares = num($("pos-shares").value), avg = num($("pos-avg").value);
    setPosition(openSym, shares > 0 ? shares : null, shares > 0 && avg > 0 ? avg : null);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && openSym) closeSheet(); });

  // ---------- Ask ----------
  function buildContext() {
    const p = portfolio();
    const ins = (s) => state.insights.get(s);
    const analyst = (s, q) => {
      const r = ins(s)?.rating; if (!r) return undefined;
      return { consensus: r.key, mean: r.mean, analysts: r.analysts, targetMean: r.target?.mean, upsidePct: r.target?.mean && q?.price ? +(((r.target.mean - q.price) / q.price) * 100).toFixed(1) : undefined };
    };
    const base = (it) => {
      const q = state.quotes.get(it.symbol), f = ins(it.symbol)?.fund;
      return {
        symbol: it.symbol, name: it.name || q?.name, type: itemKind(it) || undefined,
        price: q?.price != null ? +q.price.toFixed(4) : undefined, currency: q?.currency, dayChangePct: q?.pct != null ? +q.pct.toFixed(2) : undefined,
        analyst: analyst(it.symbol, q),
        fund: f ? { expenseRatioPct: f.expense != null ? +(f.expense * 100).toFixed(3) : undefined, category: f.category || undefined, top: f.holdings?.slice(0, 5).map((h) => h.symbol).filter(Boolean) } : undefined,
      };
    };
    return {
      asOf: new Date().toISOString(), baseCurrency: "USD",
      portfolio: {
        totalValueUSD: +p.total.toFixed(2), dayChangeUSD: +p.day.toFixed(2), totalReturnPct: p.plPct != null ? +p.plPct.toFixed(2) : undefined,
        holdings: p.rows.map(({ it, h }) => ({ ...base(it), shares: it.shares, avgCost: it.avg_cost ?? undefined, valueUSD: h.value != null ? +h.value.toFixed(2) : undefined, weightPct: h.value != null && p.total ? +((h.value / p.total) * 100).toFixed(1) : undefined, returnPct: h.plPct != null ? +h.plPct.toFixed(2) : undefined })),
      },
      watchlist: state.items.filter((i) => !(i.shares > 0)).map(base),
    };
  }

  function md(src) {
    const inline = (s) => s
      .replace(/\*\*(.+?)\*\*/g, "<b>$1</b>")
      .replace(/`([^`]+)`/g, "<code>$1</code>")
      .replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, "$1<i>$2</i>");
    let out = "", list = null;
    const close = () => { if (list) { out += `</${list}>`; list = null; } };
    for (const raw of esc(src).split("\n")) {
      const line = raw.trimEnd();
      let m;
      if ((m = line.match(/^#{1,4}\s+(.*)/))) { close(); out += `<h4>${inline(m[1])}</h4>`; }
      else if ((m = line.match(/^\s*[-*•]\s+(.*)/))) { if (list !== "ul") { close(); out += "<ul>"; list = "ul"; } out += `<li>${inline(m[1])}</li>`; }
      else if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { if (list !== "ol") { close(); out += "<ol>"; list = "ol"; } out += `<li>${inline(m[1])}</li>`; }
      else if (!line.trim()) close();
      else { close(); out += `<p>${inline(line)}</p>`; }
    }
    close();
    return out;
  }

  let asking = false;
  function renderChat() {
    el.starters.hidden = state.chat.length > 0;
    el.chat.innerHTML = state.chat.map((m) => {
      if (m.role === "user") return `<div class="msg user">${esc(m.content)}</div>`;
      if (m.fallback) return `<div class="msg ai"><p>${esc(m.content)}</p><button class="btn btn-soft open-claude" type="button" data-open-claude="${esc(m.fallback)}">Open this question in Claude</button></div>`;
      return `<div class="msg ai${m.error ? " err" : ""}">${m.error ? esc(m.content) : md(m.content)}</div>`;
    }).join("") + (asking ? `<div class="msg ai"><span class="typing"><i></i><i></i><i></i></span></div>` : "");
    el.askSend.disabled = asking;
  }
  function saveChat() { safeSet("sw.chat", JSON.stringify(state.chat.slice(-30))); }

  function claudePrompt(question) {
    return `I use a stock tracker (Wolfpack). Here is my current portfolio and watchlist as JSON (prices in their own currency, totals in USD):\n\n${JSON.stringify(buildContext())}\n\nQuestion: ${question}\n\nPlease give balanced, educational analysis (diversification, concentration, valuation, fees, analyst consensus, risks). If you suggest anything to buy, give a few candidates with pros and cons rather than one pick, and ask about my time horizon and risk tolerance if it matters.`;
  }

  async function ask(question) {
    question = question.trim();
    if (!question || asking) return;
    state.chat.push({ role: "user", content: question });
    asking = true; saveChat(); renderChat(); scrollChat();
    try {
      if (!sb || state.mode !== "cloud") throw Object.assign(new Error("signin"), { fallback: true });
      const history = state.chat.filter((m) => !m.error && !m.fallback).slice(-12).map(({ role, content }) => ({ role, content }));
      const data = await fn("ask", { messages: history, context: buildContext() });
      state.chat.push({ role: "assistant", content: data.answer || "No answer." });
    } catch (e) {
      const why = e.fallback
        ? (sb ? "Sign in to use the built-in assistant. You can also ask Claude directly with your portfolio attached:" : "The built-in assistant needs cloud sync set up. You can ask Claude directly with your portfolio attached:")
        : e.status === 404 ? "The assistant function isn't deployed yet (see README, step 5). Meanwhile, ask Claude directly:"
        : `The assistant couldn't answer (${e.message}). You can ask Claude directly:`;
      state.chat.push({ role: "assistant", content: why, fallback: question });
    } finally {
      asking = false; saveChat(); renderChat(); scrollChat();
    }
  }
  function scrollChat() { (el.chat.lastElementChild || el.chat).scrollIntoView({ block: "end", behavior: "smooth" }); }
  function autosize() { el.askInput.style.height = "auto"; el.askInput.style.height = `${Math.min(140, el.askInput.scrollHeight)}px`; }

  el.askForm.addEventListener("submit", (e) => { e.preventDefault(); const q = el.askInput.value; el.askInput.value = ""; autosize(); ask(q); });
  el.askInput.addEventListener("input", autosize);
  el.askInput.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); el.askForm.requestSubmit(); } });
  el.starters.addEventListener("click", (e) => { const b = e.target.closest(".starter"); if (b) ask(b.textContent); });
  el.askClear.addEventListener("click", () => { state.chat = []; saveChat(); renderChat(); });
  el.chat.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-open-claude]");
    if (!b) return;
    const prompt = claudePrompt(b.dataset.openClaude);
    try { await navigator.clipboard.writeText(prompt); toast("Prompt copied. Paste it if Claude opens empty."); } catch { /* clipboard blocked */ }
    openUrl(`https://claude.ai/new?q=${encodeURIComponent(prompt.slice(0, 6000))}`);
  });

  // ---------- suggestions ----------
  let suggestions = [], active = -1, lastQuery = "";
  const runSearch = debounce(async (q) => {
    if (q !== el.addInput.value.trim() || !q) return;
    try {
      const res = await searchSymbols(q);
      if (q !== el.addInput.value.trim()) return;
      lastQuery = q; suggestions = res; active = res.length ? 0 : -1;
      drawSuggest();
    } catch { closeSuggest(); }
  }, 200);

  function drawSuggest() {
    if (!suggestions.length) return closeSuggest();
    el.suggest.innerHTML = suggestions.map((s, i) => {
      const k = kindOf(s.type);
      const tag = k === "etf" ? `<span class="tag">ETF</span>` : k === "crypto" ? `<span class="tag">Crypto</span>` : k === "index" ? `<span class="tag">Index</span>` : "";
      return `<li role="option" data-i="${i}" aria-selected="${i === active}">
        <div class="avatar" style="--h:${hue(s.symbol)}">${esc(initials(s.symbol))}</div>
        <div style="min-width:0"><div class="s-sym">${esc(s.symbol)}${tag}</div><div class="s-name">${esc(s.name)}</div></div>
        ${state.items.some((i) => i.symbol === s.symbol) ? `<div class="s-added">Added</div>` : `<div class="s-ex">${esc(s.exchange)}</div>`}
      </li>`;
    }).join("");
    el.suggest.hidden = false;
  }
  function closeSuggest() { el.suggest.hidden = true; suggestions = []; active = -1; }

  // ---------- views ----------
  function showView(name) {
    el.auth.hidden = name !== "auth";
    el.main.hidden = name !== "main";
  }
  function switchTab(t) {
    state.tab = t; safeSet("sw.tab", t);
    if (t !== "port" && state.sort === "value") { state.sort = "added"; safeSet("sw.sort", "added"); }
    render();
    window.scrollTo({ top: 0 });
  }

  let signup = false;
  function setAuthMode(isSignup) {
    signup = isSignup;
    el.authSubmit.textContent = isSignup ? "Create account" : "Sign in";
    el.authSwitchText.textContent = isSignup ? "Have an account?" : "New here?";
    el.authToggle.textContent = isSignup ? "Sign in" : "Create an account";
    el.authPass.autocomplete = isSignup ? "new-password" : "current-password";
    authMsg("");
  }
  function authMsg(text, kind) { el.authMsg.textContent = text; el.authMsg.className = `auth-msg ${kind || ""}`; }

  function hydrateInsightsFromCache() { for (const it of state.items) { const c = cachedInsights(it.symbol); if (c) state.insights.set(it.symbol, c); } }

  async function enterCloud(user) {
    state.mode = "cloud"; state.user = user;
    safeDel("sw.mode");
    el.menuEmail.textContent = user.email;
    el.menuSignin.hidden = true; el.menuSignout.hidden = false;
    state.items = loadCache();
    hydrateInsightsFromCache();
    showView("main"); render(); setSync("busy");
    try {
      let rows = await cloudLoad();
      const local = loadJSON("sw.items", []);
      if (!rows.length && local.length) {
        const { error } = await sb.from("watchlist").insert(local.map(rowFor));
        if (!error) { safeDel("sw.items"); rows = await cloudLoad(); toast(`Moved ${local.length} items to your account`); }
      }
      state.items = rows; saveCache(); render();
      subscribeRealtime();
    } catch (e) {
      console.warn("cloud load failed; showing cached list", e);
    }
    refreshQuotes();
  }

  function enterLocal() {
    state.mode = "local"; state.user = null;
    if (HAS_CLOUD) safeSet("sw.mode", "local");
    el.menuEmail.textContent = HAS_CLOUD ? "Saved on this device only." : "Cloud sync isn't set up yet. Add your Supabase keys in config.js.";
    el.menuSignin.hidden = !HAS_CLOUD; el.menuSignout.hidden = true;
    state.items = loadCache();
    hydrateInsightsFromCache();
    setSync(); showView("main"); render(); refreshQuotes();
  }

  // ---------- events ----------
  el.authToggle.addEventListener("click", () => setAuthMode(!signup));
  el.useLocal.addEventListener("click", enterLocal);
  el.authForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const email = el.authEmail.value.trim(), password = el.authPass.value;
    el.authSubmit.disabled = true; authMsg("");
    try {
      if (signup) {
        const { data, error } = await sb.auth.signUp({ email, password });
        if (error) throw error;
        if (!data.session) { setAuthMode(false); authMsg("Check your email to confirm, then sign in.", "ok"); }
      } else {
        const { error } = await sb.auth.signInWithPassword({ email, password });
        if (error) throw error;
      }
    } catch (err) {
      authMsg(err.message || "Something went wrong", "err");
    } finally {
      el.authSubmit.disabled = false;
    }
  });

  function syncThemeSeg() { document.querySelectorAll("[data-theme-opt]").forEach((b) => b.classList.toggle("on", b.dataset.themeOpt === window.swTheme?.get())); }
  document.querySelectorAll("[data-theme-opt]").forEach((b) => b.addEventListener("click", () => { window.swTheme?.set(b.dataset.themeOpt); syncThemeSeg(); }));
  syncThemeSeg();

  el.menuBtn.addEventListener("click", (e) => { e.stopPropagation(); el.menu.hidden = !el.menu.hidden; });
  document.addEventListener("click", (e) => {
    if (!el.menu.contains(e.target) && !el.menuBtn.contains(e.target)) el.menu.hidden = true;
    if (!el.addForm.contains(e.target)) closeSuggest();
  });
  el.menuSignout.addEventListener("click", async () => { el.menu.hidden = true; await sb.auth.signOut(); });
  el.menuSignin.addEventListener("click", () => { el.menu.hidden = true; safeDel("sw.mode"); setAuthMode(false); showView("auth"); });
  el.refresh.addEventListener("click", () => { refreshQuotes(); });

  document.querySelectorAll(".tabs button").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));
  document.querySelectorAll("#filter-seg button").forEach((b) => b.addEventListener("click", () => { state.filter = b.dataset.filter; safeSet("sw.filter", state.filter); render(); }));
  el.sortSelect.addEventListener("change", () => { state.sort = el.sortSelect.value; safeSet("sw.sort", state.sort); render(); });

  el.addInput.addEventListener("input", () => { const q = el.addInput.value.trim(); if (!q) return closeSuggest(); runSearch(q); });
  el.addInput.addEventListener("keydown", (e) => {
    if (el.suggest.hidden) return;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + suggestions.length) % suggestions.length;
      drawSuggest();
    } else if (e.key === "Escape") closeSuggest();
  });
  el.suggest.addEventListener("mousedown", (e) => {
    const li = e.target.closest("li[data-i]");
    if (!li) return;
    e.preventDefault();
    const s = suggestions[+li.dataset.i];
    el.addInput.value = ""; closeSuggest(); addSymbol(s.symbol, s);
  });
  el.addForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const raw = el.addInput.value.trim();
    if (!raw) return;
    // Exact ticker match wins; otherwise take the highlighted suggestion (so "vanguard" adds VOO, not "VANGUARD").
    const fresh = lastQuery === raw;
    const exact = fresh && suggestions.find((s) => s.symbol.toUpperCase() === raw.toUpperCase());
    const pick = fresh && active >= 0 ? suggestions[active] : null;
    el.addInput.value = ""; closeSuggest();
    if (exact) addSymbol(exact.symbol, exact);
    else if (pick) addSymbol(pick.symbol, pick);
    else addSymbol(raw);
  });

  el.list.addEventListener("click", (e) => {
    const row = e.target.closest(".row");
    if (!row) return;
    if (e.metaKey || e.ctrlKey) return openUrl(yahooUrl(row.dataset.sym));
    openSheet(row.dataset.sym);
  });
  el.list.addEventListener("auxclick", (e) => { const row = e.target.closest(".row"); if (row && e.button === 1) openUrl(yahooUrl(row.dataset.sym)); });
  el.list.addEventListener("keydown", (e) => {
    const row = e.target.closest(".row");
    if (!row || e.target !== row) return;
    if (e.key === "Enter") openSheet(row.dataset.sym);
    else if (e.key === "Delete" || e.key === "Backspace") { const next = row.nextElementSibling || row.previousElementSibling; removeSymbol(row.dataset.sym); if (next) el.list.querySelector(`[data-sym="${CSS.escape(next.dataset.sym)}"]`)?.focus(); }
    else if (e.key === "ArrowDown") { e.preventDefault(); row.nextElementSibling?.focus(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); (row.previousElementSibling || el.addInput).focus(); }
  });
  el.main.addEventListener("click", (e) => { const b = e.target.closest("[data-quick]"); if (b) addSymbol(b.dataset.quick); });

  setInterval(() => { if (document.visibilityState === "visible") refreshQuotes(); }, REFRESH_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (state.mode === "cloud") reloadFromCloud().catch(() => setSync("err"));
    refreshQuotes();
  });

  // ---------- boot ----------
  // ---------- updates ----------
  const upd = { box: $("update"), title: $("update-title"), sub: $("update-sub"), go: $("update-go"), x: $("update-x") };
  function newer(a, b) { const pa = a.split(".").map(Number), pb = b.split(".").map(Number); for (let i = 0; i < 3; i++) { if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0); } return false; }
  function showUpdate(title, sub, label, onGo, dismissKey) {
    if (dismissKey && safeGet("sw.updDismiss") === dismissKey) return;
    upd.title.textContent = title; upd.sub.textContent = sub; upd.go.textContent = label;
    upd.go.onclick = onGo;
    upd.x.onclick = () => { upd.box.hidden = true; if (dismissKey) safeSet("sw.updDismiss", dismissKey); };
    upd.box.hidden = false;
  }

  // Extension: compare the installed version with the one published on GitHub Pages.
  async function checkExtensionUpdate() {
    if (!IS_EXT || !CFG.updateUrl || !window.chrome?.runtime?.getManifest) return;
    const last = +safeGet("sw.updChecked") || 0;
    let remote = loadJSON("sw.updRemote", null);
    if (!remote || Date.now() - last > 3600 * 1000) {
      try {
        const r = await fetch(`${CFG.updateUrl}?t=${Date.now()}`, { cache: "no-store" });
        if (r.ok) { remote = await r.json(); safeSet("sw.updRemote", JSON.stringify(remote)); safeSet("sw.updChecked", String(Date.now())); }
      } catch { /* offline: try next time */ }
    }
    const local = chrome.runtime.getManifest().version;
    if (remote?.version && newer(remote.version, local)) {
      showUpdate(`Wolfpack ${remote.version} is out`, remote.notes ? `${remote.notes} Pull in GitHub Desktop, then reload.` : "Pull in GitHub Desktop, then reload the extension.",
        "Open extensions", () => chrome.tabs.create({ url: `chrome://extensions/?id=${chrome.runtime.id}` }), remote.version);
    }
  }

  // Web app: a new service worker means new files are already downloaded.
  if (!IS_EXT && "serviceWorker" in navigator && location.protocol === "https:") {
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.register("sw.js").then((reg) => {
      document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") reg.update().catch(() => {}); });
    }).catch(() => {});
    navigator.serviceWorker.addEventListener("controllerchange", async () => {
      if (!hadController) return;
      let v = "";
      try { v = (await (await fetch("version.json", { cache: "no-store" })).json()).version; } catch { /* ignore */ }
      showUpdate(v ? `Wolfpack ${v} is ready` : "A new version is ready", "Reload to switch to it.", "Reload", () => location.reload());
    });
  }

  async function boot() {
    if (!sb) return enterLocal();
    sb.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_IN" && session?.user && state.user?.id !== session.user.id) enterCloud(session.user);
      if (event === "SIGNED_OUT") {
        if (channel) { sb.removeChannel(channel); channel = null; }
        state.user = null; state.items = []; state.quotes.clear();
        setAuthMode(false); showView("auth");
      }
    });
    const { data } = await sb.auth.getSession();
    if (state.user) return;
    if (data.session?.user) return enterCloud(data.session.user);
    if (safeGet("sw.mode") === "local") return enterLocal();
    setAuthMode(false); showView("auth");
  }
  boot();
  checkExtensionUpdate();
})();

// Supabase Edge Function "quotes": a small proxy to Yahoo Finance.
// Browsers can't call Yahoo directly (no CORS), so the installable app asks this function.
// The Chrome extension calls Yahoo directly and only uses this as a fallback for analyst data.
//
// Deploy:  supabase functions deploy quotes
//
// POST { symbols: ["AAPL","VOO"] }            -> { quotes: [...] }        price, day change, intraday sparkline
// POST { search: "nvidia" }                   -> { results: [...] }       symbol search (stocks, ETFs, ...)
// POST { chart: { symbol: "AAPL", range } }   -> { chart: {...} }         range: 1d | 5d | 1mo | 1y | 5y
// POST { insights: "AAPL" }                   -> { insights: {...} }      analyst consensus, targets, stats, ETF profile

const Y1 = "https://query1.finance.yahoo.com";
const Y2 = "https://query2.finance.yahoo.com";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const SYMBOL_RE = /^[\^A-Za-z0-9.\-=]{1,20}$/;
const RANGES: Record<string, string> = { "1d": "5m", "5d": "30m", "1mo": "1d", "1y": "1wk", "5y": "1mo" };

// deno-lint-ignore no-explicit-any
type Any = any;

async function chart(symbol: string, range = "1d") {
  const interval = RANGES[range] ?? "1d";
  const res = await fetch(`${Y1}/v8/finance/chart/${encodeURIComponent(symbol)}?range=${range}&interval=${interval}&includePrePost=false`, { headers: { "User-Agent": UA } });
  if (res.status === 404) return { symbol, error: "notfound" };
  if (!res.ok) return { symbol, error: "error" };
  const j: Any = await res.json();
  const r = j?.chart?.result?.[0];
  if (!r) return { symbol, error: "notfound" };
  const m = r.meta ?? {};
  const rawC: (number | null)[] = r.indicators?.quote?.[0]?.close ?? [];
  const rawT: number[] = r.timestamp ?? [];
  const t: number[] = [], c: number[] = [];
  rawC.forEach((v, i) => { if (v != null) { c.push(v); t.push(rawT[i] ?? i); } });
  const price = m.regularMarketPrice ?? c.at(-1);
  const prev = m.chartPreviousClose ?? m.previousClose;
  const change = price != null && prev ? price - prev : null;
  return {
    symbol, price, prev, change, pct: change != null ? (change / prev) * 100 : null,
    currency: m.currency, name: m.shortName ?? m.longName ?? "", type: m.instrumentType ?? "",
    spark: c, t, ts: Date.now(),
  };
}

const TYPES = new Set(["EQUITY", "ETF", "INDEX", "MUTUALFUND", "CRYPTOCURRENCY"]);
async function search(q: string) {
  const res = await fetch(`${Y1}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=8&newsCount=0&listsCount=0`, { headers: { "User-Agent": UA } });
  if (!res.ok) return [];
  const j: Any = await res.json();
  return (j.quotes ?? [])
    .filter((x: Any) => x.symbol && TYPES.has(x.quoteType))
    .map((x: Any) => ({ symbol: x.symbol, name: x.shortname ?? x.longname ?? "", exchange: x.exchDisp ?? x.exchange ?? "", type: x.quoteType }));
}

// Yahoo's quoteSummary needs a cookie + crumb pair. Cached per function instance.
let session: { cookie: string; crumb: string; at: number } | null = null;
async function yahooSession(force = false) {
  if (session && !force && Date.now() - session.at < 30 * 60 * 1000) return session;
  const r1 = await fetch("https://fc.yahoo.com/", { headers: { "User-Agent": UA }, redirect: "manual" });
  const setCookie = r1.headers.get("set-cookie") ?? "";
  const cookie = setCookie.split(/,(?=[^;]+=)/).map((c) => c.split(";")[0].trim()).filter(Boolean).join("; ");
  await r1.body?.cancel();
  const r2 = await fetch(`${Y1}/v1/test/getcrumb`, { headers: { "User-Agent": UA, Cookie: cookie } });
  const crumb = (await r2.text()).trim();
  if (!r2.ok || !crumb || crumb.includes("<")) throw new Error("Yahoo session failed");
  session = { cookie, crumb, at: Date.now() };
  return session;
}

const MODULES = "price,summaryDetail,financialData,recommendationTrend,defaultKeyStatistics,fundProfile,topHoldings";
async function insights(symbol: string, retry = true): Promise<Any> {
  const s = await yahooSession(!retry);
  const res = await fetch(`${Y2}/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${MODULES}&crumb=${encodeURIComponent(s.crumb)}`, {
    headers: { "User-Agent": UA, Cookie: s.cookie },
  });
  if (res.status === 401 && retry) return insights(symbol, false);
  if (!res.ok) throw new Error(`Yahoo ${res.status}`);
  const j: Any = await res.json();
  const r = j?.quoteSummary?.result?.[0];
  if (!r) throw new Error("no data");
  return normInsights(symbol, r);
}

// Same shape as normInsights() in app.js.
function normInsights(symbol: string, r: Any) {
  const v = (o: Any) => (o == null ? null : typeof o === "object" ? (o.raw ?? null) : o);
  const p = r.price ?? {}, sd = r.summaryDetail ?? {}, fd = r.financialData ?? {}, ks = r.defaultKeyStatistics ?? {};
  const fp = r.fundProfile ?? {}, th = r.topHoldings ?? {};
  const trend: Any[] = r.recommendationTrend?.trend ?? [];
  const t0 = trend.find((t) => t.period === "0m") ?? trend[0];
  const key = fd.recommendationKey && fd.recommendationKey !== "none" ? fd.recommendationKey : null;
  const type = p.quoteType ?? "";
  const isFund = type === "ETF" || type === "MUTUALFUND";
  return {
    symbol, type, name: p.longName ?? p.shortName ?? "", ts: Date.now(),
    rating: key ? {
      key, mean: v(fd.recommendationMean), analysts: v(fd.numberOfAnalystOpinions),
      counts: t0 ? { sb: t0.strongBuy ?? 0, b: t0.buy ?? 0, h: t0.hold ?? 0, s: t0.sell ?? 0, ss: t0.strongSell ?? 0 } : null,
      target: { mean: v(fd.targetMeanPrice), high: v(fd.targetHighPrice), low: v(fd.targetLowPrice) },
    } : null,
    stats: {
      marketCap: v(sd.marketCap) ?? v(p.marketCap), pe: v(sd.trailingPE), fpe: v(sd.forwardPE) ?? v(ks.forwardPE),
      div: v(sd.dividendYield) ?? v(sd.yield), low52: v(sd.fiftyTwoWeekLow), high52: v(sd.fiftyTwoWeekHigh),
      beta: v(sd.beta) ?? v(ks.beta), margin: v(fd.profitMargins), growth: v(fd.revenueGrowth),
    },
    fund: isFund ? {
      expense: v(fp.feesExpensesInvestment?.annualReportExpenseRatio) ?? v(ks.annualReportExpenseRatio) ?? v(sd.expenseRatio),
      category: fp.categoryName ?? ks.category ?? "", family: fp.family ?? ks.fundFamily ?? "",
      assets: v(sd.totalAssets) ?? v(ks.totalAssets), yield: v(sd.yield), ytd: v(ks.ytdReturn),
      holdings: (th.holdings ?? []).slice(0, 8).map((h: Any) => ({ symbol: h.symbol, name: h.holdingName, pct: v(h.holdingPercent) })),
    } : null,
  };
}

const clean = (s: unknown) => String(s ?? "").trim().toUpperCase();

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);
  try {
    const body: Any = await req.json();
    if (typeof body.search === "string") {
      const q = body.search.trim().slice(0, 40);
      return json({ results: q ? await search(q) : [] });
    }
    if (body.chart) {
      const sym = clean(body.chart.symbol);
      if (!SYMBOL_RE.test(sym)) return json({ error: "bad symbol" }, 400);
      return json({ chart: await chart(sym, RANGES[body.chart.range] ? body.chart.range : "1d") });
    }
    if (body.insights) {
      const sym = clean(body.insights);
      if (!SYMBOL_RE.test(sym)) return json({ error: "bad symbol" }, 400);
      return json({ insights: await insights(sym) });
    }
    const symbols: string[] = Array.isArray(body.symbols) ? body.symbols : [];
    const list = [...new Set(symbols.map(clean).filter((s) => SYMBOL_RE.test(s)))].slice(0, 80);
    const quotes = await Promise.all(list.map((s) => chart(s).catch(() => ({ symbol: s, error: "error" }))));
    return json({ quotes });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "bad request" }, 400);
  }
});

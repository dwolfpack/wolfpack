// Supabase Edge Function "ask" (Wolfpack): answers questions about the user's portfolio with Claude.
// Only signed-in users can call it, so nobody else can spend your API credits.
//
// Setup:
//   supabase secrets set ANTHROPIC_API_KEY=sk-ant-...        (console.anthropic.com > API keys)
//   supabase secrets set ANTHROPIC_MODEL=claude-sonnet-5-5   (optional; this is the default)
//   supabase functions deploy ask
//
// POST { messages: [{role, content}], context: {...portfolio + watchlist...} } -> { answer }

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const SYSTEM = `You are the research assistant inside Wolfpack, a personal stock and ETF tracker.
You get the user's portfolio (holdings, weights, cost basis, returns) and watchlist as JSON, including Wall Street analyst consensus, price targets and ETF data where available. Prices are in each instrument's own currency; totals are in USD.

How to answer:
- Ground every point in the user's actual data: name their holdings, weights and numbers. Do the arithmetic for them.
- Be balanced and specific. Cover the things that matter: concentration and diversification (single stocks vs broad ETFs, sector and country exposure, overlap between ETFs and their stocks), valuation, fees (expense ratios), analyst consensus and target upside, and risk.
- When asked what to buy, sell or hold, give a short list of candidates or options with clear pros, cons and what would change your view, rather than one confident pick. Broad, low-cost index ETFs are a reasonable default to mention for diversification.
- Analyst ratings are opinions, not facts, and targets are often wrong. Say so briefly when you lean on them.
- If time horizon, goals or risk tolerance would change the answer and you don't know them, ask one short question at the end.
- You don't have live news. If something depends on very recent events, say so.
- Keep it tight: short paragraphs and bullet lists, no filler, no long disclaimers. Add one short line at the end saying this is research, not personal financial advice.
- Reply in the same language the user writes in.`;

async function userFromRequest(req: Request) {
  const auth = req.headers.get("Authorization") ?? "";
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
    headers: { Authorization: auth, apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "" },
  });
  if (!res.ok) return null;
  const u = await res.json();
  return u?.id ? u : null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  const user = await userFromRequest(req);
  if (!user) return json({ error: "Sign in to use the assistant" }, 401);

  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "ANTHROPIC_API_KEY is not set on the server" }, 500);

  try {
    const { messages, context } = await req.json();
    const history = (Array.isArray(messages) ? messages : [])
      .filter((m: { role: string; content: unknown }) => (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
      .slice(-12)
      .map((m: { role: string; content: string }) => ({ role: m.role, content: m.content.slice(0, 4000) }));
    while (history.length && history[0].role !== "user") history.shift();
    if (!history.length) return json({ error: "No question" }, 400);

    const ctx = JSON.stringify(context ?? {}).slice(0, 60000);
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: Deno.env.get("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5",
        max_tokens: 1500,
        system: `${SYSTEM}\n\nThe user's data right now:\n${ctx}`,
        messages: history,
      }),
    });
    const data = await res.json();
    if (!res.ok) return json({ error: data?.error?.message ?? `Claude API ${res.status}` }, 502);
    const answer = (data.content ?? []).filter((b: { type: string }) => b.type === "text").map((b: { text: string }) => b.text).join("\n").trim();
    return json({ answer });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "bad request" }, 400);
  }
});

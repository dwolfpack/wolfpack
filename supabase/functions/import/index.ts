// Supabase Edge Function "import" (Wolfpack): reads broker screenshots and returns holdings.
// Uses Claude's vision with a fixed output schema. Signed-in users only.
//
// Uses the same secrets as "ask":
//   supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
//   supabase functions deploy import
//
// POST { images: [{ media_type: "image/jpeg", data: "<base64>" }] }
//   -> { holdings: [{ symbol, name, shares, avg_cost, currency, confidence, note }], broker, warnings }

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const MAX_IMAGES = 4;
const MAX_B64 = 6_000_000; // ~4.5 MB per image after base64
const TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

const PROMPT = `These are screenshots of a brokerage or investing app showing someone's holdings.
Extract every position (stocks, ETFs, mutual funds, crypto) and report them with the report_holdings tool.

Rules:
- symbol: the Yahoo Finance ticker. US: AAPL, VOO. Tel Aviv Stock Exchange: add ".TA" (TEVA.TA, NICE.TA). London ".L", Toronto ".TO", Frankfurt ".DE". Crypto: BTC-USD. If only a company or fund name is shown (including Hebrew names), give the most likely ticker and set confidence to "low" with a short note.
- shares: the number of shares/units held. If only market value and price are shown, divide and set confidence "medium".
- avg_cost: average cost per share in the currency the instrument trades in. If only total cost is shown, divide by shares. If only gain % and current price are shown, derive it and set confidence "medium". If it can't be found or derived, use null. Never guess.
- Tel Aviv (.TA) securities: Yahoo quotes them in agorot. Report avg_cost in agorot (ILS x 100) and currency "ILA".
- currency: the instrument's trading currency code (USD, EUR, GBP, ILA, ...).
- Skip cash balances, totals, pending orders, options and anything that isn't a held position. Never invent positions that aren't visible.
- If the same symbol appears more than once (e.g. two accounts), report it once with combined shares and a share-weighted avg_cost.
- warnings: anything the user should double-check (cut-off rows, unreadable numbers, ambiguous tickers).`;

const TOOL = {
  name: "report_holdings",
  description: "Report every holding visible in the screenshots.",
  input_schema: {
    type: "object",
    properties: {
      broker: { type: "string", description: "Broker or app name if recognizable, else empty" },
      holdings: {
        type: "array",
        items: {
          type: "object",
          properties: {
            symbol: { type: "string" },
            name: { type: "string" },
            shares: { type: "number" },
            avg_cost: { type: ["number", "null"] },
            currency: { type: "string" },
            confidence: { type: "string", enum: ["high", "medium", "low"] },
            note: { type: "string" },
          },
          required: ["symbol", "shares", "avg_cost", "confidence"],
        },
      },
      warnings: { type: "array", items: { type: "string" } },
    },
    required: ["holdings"],
  },
};

async function userFromRequest(req: Request) {
  const res = await fetch(`${Deno.env.get("SUPABASE_URL")}/auth/v1/user`, {
    headers: {
      Authorization: req.headers.get("Authorization") ?? "",
      apikey: Deno.env.get("SUPABASE_ANON_KEY") ?? Deno.env.get("SUPABASE_PUBLISHABLE_KEY") ?? "",
    },
  });
  if (!res.ok) return null;
  const u = await res.json();
  return u?.id ? u : null;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  if (!(await userFromRequest(req))) return json({ error: "Sign in to import screenshots" }, 401);
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return json({ error: "ANTHROPIC_API_KEY is not set on the server" }, 500);

  try {
    const { images } = await req.json();
    const list = (Array.isArray(images) ? images : []).slice(0, MAX_IMAGES)
      .filter((i: { media_type: string; data: string }) => TYPES.has(i?.media_type) && typeof i?.data === "string" && i.data.length < MAX_B64);
    if (!list.length) return json({ error: "No usable image" }, 400);

    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({
        model: Deno.env.get("ANTHROPIC_MODEL") ?? "claude-sonnet-5-5",
        max_tokens: 4000,
        tools: [TOOL],
        tool_choice: { type: "tool", name: "report_holdings" },
        messages: [{
          role: "user",
          content: [
            ...list.map((i: { media_type: string; data: string }) => ({ type: "image", source: { type: "base64", media_type: i.media_type, data: i.data } })),
            { type: "text", text: PROMPT },
          ],
        }],
      }),
    });
    const data = await res.json();
    if (!res.ok) return json({ error: data?.error?.message ?? `Claude API ${res.status}` }, 502);
    const out = (data.content ?? []).find((b: { type: string }) => b.type === "tool_use")?.input ?? {};
    return json({ holdings: out.holdings ?? [], broker: out.broker ?? "", warnings: out.warnings ?? [] });
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : "bad request" }, 400);
  }
});

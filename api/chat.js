// Agentic RAG pipeline: route -> retrieve (BM25) -> grade -> (rewrite + retry) -> answer + follow-ups.
// The API key comes from the browser on each request and is never stored or logged.
const index = require("./_index.json");

const PROVIDERS = {
  openai: { url: "https://api.openai.com/v1/chat/completions" },
  huggingface: { url: "https://router.huggingface.co/v1/chat/completions" },
};
const STOP = new Set("a an the of to and or for in on at by is are be with as from that this it its your you our we can may must not no per all any each up than then after before into".split(" "));
const tokenize = (t) => t.toLowerCase().replace(/[^a-z0-9.]+/g, " ").split(" ").map(w => w.replace(/^\.+|\.+$/g, "")).filter(w => w.length > 1 && !STOP.has(w));

function bm25(query, domains, k = 6) {
  const q = tokenize(query), k1 = 1.5, b = 0.75;
  return index.chunks
    .filter(c => domains.includes(c.domain))
    .map(c => {
      let s = 0;
      for (const t of q) {
        const f = c.tf[t]; if (!f) continue;
        const idf = Math.log(1 + (index.N - index.df[t] + 0.5) / (index.df[t] + 0.5));
        s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * c.len / index.avgdl));
      }
      return { c, s };
    })
    .filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, k);
}

const estTokens = (s) => Math.ceil((s || "").length / 4);

async function llm(ctx, step, messages, max_tokens = 700) {
  const res = await fetch(PROVIDERS[ctx.provider].url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ctx.key}` },
    body: JSON.stringify({ model: ctx.model, messages, temperature: 0.1, max_tokens }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data?.error?.message || data?.error || JSON.stringify(data).slice(0, 300);
    const e = new Error(`${ctx.provider} API error (${res.status}): ${msg}`); e.status = res.status; throw e;
  }
  const content = data.choices?.[0]?.message?.content || "";
  const u = data.usage || {};
  const estimated = !u.prompt_tokens;
  ctx.usage.push({
    step, estimated,
    input: u.prompt_tokens ?? estTokens(messages.map(m => m.content).join("\n")),
    output: u.completion_tokens ?? estTokens(content),
  });
  return content;
}

function parseJSON(s, fallback) {
  const m = (s || "").match(/\{[\s\S]*\}/);
  try { return m ? JSON.parse(m[0]) : fallback; } catch { return fallback; }
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const { provider = "openai", model, question, history = [] } = req.body || {};
  const key = req.headers["x-api-key"];
  if (!PROVIDERS[provider]) return res.status(400).json({ error: "Unknown provider" });
  if (!key) return res.status(401).json({ error: "Add your API key in Settings first." });
  if (!question?.trim()) return res.status(400).json({ error: "Empty question" });

  const ctx = { provider, key, model: model || (provider === "openai" ? "gpt-4o-mini" : "meta-llama/Llama-3.1-8B-Instruct"), usage: [] };
  const trace = [];
  const recent = history.slice(-6).map(m => `${m.role}: ${m.content.slice(0, 400)}`).join("\n");

  try {
    // 1. Router: classify domain and make a standalone search query.
    const route = parseJSON(await llm(ctx, "router", [
      { role: "system", content: 'You route employee questions for an HR and IT policy assistant. Reply with JSON only: {"domain":"HR"|"IT"|"BOTH"|"OUT_OF_SCOPE","queries":["standalone keyword-rich search query", "..."]}. Use 1 query, or 2 if the question has separate HR and IT parts. Resolve pronouns using the conversation. Greetings and unrelated topics are OUT_OF_SCOPE.' },
      { role: "user", content: `Conversation so far:\n${recent || "(none)"}\n\nQuestion: ${question}` },
    ], 200), { domain: "BOTH", queries: [question] });
    const domain = ["HR", "IT", "BOTH", "OUT_OF_SCOPE"].includes(route.domain) ? route.domain : "BOTH";
    let queries = (Array.isArray(route.queries) && route.queries.length ? route.queries : [question]).slice(0, 3);
    trace.push({ step: "Router", detail: `Domain: ${domain} · Queries: ${queries.join(" | ")}` });

    if (domain === "OUT_OF_SCOPE") {
      const answer = await llm(ctx, "answer", [
        { role: "system", content: "You are a friendly HR & IT policy assistant. The user's message is not a policy question. Reply briefly and say you can help with HR policies (leave, benefits, travel, remote work, conduct) and IT policies (devices, security, VPN, access, support)." },
        { role: "user", content: question },
      ], 200);
      return res.json({ answer, sources: [], trace, followups: ["How many earned leave days do I get?", "How do I reset my password?", "What is the work from home allowance?"], usage: ctx.usage, model: ctx.model });
    }

    const domains = domain === "BOTH" ? ["HR", "IT"] : [domain];
    const retrieve = (qs) => {
      const seen = new Map();
      for (const q of qs) for (const r of bm25(q, domains)) if (!seen.has(r.c.id) || seen.get(r.c.id).s < r.s) seen.set(r.c.id, r);
      return [...seen.values()].sort((a, b) => b.s - a.s).slice(0, 6).map(r => r.c);
    };

    // 2-4. Retrieve, grade, and retry once with a rewritten query if nothing is relevant.
    let relevant = [];
    for (let attempt = 1; attempt <= 2; attempt++) {
      const cands = retrieve(queries);
      trace.push({ step: `Retrieve (attempt ${attempt})`, detail: `${cands.length} chunks: ${cands.map(c => `${c.doc} › ${c.section}`).join("; ") || "none"}` });
      if (cands.length) {
        const g = parseJSON(await llm(ctx, "grader", [
          { role: "system", content: 'You grade retrieved policy passages. Reply with JSON only: {"relevant":[passage numbers that help answer the question]}.' },
          { role: "user", content: `Question: ${question}\n\n${cands.map((c, i) => `[${i + 1}] ${c.doc} › ${c.section}\n${c.text}`).join("\n\n")}` },
        ], 100), { relevant: cands.map((_, i) => i + 1) });
        relevant = (g.relevant || []).map(n => cands[Number(n) - 1]).filter(Boolean);
        trace.push({ step: "Grade", detail: `${relevant.length} of ${cands.length} passages judged relevant` });
      }
      if (relevant.length || attempt === 2) break;
      const rw = parseJSON(await llm(ctx, "rewriter", [
        { role: "system", content: 'Rewrite the question into a better keyword search query for an HR/IT policy handbook using likely policy terms. JSON only: {"query":"..."}' },
        { role: "user", content: question },
      ], 100), { query: question });
      queries = [rw.query || question];
      trace.push({ step: "Rewrite query", detail: queries[0] });
    }

    // 5. Answer with citations + predictive follow-up questions.
    const sources = relevant.map((c, i) => ({ n: i + 1, doc: c.doc, section: c.section, domain: c.domain, file: c.file, text: c.text }));
    const raw = await llm(ctx, "answer", [
      { role: "system", content: `You are an HR & IT policy assistant. Answer ONLY from the numbered policy passages. Cite passages inline like [1]. Be concise and use bullet points for lists. If the passages do not answer the question, say you could not find it in the policies and suggest contacting HR (hr-help) or the IT Service Desk (#it-help). Never invent numbers.
After the answer, write a line "FOLLOWUPS:" then exactly 3 short follow-up questions the employee is likely to ask next, one per line, starting with "- ".` },
      ...history.slice(-4).map(m => ({ role: m.role, content: m.content.slice(0, 800) })),
      { role: "user", content: `Policy passages:\n${sources.map(s => `[${s.n}] (${s.domain}) ${s.doc} › ${s.section}\n${s.text}`).join("\n\n") || "(no relevant passages found)"}\n\nQuestion: ${question}` },
    ], 700);
    const [answer, fu = ""] = raw.split(/\n?\**FOLLOWUPS:?\**/i);
    const followups = fu.split("\n").map(l => l.replace(/^[-*\d.\s]+/, "").trim()).filter(Boolean).slice(0, 3);
    trace.push({ step: "Answer", detail: `Generated with ${sources.length} cited passages` });

    res.json({ answer: answer.trim(), sources, trace, followups, usage: ctx.usage, model: ctx.model });
  } catch (e) {
    res.status(e.status && e.status < 500 ? e.status : 502).json({ error: e.message, usage: ctx.usage, model: ctx.model, trace });
  }
};

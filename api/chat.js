// Agentic RAG pipeline for oil & gas HSE documents, streamed to the browser as NDJSON events:
//   {type:"step", id, status:"active"|"done"|"skipped", detail}
//   {type:"retrieval", attempt, items:[{id, doc, section, domain, score, kept}]}
//   {type:"token", t}   streamed answer text
//   {type:"done", ...}  final answer, sources, follow-ups, usage, confidence
//   {type:"error", error}
// The API key comes from the browser on each request and is never stored or logged.
const index = require("./_index.json");

const PROVIDERS = {
  openai: "https://api.openai.com/v1/chat/completions",
  huggingface: "https://router.huggingface.co/v1/chat/completions",
};
const DOMAINS = {
  HSE: "HSE management system: stop work authority, JSA/risk assessment, PPE, incident reporting, emergency response/muster, environment/spills/flaring, training",
  PERMITS: "Permit-to-work, isolation/LOTO, SIMOPS, confined space entry, gas testing limits, hot work, fire watch",
  REGULATORY: "OSHA Process Safety Management (29 CFR 1910.119), API RP 75 / BSEE SEMS offshore, audits, MOC, PHA",
  SDS: "Safety data sheets: hydrogen sulphide (H2S), natural gas/methane, crude oil, methanol – exposure limits, flammability, first aid, fire fighting",
};
const STOP = new Set("a an the of to and or for in on at by is are be with as from that this it its your you our we can may must not no per all any each up than then after before into what how when who do does i".split(" "));
const tokenize = (t) => t.toLowerCase().replace(/[^a-z0-9.%]+/g, " ").split(" ").map(w => w.replace(/^\.+|\.+$/g, "")).filter(w => w.length > 1 && !STOP.has(w));

function buildStats(chunks) {
  const df = {}; let total = 0;
  const docs = chunks.map(c => {
    const toks = tokenize(`${c.doc} ${c.section} ${c.text}`), tf = {};
    for (const t of toks) tf[t] = (tf[t] || 0) + 1;
    for (const t of Object.keys(tf)) df[t] = (df[t] || 0) + 1;
    total += toks.length;
    return { c, tf, len: toks.length };
  });
  return { docs, df, N: chunks.length, avgdl: total / Math.max(1, chunks.length) };
}
const baseStats = buildStats(index.chunks);

function bm25(stats, query, domains, k = 6) {
  const q = tokenize(query), k1 = 1.5, b = 0.75;
  return stats.docs
    .filter(d => domains.includes(d.c.domain) || d.c.domain === "UPLOADED")
    .map(d => {
      let s = 0;
      for (const t of q) {
        const f = d.tf[t]; if (!f) continue;
        const idf = Math.log(1 + (stats.N - stats.df[t] + 0.5) / (stats.df[t] + 0.5));
        s += idf * (f * (k1 + 1)) / (f + k1 * (1 - b + b * d.len / stats.avgdl));
      }
      return { c: d.c, s };
    })
    .filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, k);
}

const estTokens = (s) => Math.ceil((s || "").length / 4);
const parseJSON = (s, fallback) => { const m = (s || "").match(/\{[\s\S]*\}/); try { return m ? JSON.parse(m[0]) : fallback; } catch { return fallback; } };

async function call(ctx, body) {
  const res = await fetch(PROVIDERS[ctx.provider], {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${ctx.key}` },
    body: JSON.stringify({ model: ctx.model, temperature: 0.1, ...body }),
  });
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    const msg = data?.error?.message || data?.error || `HTTP ${res.status}`;
    const e = new Error(`${ctx.provider} API error (${res.status}): ${typeof msg === "string" ? msg : JSON.stringify(msg)}`); e.status = res.status; throw e;
  }
  return res;
}
function record(ctx, step, messages, content, u) {
  ctx.usage.push({
    step, estimated: !u?.prompt_tokens,
    input: u?.prompt_tokens ?? estTokens(messages.map(m => m.content).join("\n")),
    output: u?.completion_tokens ?? estTokens(content),
  });
}
async function llm(ctx, step, messages, max_tokens) {
  const data = await (await call(ctx, { messages, max_tokens })).json();
  const content = data.choices?.[0]?.message?.content || "";
  record(ctx, step, messages, content, data.usage);
  return content;
}
// Streams the answer token by token; onToken receives each text delta.
async function llmStream(ctx, step, messages, max_tokens, onToken) {
  const extra = ctx.provider === "openai" ? { stream_options: { include_usage: true } } : {};
  const res = await call(ctx, { messages, max_tokens, stream: true, ...extra });
  const reader = res.body.getReader(), dec = new TextDecoder();
  let buf = "", content = "", usage = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split("\n"); buf = lines.pop();
    for (const line of lines) {
      const d = line.replace(/^data:\s*/, "").trim();
      if (!d || d === "[DONE]" || !line.startsWith("data:")) continue;
      const j = parseJSON(d, null); if (!j) continue;
      if (j.usage) usage = j.usage;
      const t = j.choices?.[0]?.delta?.content;
      if (t) { content += t; onToken(t); }
    }
  }
  record(ctx, step, messages, content, usage);
  return content;
}

module.exports = async (req, res) => {
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const { provider = "openai", model, question, history = [], uploads = [] } = req.body || {};
  const key = req.headers["x-api-key"];
  if (!PROVIDERS[provider]) return res.status(400).json({ error: "Unknown provider" });
  if (!key) return res.status(401).json({ error: "Add your API key in Settings first." });
  if (!question?.trim()) return res.status(400).json({ error: "Empty question" });

  res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8", "Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no" });
  const emit = (o) => res.write(JSON.stringify(o) + "\n");
  const ctx = { provider, key, model: model || (provider === "openai" ? "gpt-4o-mini" : "meta-llama/Llama-3.1-8B-Instruct"), usage: [] };

  // Documents uploaded in the browser are searched alongside the built-in index for this request only.
  const extra = (Array.isArray(uploads) ? uploads : []).slice(0, 400).map((u, i) => ({
    id: `upload:${i}`, docId: `upload:${u.doc}`, domain: "UPLOADED", doc: String(u.doc || "Uploaded").slice(0, 120),
    section: String(u.section || `Part ${i + 1}`).slice(0, 160), text: String(u.text || "").slice(0, 4000),
  }));
  const stats = extra.length ? buildStats([...index.chunks, ...extra]) : baseStats;
  const recent = history.slice(-6).map(m => `${m.role}: ${m.content.slice(0, 400)}`).join("\n");

  try {
    // 1. Router
    emit({ type: "step", id: "router", status: "active" });
    const route = parseJSON(await llm(ctx, "router", [
      { role: "system", content: `You route questions for an oil & gas HSE assistant. Domains:\n${Object.entries(DOMAINS).map(([k, v]) => `- ${k}: ${v}`).join("\n")}\nReply with JSON only: {"domains":["HSE"|"PERMITS"|"REGULATORY"|"SDS", ...] or ["OUT_OF_SCOPE"], "queries":["standalone keyword-rich search query", ...], "safety_critical": true|false}. Pick every domain that could hold the answer. Use 1-3 queries. Resolve pronouns using the conversation. safety_critical is true when the answer affects someone's immediate physical safety (gas limits, entry, rescue, exposure, fire). Greetings and unrelated topics are OUT_OF_SCOPE.` },
      { role: "user", content: `Conversation so far:\n${recent || "(none)"}\n\nQuestion: ${question}` },
    ], 250), { domains: Object.keys(DOMAINS), queries: [question] });
    let domains = (route.domains || []).filter(d => DOMAINS[d]);
    const outOfScope = (route.domains || []).includes("OUT_OF_SCOPE") && !extra.length;
    if (!domains.length) domains = Object.keys(DOMAINS);
    let queries = (Array.isArray(route.queries) && route.queries.length ? route.queries : [question]).slice(0, 3);
    const safety = !!route.safety_critical;
    emit({ type: "step", id: "router", status: "done", detail: outOfScope ? "Out of scope" : `${domains.join(" + ")}${safety ? " · ⚠ safety-critical" : ""} · ${queries.join(" | ")}` });

    if (outOfScope) {
      for (const id of ["retrieve", "grade", "rewrite"]) emit({ type: "step", id, status: "skipped" });
      emit({ type: "step", id: "answer", status: "active" });
      const answer = await llmStream(ctx, "answer", [
        { role: "system", content: "You are a friendly oil & gas HSE assistant. The message is not an HSE question. Reply in 2 sentences and say you can help with HSE procedures, permit-to-work, confined space and hot work, OSHA PSM / API RP 75, and safety data sheets for H2S, methane, crude oil and methanol." },
        { role: "user", content: question },
      ], 150, t => emit({ type: "token", t }));
      emit({ type: "step", id: "answer", status: "done" });
      return emit({ type: "done", answer, sources: [], followups: ["What are the gas test limits for confined space entry?", "What are the exposure limits for H2S?", "How long must a fire watch stay after hot work?"], usage: ctx.usage, model: ctx.model, confidence: null });
    }

    // 2-4. Retrieve, grade, and retry once with a rewritten query if nothing is relevant.
    let relevant = [], rewritten = false;
    for (let attempt = 1; attempt <= 2; attempt++) {
      emit({ type: "step", id: "retrieve", status: "active" });
      const seen = new Map();
      for (const q of queries) for (const r of bm25(stats, q, domains)) if (!seen.has(r.c.id) || seen.get(r.c.id).s < r.s) seen.set(r.c.id, r);
      const cands = [...seen.values()].sort((a, b) => b.s - a.s).slice(0, 6);
      emit({ type: "step", id: "retrieve", status: "done", detail: `${cands.length} sections found${attempt > 1 ? " (retry)" : ""}` });

      emit({ type: "step", id: "grade", status: "active" });
      let kept = new Set();
      if (cands.length) {
        const g = parseJSON(await llm(ctx, "grader", [
          { role: "system", content: 'You grade retrieved oil & gas HSE passages. Reply with JSON only: {"relevant":[numbers of passages that help answer the question]}.' },
          { role: "user", content: `Question: ${question}\n\n${cands.map((r, i) => `[${i + 1}] ${r.c.doc} › ${r.c.section}\n${r.c.text}`).join("\n\n")}` },
        ], 100), { relevant: cands.map((_, i) => i + 1) });
        kept = new Set((g.relevant || []).map(n => Number(n) - 1));
      }
      const max = cands[0]?.s || 1;
      emit({ type: "retrieval", attempt, items: cands.map((r, i) => ({ id: r.c.id, docId: r.c.docId, doc: r.c.doc, section: r.c.section, domain: r.c.domain, score: +(r.s / max).toFixed(3), raw: +r.s.toFixed(2), kept: kept.has(i) })) });
      relevant = cands.filter((_, i) => kept.has(i)).map(r => r.c);
      emit({ type: "step", id: "grade", status: "done", detail: `${relevant.length} of ${cands.length} kept` });

      if (relevant.length || attempt === 2) { if (!rewritten) emit({ type: "step", id: "rewrite", status: "skipped", detail: "Not needed" }); break; }
      emit({ type: "step", id: "rewrite", status: "active" });
      const rw = parseJSON(await llm(ctx, "rewriter", [
        { role: "system", content: 'Rewrite the question into a better keyword search query for an oil & gas HSE handbook, using likely technical terms (e.g. LEL, PTW, LOTO, SCBA, TWA, IDLH). JSON only: {"query":"..."}' },
        { role: "user", content: question },
      ], 100), { query: question });
      queries = [rw.query || question]; rewritten = true;
      emit({ type: "step", id: "rewrite", status: "done", detail: queries[0] });
    }

    // 5. Answer (streamed) with citations and predicted follow-ups.
    emit({ type: "step", id: "answer", status: "active" });
    const sources = relevant.map((c, i) => ({ n: i + 1, id: c.id, docId: c.docId, doc: c.doc, section: c.section, domain: c.domain, text: c.text }));
    const raw = await llmStream(ctx, "answer", [
      { role: "system", content: `You are an oil & gas HSE assistant. Answer ONLY from the numbered passages and cite them inline like [1]. Be concise; use bullet points for steps and limits. Quote numbers (ppm, %LEL, distances, times) exactly as written. Never invent or estimate a safety limit. If the passages do not answer the question, say so and advise contacting the site HSE Advisor or the Area Authority.${safety ? " This question is safety-critical: end the answer with a line starting \"⚠ \" reminding the reader to follow the site-specific procedure and confirm with their supervisor or Area Authority before acting." : ""}
After the answer, write a line "FOLLOWUPS:" then exactly 3 short follow-up questions a field worker is likely to ask next, one per line, starting with "- ".` },
      ...history.slice(-4).map(m => ({ role: m.role, content: m.content.slice(0, 800) })),
      { role: "user", content: `Passages:\n${sources.map(s => `[${s.n}] (${s.domain}) ${s.doc} › ${s.section}\n${s.text}`).join("\n\n") || "(no relevant passages found)"}\n\nQuestion: ${question}` },
    ], 800, t => emit({ type: "token", t }));
    const [answer, fu = ""] = raw.split(/\n?\**FOLLOWUPS:?\**/i);
    const followups = fu.split("\n").map(l => l.replace(/^[-*\d.\s]+/, "").trim()).filter(Boolean).slice(0, 3);
    const confidence = relevant.length >= 2 && !rewritten ? "High" : relevant.length >= 1 ? "Medium" : "Low";
    emit({ type: "step", id: "answer", status: "done", detail: `${sources.length} cited sections` });
    emit({ type: "done", answer: answer.trim(), sources, followups, usage: ctx.usage, model: ctx.model, confidence, safety });
  } catch (e) {
    emit({ type: "error", error: e.message, usage: ctx.usage, model: ctx.model });
  }
  res.end();
};

// SafeOps front end: streamed agent pipeline, citations panel, uploads, history, predictive questions, cost calculator.
// Everything is kept in localStorage in this browser.
const $ = (id) => document.getElementById(id);
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { alert("Browser storage is full – delete some conversations or uploads."); } },
};

const MODELS = {
  openai: ["gpt-4o-mini", "gpt-4.1-mini", "gpt-4o", "gpt-4.1"],
  huggingface: ["meta-llama/Llama-3.1-8B-Instruct", "Qwen/Qwen2.5-72B-Instruct", "meta-llama/Llama-3.3-70B-Instruct"],
};
// USD per 1M tokens. Defaults are list prices at build time; edit them in the cost dialog.
const DEFAULT_PRICES = {
  "gpt-4o-mini": [0.15, 0.6], "gpt-4.1-mini": [0.4, 1.6], "gpt-4o": [2.5, 10], "gpt-4.1": [2, 8],
  "meta-llama/Llama-3.1-8B-Instruct": [0.1, 0.1], "Qwen/Qwen2.5-72B-Instruct": [0.9, 0.9], "meta-llama/Llama-3.3-70B-Instruct": [0.9, 0.9],
};
const STEPS = [["router", "Route", "🧭"], ["retrieve", "Retrieve", "🔎"], ["grade", "Grade", "⚖️"], ["rewrite", "Rewrite", "✏️"], ["answer", "Answer", "💬"]];
const QUESTION_BANK = [
  "What gas readings are required before confined space entry?", "What is the order of atmospheric testing in a confined space?", "Can the attendant enter the confined space to rescue someone?",
  "How often must gas testing be repeated during confined space entry?", "What rescue equipment is needed at a confined space entry point?",
  "How far must combustibles be removed before hot work?", "How long must the fire watch stay after hot work?", "When must hot work be stopped?",
  "What is the difference between Category A and Category B hot work?", "At what LEL does a welding habitat shut down?",
  "When is a permit to work required?", "How long is a permit to work valid?", "What happens to permits when the general alarm sounds?",
  "What isolation is required for breaking containment above 10 bar?", "Who approves hot work during SIMOPS?", "What is positive isolation?",
  "What are the exposure limits for H2S?", "At what concentration does H2S cause loss of smell?", "What is the IDLH for H2S?", "When do H2S monitors alarm?",
  "How do I rescue someone overcome by H2S?", "What are the LEL and UEL of methane?", "At what %LEL do gas detectors alarm?",
  "What is the flash point of methanol?", "Why is a methanol fire hard to see?", "What first aid is needed if methanol is swallowed?",
  "How should crude oil tanks be gauged safely?", "What is the benzene exposure limit in crude oil?", "How do I fight a crude oil tank fire?",
  "What are the 14 elements of OSHA PSM?", "How often must a PHA be revalidated?", "When is a management of change required?",
  "How often are PSM compliance audits required?", "What is API RP 75?", "How often is a SEMS audit required?", "What is Ultimate Work Authority?",
  "What is Stop Work Authority?", "What PPE is required in operational areas?", "When is a JSA required?", "What should I do when the gas alarm sounds?",
  "How quickly must a hydrocarbon spill be reported?", "How often are muster drills held offshore?", "What training is needed to travel offshore?",
];

let state = {
  convs: store.get("so_convs", []),
  activeId: null,
  usage: store.get("so_usage", []),
  prices: { ...DEFAULT_PRICES, ...store.get("so_prices", {}) },
  settings: store.get("so_settings", { provider: "openai", model: "gpt-4o-mini", keys: {}, budget: 0 }),
  uploads: store.get("so_uploads", []), // [{doc, sections:[{section,text}]}]
  docs: null,
  busy: false,
};
fetch("docs.json").then(r => r.json()).then(d => { state.docs = d.docs; });
const saveConvs = () => store.set("so_convs", state.convs);
const active = () => state.convs.find(c => c.id === state.activeId);
const flatUploads = () => state.uploads.flatMap(u => u.sections.map(s => ({ doc: u.doc, section: s.section, text: s.text })));

// ---------- rendering helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function md(text, msgIdx) {
  const lines = esc(text).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_, ns) => ns.split(/\s*,\s*/).map(n => `<span class="cite" data-m="${msgIdx}" data-n="${n}">[${n}]</span>`).join("")).split("\n");
  let html = "", inList = false;
  for (const l of lines) {
    const m = l.match(/^\s*(?:[-*•]|\d+\.)\s+(.*)/);
    if (m) { if (!inList) { html += "<ul>"; inList = true; } html += `<li>${m[1]}</li>`; continue; }
    if (inList) { html += "</ul>"; inList = false; }
    if (l.trim().startsWith("⚠")) html += `<p class="warn">${l}</p>`;
    else if (l.trim()) html += `<p>${l.replace(/^#+\s*/, "")}</p>`;
  }
  return html + (inList ? "</ul>" : "");
}
const usd = (n) => n < 0.01 ? `$${n.toFixed(6)}` : `$${n.toFixed(4)}`;
const costOf = (u) => { const [pi, po] = state.prices[u.model] || [0, 0]; return { inC: u.input * pi / 1e6, outC: u.output * po / 1e6 }; };
const msgCost = (m) => (m.usage || []).reduce((s, u) => { const c = costOf({ ...u, model: m.model }); return s + c.inC + c.outC; }, 0);

function pipelineHTML(steps = {}) {
  return `<div class="pipeline">${STEPS.map(([id, label, icon]) => {
    const s = steps[id] || {};
    return `<div class="node ${s.status || ""}" title="${esc(s.detail || "")}"><div class="dot">${s.status === "done" ? "✓" : icon}</div>${label}<div class="det">${esc(s.detail || "")}</div></div>`;
  }).join("")}</div>`;
}
function retrievalHTML(m) {
  if (!m.retrieval?.length) return "";
  return `<details ${m.live ? "open" : ""}><summary>Retrieval & grading (${m.retrieval.map(r => r.items.length).join(" → ")} sections)</summary>${m.retrieval.map(r =>
    `<div class="hint">Attempt ${r.attempt}</div>` + r.items.map(it =>
      `<div class="rbar ${it.kept ? "kept" : "drop"}" data-doc="${esc(it.docId)}" data-sec="${esc(it.id)}" title="BM25 ${it.raw}"><span class="name">${esc(it.doc)} › ${esc(it.section)}</span><span class="track"><span class="fill" style="width:${Math.max(4, it.score * 100)}%"></span></span><span class="tag">${it.kept ? "✓ kept" : "✗ dropped"}</span></div>`).join("")).join("")}</details>`;
}
function assistantHTML(m, i) {
  if (m.error) return `<div class="msg error"><div class="bubble">⚠️ ${esc(m.content)}</div></div>`;
  const shown = (m.content || "").split(/\n?\**FOLLOWUPS:?/i)[0];
  const tok = (m.usage || []).reduce((a, u) => ({ i: a.i + u.input, o: a.o + u.output }), { i: 0, o: 0 });
  return `<div class="msg assistant" data-i="${i}">${m.steps ? pipelineHTML(m.steps) : ""}
    <div class="bubble ${m.live ? "cursor" : ""}">${md(shown, i)}</div>
    ${retrievalHTML(m)}
    ${!m.live ? `<div class="meta">
      ${m.confidence ? `<span class="conf ${m.confidence}">${m.confidence} confidence</span>` : ""}
      ${m.safety ? `<span class="safety">⚠ Safety-critical</span>` : ""}
      <span>${esc(m.model || "")} · ${tok.i} in / ${tok.o} out tokens · ${usd(msgCost(m))}</span>
      <button class="sharebtn" data-share="${i}" title="Email this answer">✉ Share</button>
      <span class="fb"><button data-fb="up" data-i="${i}" class="${m.feedback === "up" ? "on" : ""}" title="Helpful">👍</button><button data-fb="down" data-i="${i}" class="${m.feedback === "down" ? "on" : ""}" title="Not helpful">👎</button></span>
    </div>` : ""}</div>`;
}

function renderSidebar() {
  const q = $("convSearch").value.trim().toLowerCase();
  $("convList").innerHTML = state.convs.slice().sort((a, b) => b.updated - a.updated)
    .filter(c => !q || c.title.toLowerCase().includes(q) || c.messages.some(m => (m.content || "").toLowerCase().includes(q)))
    .map(c => `<li data-id="${c.id}" class="${c.id === state.activeId ? "active" : ""}"><span>${esc(c.title)}</span><b class="del" data-del="${c.id}" title="Delete">✕</b></li>`).join("");
}
function renderMessages() {
  const conv = active(), msgs = conv?.messages || [];
  $("empty").style.display = msgs.length ? "none" : "block";
  $("convTitle").textContent = conv?.title || "New chat";
  $("exportChat").style.visibility = $("shareChat").style.visibility = msgs.length ? "visible" : "hidden";
  $("modelBadge").textContent = `${state.settings.provider === "openai" ? "OpenAI" : "Hugging Face"} · ${state.settings.model}`;
  $("messages").innerHTML = msgs.map((m, i) => m.role === "user" ? `<div class="msg user"><div class="bubble">${esc(m.content)}</div></div>` : assistantHTML(m, i)).join("");
  $("messages").scrollTop = $("messages").scrollHeight;
  const last = msgs[msgs.length - 1];
  renderChips($("followups"), state.busy ? [] : last?.followups || []);
  renderBudget();
}
function renderChips(el, qs) { el.innerHTML = qs.map(q => `<button data-q="${esc(q)}">${esc(q)}</button>`).join(""); }
let raf = 0;
function renderLive(m, i) { // re-render only the streaming message, at most once per frame
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    const el = $("messages").querySelector(`.msg[data-i="${i}"]`);
    const stick = $("messages").scrollHeight - $("messages").scrollTop - $("messages").clientHeight < 80;
    if (el) el.outerHTML = assistantHTML(m, i); else $("messages").insertAdjacentHTML("beforeend", assistantHTML(m, i));
    if (stick) $("messages").scrollTop = $("messages").scrollHeight;
  });
}

// ---------- predictive questions ----------
let acSel = -1;
function updateAutocomplete() {
  const v = $("input").value.trim().toLowerCase(), ac = $("autocomplete");
  if (v.length < 2) { ac.style.display = "none"; return; }
  const words = v.split(/\s+/);
  const asked = state.convs.flatMap(c => c.messages.filter(m => m.role === "user").map(m => m.content));
  const pool = [...new Set([...QUESTION_BANK, ...asked])];
  const hits = pool.map(q => { const ql = q.toLowerCase(); return { q, score: words.filter(w => ql.includes(w)).length + (ql.startsWith(v) ? 3 : 0) }; })
    .filter(x => x.score >= Math.max(1, words.length - 1) && x.q.toLowerCase() !== v).sort((a, b) => b.score - a.score).slice(0, 5);
  acSel = -1;
  ac.innerHTML = hits.map((h, i) => `<li data-i="${i}">${esc(h.q)}</li>`).join("");
  ac.style.display = hits.length ? "block" : "none";
}

// ---------- chat (streamed NDJSON) ----------
async function ask(question) {
  question = question.trim();
  if (!question || state.busy) return;
  const { provider, model, keys } = state.settings;
  if (!keys[provider]) { openSettings(); return; }
  let conv = active();
  if (!conv) { conv = { id: crypto.randomUUID(), title: question.slice(0, 50), messages: [], updated: Date.now() }; state.convs.push(conv); state.activeId = conv.id; }
  const history = conv.messages.filter(m => !m.error).map(m => ({ role: m.role, content: (m.content || "").split(/\n?\**FOLLOWUPS:?/i)[0] }));
  conv.messages.push({ role: "user", content: question }); conv.updated = Date.now();
  const m = { role: "assistant", content: "", steps: {}, retrieval: [], live: true };
  conv.messages.push(m); const idx = conv.messages.length - 1;
  state.busy = true; $("send").textContent = "…";
  $("input").value = ""; $("input").style.height = "auto"; $("autocomplete").style.display = "none";
  saveConvs(); renderSidebar(); renderMessages();

  const handle = (ev) => {
    if (ev.type === "step") m.steps[ev.id] = { status: ev.status, detail: ev.detail || m.steps[ev.id]?.detail };
    else if (ev.type === "retrieval") m.retrieval.push(ev);
    else if (ev.type === "token") m.content += ev.t;
    else if (ev.type === "done") Object.assign(m, { content: ev.answer, sources: ev.sources, followups: ev.followups, usage: ev.usage, model: ev.model, confidence: ev.confidence, safety: ev.safety });
    else if (ev.type === "error") { logUsage(ev.usage, ev.model || model); Object.assign(m, { error: true, content: ev.error }); }
    renderLive(m, idx);
  };
  try {
    const r = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": keys[provider] }, body: JSON.stringify({ provider, model, question, history, uploads: flatUploads() }) });
    if (!r.ok || !r.body) { const d = await r.json().catch(() => ({})); throw new Error(d.error || `Server error ${r.status}`); }
    const reader = r.body.getReader(), dec = new TextDecoder(); let buf = "";
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n"); buf = lines.pop();
      for (const l of lines) if (l.trim()) handle(JSON.parse(l));
    }
    if (buf.trim()) handle(JSON.parse(buf));
    if (!m.error && m.usage) logUsage(m.usage, m.model);
    if (!m.error && !m.usage) Object.assign(m, { error: true, content: m.content || "The response was interrupted. Please try again." });
  } catch (e) { Object.assign(m, { error: true, content: e.message }); }
  delete m.live;
  state.busy = false; $("send").textContent = "Send";
  conv.updated = Date.now(); saveConvs(); renderSidebar(); renderMessages();
}
function logUsage(usage, model) {
  if (!usage?.length) return;
  const ts = Date.now();
  for (const u of usage) state.usage.push({ ts, model, step: u.step, input: u.input, output: u.output, estimated: !!u.estimated });
  store.set("so_usage", state.usage);
}

// ---------- documents panel: explorer, citation viewer, uploads ----------
function openPanel(title, html) { $("panelTitle").textContent = title; $("panelBody").innerHTML = html; $("panel").hidden = false; }
function findDoc(docId) {
  if (docId?.startsWith("upload:")) {
    const name = docId.slice(7); let n = 0;
    for (const u of state.uploads) {
      const secs = u.sections.map(s => ({ id: `upload:${n++}`, section: s.section, text: s.text }));
      if (u.doc === name) return { docId, domain: "UPLOADED", title: u.doc, meta: "Uploaded in this browser", sections: secs };
    }
    return null;
  }
  return state.docs?.find(d => d.docId === docId);
}
function showDoc(docId, secId) {
  const d = findDoc(docId);
  if (!d) return openPanel("Document", "<p>Document not found (it may have been removed).</p>");
  openPanel(d.title, `<span class="back" data-list="1">← All documents</span><h3>${esc(d.title)}</h3><div class="docmeta">${esc(d.domain)} · ${esc(d.meta)}</div>` +
    d.sections.map(s => `<div class="sec ${s.id === secId ? "hl" : ""}" id="sec-${CSS.escape(s.id)}"><h4>${esc(s.section)}</h4>${esc(s.text)}</div>`).join(""));
  if (secId) setTimeout(() => $("panelBody").querySelector(".sec.hl")?.scrollIntoView({ behavior: "smooth", block: "center" }), 50);
}
function showDocList() {
  const byDom = {};
  for (const d of state.docs || []) (byDom[d.domain] ||= []).push(d);
  const up = state.uploads;
  openPanel("Documents & upload", `
    <div class="drop" id="dropZone">⬆️ Drop PDF / Markdown / TXT here or click to upload<br><small>Indexed in your browser and searched alongside the built-in documents</small><input type="file" id="fileIn" multiple accept=".pdf,.md,.txt" hidden></div>
    <div class="doclist">
      ${up.length ? `<div class="dom">UPLOADED</div>${up.map(u => `<a data-doc="upload:${esc(u.doc)}">📄 ${esc(u.doc)} <small>(${u.sections.length} parts)</small> <b data-rmup="${esc(u.doc)}" title="Remove" style="float:right">✕</b></a>`).join("")}` : ""}
      ${Object.entries(byDom).map(([dom, ds]) => `<div class="dom">${dom}</div>${ds.map(d => `<a data-doc="${esc(d.docId)}">📘 ${esc(d.title)} <small>(${d.sections.length})</small></a>`).join("")}`).join("")}
    </div>`);
  const dz = $("dropZone");
  dz.onclick = () => $("fileIn").click();
  $("fileIn").onchange = (e) => ingestFiles([...e.target.files]);
  dz.ondragover = (e) => { e.preventDefault(); dz.classList.add("over"); };
  dz.ondragleave = () => dz.classList.remove("over");
  dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove("over"); ingestFiles([...e.dataTransfer.files]); };
}
function splitText(text, name) {
  if (/^## /m.test(text)) return text.split(/^## /m).slice(1).map(s => { const [h, ...b] = s.split("\n"); return { section: h.trim(), text: b.join("\n").trim() }; }).filter(s => s.text);
  const parts = [], paras = text.split(/\n\s*\n/); let cur = "";
  for (const p of paras) { if ((cur + p).length > 1500 && cur) { parts.push(cur); cur = ""; } cur += p + "\n\n"; }
  if (cur.trim()) parts.push(cur);
  return parts.flatMap(p => p.match(/[\s\S]{1,3000}/g)).map((t, i) => ({ section: `${name} – part ${i + 1}`, text: t.trim() }));
}
async function readPdf(file) {
  const pdfjs = await import("https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs");
  pdfjs.GlobalWorkerOptions.workerSrc = "https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs";
  const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise, out = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const tc = await (await pdf.getPage(p)).getTextContent();
    const text = tc.items.map(it => it.str + (it.hasEOL ? "\n" : " ")).join("").trim();
    if (text) for (const [i, t] of (text.match(/[\s\S]{1,2500}/g) || []).entries()) out.push({ section: `Page ${p}${i ? ` (cont. ${i})` : ""}`, text: t });
  }
  return out;
}
async function ingestFiles(files) {
  const dz = $("dropZone");
  for (const f of files) {
    dz.innerHTML = `⏳ Indexing ${esc(f.name)}…`;
    try {
      const sections = f.name.toLowerCase().endsWith(".pdf") ? await readPdf(f) : splitText(await f.text(), f.name);
      if (!sections.length) throw new Error("no text found (scanned PDFs are not supported)");
      state.uploads = state.uploads.filter(u => u.doc !== f.name).concat({ doc: f.name, sections });
      if (flatUploads().length > 400) { state.uploads.pop(); throw new Error("upload limit reached (400 parts) – remove a file first"); }
      store.set("so_uploads", state.uploads);
    } catch (e) { alert(`Could not index ${f.name}: ${e.message}`); }
  }
  showDocList();
}

// ---------- cost calculator ----------
function renderCost() {
  const rows = state.usage.map(u => ({ ...u, ...costOf(u) }));
  const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
  const tin = sum(rows, r => r.input), tout = sum(rows, r => r.output), cin = sum(rows, r => r.inC), cout = sum(rows, r => r.outC);
  const queries = new Set(rows.map(r => r.ts)).size;
  const fb = state.convs.flatMap(c => c.messages.filter(m => m.feedback)), up = fb.filter(m => m.feedback === "up").length;
  $("kpis").innerHTML = [
    ["Input tokens", tin.toLocaleString(), usd(cin)], ["Output tokens", tout.toLocaleString(), usd(cout)],
    ["Total cost", usd(cin + cout), `${(tin + tout).toLocaleString()} tokens`], ["Questions", queries, queries ? `${usd((cin + cout) / queries)} avg` : ""],
    ["Helpful", fb.length ? `${Math.round(up / fb.length * 100)}%` : "–", `${fb.length} rated answers`],
  ].map(([a, b, c]) => `<div class="kpi"><small>${a}</small><b>${b}</b><small>${c}</small></div>`).join("");

  const view = $("costView").value, buckets = new Map(), pad = (n) => String(n).padStart(2, "0");
  const keyOf = (ts) => { const d = new Date(ts); const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; return view === "day" ? day : `${day} ${pad(d.getHours())}:00`; };
  if (view === "hour") { const now = new Date(); now.setMinutes(0, 0, 0); for (let i = 47; i >= 0; i--) buckets.set(keyOf(now - i * 3600e3), []); }
  for (const r of rows) {
    if (view === "hour" && r.ts < Date.now() - 48 * 3600e3) continue;
    const k = keyOf(r.ts); if (!buckets.has(k)) buckets.set(k, []); buckets.get(k).push(r);
  }
  const series = [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, rs]) => ({
    k, n: new Set(rs.map(r => r.ts)).size, tin: sum(rs, r => r.input), tout: sum(rs, r => r.output), cin: sum(rs, r => r.inC), cout: sum(rs, r => r.outC),
  }));
  drawChart(series, view);
  const shown = view === "hour" ? series.filter(s => s.n) : series;
  $("costTable").innerHTML = `<tr><th>${view === "day" ? "Day" : "Hour"}</th><th>Questions</th><th>Input tokens</th><th>Output tokens</th><th>Input cost</th><th>Output cost</th><th>Total</th></tr>` +
    (shown.length ? shown.slice().reverse().map(s => `<tr><td>${s.k}</td><td>${s.n}</td><td>${s.tin.toLocaleString()}</td><td>${s.tout.toLocaleString()}</td><td>${usd(s.cin)}</td><td>${usd(s.cout)}</td><td><b>${usd(s.cin + s.cout)}</b></td></tr>`).join("")
      : `<tr><td colspan="7">No usage yet – ask a question.</td></tr>`);
  const groups = new Map();
  for (const r of rows) { const k = `${r.model}|${r.step}`; const g = groups.get(k) || { model: r.model, step: r.step, calls: 0, tin: 0, tout: 0, c: 0, est: false }; g.calls++; g.tin += r.input; g.tout += r.output; g.c += r.inC + r.outC; g.est ||= r.estimated; groups.set(k, g); }
  $("stepTable").innerHTML = `<tr><th>Model</th><th>Step</th><th>Calls</th><th>Input tokens</th><th>Output tokens</th><th>Cost</th></tr>` +
    [...groups.values()].map(g => `<tr><td>${esc(g.model)}</td><td>${g.step}${g.est ? " *" : ""}</td><td>${g.calls}</td><td>${g.tin.toLocaleString()}</td><td>${g.tout.toLocaleString()}</td><td>${usd(g.c)}</td></tr>`).join("") +
    (rows.some(r => r.estimated) ? `<tr><td colspan="6" class="hint">* provider returned no token counts; estimated at 4 characters per token</td></tr>` : "");
  $("priceTable").innerHTML = `<tr><th>Model</th><th>Input $/1M</th><th>Output $/1M</th></tr>` + Object.entries(state.prices).map(([m, [i, o]]) =>
    `<tr><td>${esc(m)}</td><td><input type="number" step="0.01" data-m="${esc(m)}" data-k="0" value="${i}"></td><td><input type="number" step="0.01" data-m="${esc(m)}" data-k="1" value="${o}"></td></tr>`).join("");
}
function drawChart(series, view) {
  const W = 900, H = 200, P = 40, max = Math.max(1e-9, ...series.map(s => s.cin + s.cout));
  const bw = (W - P) / Math.max(1, series.length), y = (v) => H - 20 - (v / max) * (H - 40);
  let svg = `<svg viewBox="0 0 ${W} ${H}"><line x1="${P}" y1="${H - 20}" x2="${W}" y2="${H - 20}" stroke="#d0d7de"/><text x="0" y="14" font-size="11" fill="#57606a">${usd(max)}</text>`;
  const every = Math.ceil(series.length / 12);
  series.forEach((s, i) => {
    const x = P + i * bw + bw * 0.15, w = bw * 0.7;
    svg += `<rect x="${x}" y="${y(s.cin)}" width="${w}" height="${H - 20 - y(s.cin)}" fill="#e8590c"><title>${s.k}\nInput: ${usd(s.cin)}</title></rect>`;
    svg += `<rect x="${x}" y="${y(s.cin + s.cout)}" width="${w}" height="${y(s.cin) - y(s.cin + s.cout)}" fill="#1c7ed6"><title>${s.k}\nOutput: ${usd(s.cout)}</title></rect>`;
    if (i % every === 0) svg += `<text x="${x + w / 2}" y="${H - 5}" font-size="10" text-anchor="middle" fill="#57606a">${view === "day" ? s.k.slice(5) : s.k.slice(11)}</text>`;
  });
  $("chart").innerHTML = svg + `</svg><div class="legend"><i style="background:#e8590c"></i>Input cost<i style="background:#1c7ed6"></i>Output cost</div>`;
}
function renderBudget() {
  const b = +state.settings.budget || 0, bar = $("budgetBar");
  if (!b) { bar.hidden = true; return; }
  const start = new Date(); start.setHours(0, 0, 0, 0);
  const spent = state.usage.filter(u => u.ts >= start).reduce((s, u) => { const c = costOf(u); return s + c.inC + c.outC; }, 0);
  const pct = spent / b * 100;
  bar.hidden = pct < 80;
  bar.className = pct >= 100 ? "over" : "";
  bar.textContent = `${pct >= 100 ? "⛔ Daily budget exceeded" : "⚠ Approaching daily budget"}: ${usd(spent)} of $${b.toFixed(2)} used today (${pct.toFixed(0)}%).`;
}

// ---------- settings ----------
function fillModels() {
  const p = $("provider").value;
  $("model").innerHTML = MODELS[p].map(m => `<option>${m}</option>`).join("");
  if (MODELS[p].includes(state.settings.model)) $("model").value = state.settings.model;
  $("keyLabel").textContent = p === "openai" ? "OpenAI API key" : "Hugging Face token (needs Inference Providers permission)";
  $("apiKey").value = state.settings.keys[p] || "";
}
function openSettings() { $("provider").value = state.settings.provider; $("budget").value = state.settings.budget || 0; fillModels(); $("settings").showModal(); }

// ---------- events ----------
$("send").onclick = () => ask($("input").value);
$("input").addEventListener("input", (e) => { e.target.style.height = "auto"; e.target.style.height = e.target.scrollHeight + "px"; updateAutocomplete(); });
$("input").addEventListener("keydown", (e) => {
  const items = [...$("autocomplete").querySelectorAll("li")], open = $("autocomplete").style.display === "block";
  if (open && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    e.preventDefault(); acSel = (acSel + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle("sel", i === acSel)); return;
  }
  if (e.key === "Tab" && open) { e.preventDefault(); $("input").value = items[Math.max(0, acSel)].textContent; updateAutocomplete(); return; }
  if (e.key === "Escape") $("autocomplete").style.display = "none";
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); ask(open && acSel >= 0 ? items[acSel].textContent : $("input").value); }
});
$("autocomplete").onclick = (e) => { if (e.target.dataset.i) ask(e.target.textContent); };
document.addEventListener("click", (e) => {
  const t = e.target, d = t.dataset;
  if (d.q) return ask(d.q);
  if (t.classList.contains("cite")) {
    const src = active()?.messages[+d.m]?.sources?.find(s => s.n === +d.n);
    return src ? showDoc(src.docId, src.id) : null;
  }
  const bar = t.closest(".rbar"); if (bar) return showDoc(bar.dataset.doc, bar.dataset.sec);
  if (d.rmup) { e.stopPropagation(); state.uploads = state.uploads.filter(u => u.doc !== d.rmup); store.set("so_uploads", state.uploads); return showDocList(); }
  const link = t.closest("#panelBody a[data-doc]"); if (link) return showDoc(link.dataset.doc);
  if (d.list) return showDocList();
  if (d.share) return openShare(+d.share);
  if (d.fb) { const m = active()?.messages[+d.i]; if (m) { m.feedback = m.feedback === d.fb ? undefined : d.fb; saveConvs(); renderMessages(); } }
});
$("newChat").onclick = () => { state.activeId = null; renderSidebar(); renderMessages(); $("input").focus(); };
$("convSearch").oninput = renderSidebar;
$("convList").onclick = (e) => {
  if (state.busy) return;
  if (e.target.dataset.del) { state.convs = state.convs.filter(c => c.id !== e.target.dataset.del); if (state.activeId === e.target.dataset.del) state.activeId = null; saveConvs(); }
  else { const li = e.target.closest("li"); if (li) state.activeId = li.dataset.id; }
  renderSidebar(); renderMessages();
};
$("exportChat").onclick = () => {
  const c = active(); if (!c) return;
  const mdText = `# ${c.title}\n\n` + c.messages.map(m => m.role === "user" ? `**You:** ${m.content}` :
    `**SafeOps:** ${(m.content || "").split(/\n?\**FOLLOWUPS:?/i)[0]}${m.sources?.length ? `\n\nSources:\n${m.sources.map(s => `- [${s.n}] ${s.doc} › ${s.section}`).join("\n")}` : ""}`).join("\n\n---\n\n");
  const a = document.createElement("a"); a.href = URL.createObjectURL(new Blob([mdText], { type: "text/markdown" }));
  a.download = `${c.title.replace(/[^\w]+/g, "-").slice(0, 40)}.md`; a.click();
};
$("openDocs").onclick = showDocList;
$("closePanel").onclick = () => { $("panel").hidden = true; };
$("openSettings").onclick = openSettings;
$("provider").onchange = fillModels;
$("saveSettings").onclick = () => {
  const p = $("provider").value;
  Object.assign(state.settings, { provider: p, model: $("model").value, budget: parseFloat($("budget").value) || 0 });
  state.settings.keys[p] = $("apiKey").value.trim();
  store.set("so_settings", state.settings); $("settings").close(); renderMessages();
};
$("clearKey").onclick = () => { delete state.settings.keys[$("provider").value]; $("apiKey").value = ""; store.set("so_settings", state.settings); };
$("openCost").onclick = () => { renderCost(); $("cost").showModal(); };
$("closeCost").onclick = () => $("cost").close();
$("costView").onchange = renderCost;
$("editPrices").onclick = () => { $("priceEditor").hidden = !$("priceEditor").hidden; };
$("savePrices").onclick = () => {
  document.querySelectorAll("#priceTable input").forEach(inp => { state.prices[inp.dataset.m][+inp.dataset.k] = parseFloat(inp.value) || 0; });
  store.set("so_prices", state.prices); renderCost(); renderMessages();
};
$("resetUsage").onclick = () => { if (confirm("Delete all recorded token usage?")) { state.usage = []; store.set("so_usage", []); renderCost(); renderBudget(); } };

// ---------- Gmail connector: Google OAuth in the browser -> SafeOps Gmail MCP server (/api/mcp) ----------
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.compose openid email";
const gmail = { clientId: null, token: null, exp: 0, email: null, tokenClient: null, pending: null };
Object.assign(gmail, JSON.parse(sessionStorage.getItem("so_gmail") || "{}"));
fetch("/api/config").then(r => r.json()).then(c => { gmail.clientId = c.googleClientId; renderGmail(); }).catch(() => {});
const gmailConnected = () => gmail.token && Date.now() < gmail.exp - 60e3;

function renderGmail() {
  const el = $("gmailStatus"); if (!el) return;
  if (!gmail.clientId) {
    el.className = "gmail";
    el.innerHTML = `<span class="dotc"></span><span>Gmail connector not configured on this deployment. Use <b>Open in Gmail</b>, or ask the admin to set <code>GOOGLE_CLIENT_ID</code>.</span>`;
  } else if (gmailConnected()) {
    el.className = "gmail on";
    el.innerHTML = `<span class="dotc"></span><span>Gmail connected${gmail.email ? ` as <b>${esc(gmail.email)}</b>` : ""} · via SafeOps Gmail MCP</span><button id="gmailDisconnect">Disconnect</button>`;
  } else {
    el.className = "gmail";
    el.innerHTML = `<span class="dotc"></span><span>Gmail not connected</span><button id="gmailConnect" class="primary">Connect Gmail</button>`;
  }
  $("shareSend").disabled = $("shareDraft").disabled = !gmail.clientId;
}
const loadGis = () => window.google?.accounts?.oauth2 ? Promise.resolve() : new Promise((ok, bad) => {
  const s = document.createElement("script"); s.src = "https://accounts.google.com/gsi/client"; s.onload = ok; s.onerror = () => bad(new Error("Could not load Google sign-in")); document.head.appendChild(s);
});
async function connectGmail() {
  await loadGis();
  return new Promise((resolve, reject) => {
    gmail.tokenClient ||= google.accounts.oauth2.initTokenClient({
      client_id: gmail.clientId, scope: GMAIL_SCOPE,
      callback: async (resp) => {
        const p = gmail.pending; gmail.pending = null;
        if (resp.error) return p?.reject(new Error(`Google sign-in failed: ${resp.error_description || resp.error}`));
        gmail.token = resp.access_token; gmail.exp = Date.now() + resp.expires_in * 1000;
        try { gmail.email = (await (await fetch("https://www.googleapis.com/oauth2/v3/userinfo", { headers: { Authorization: `Bearer ${gmail.token}` } })).json()).email || null; } catch {}
        sessionStorage.setItem("so_gmail", JSON.stringify({ token: gmail.token, exp: gmail.exp, email: gmail.email }));
        renderGmail(); p?.resolve();
      },
      error_callback: (err) => { const p = gmail.pending; gmail.pending = null; p?.reject(new Error(err.type === "popup_closed" ? "Google sign-in window was closed." : `Google sign-in error: ${err.type}`)); },
    });
    gmail.pending = { resolve, reject };
    gmail.tokenClient.requestAccessToken({ prompt: gmail.email ? "" : "consent", login_hint: gmail.email || undefined });
  });
}
function disconnectGmail() {
  if (gmail.token && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(gmail.token, () => {});
  Object.assign(gmail, { token: null, exp: 0, email: null }); sessionStorage.removeItem("so_gmail"); renderGmail();
}
let rpcId = 0;
async function mcpCall(method, params) {
  const r = await fetch("/api/mcp", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${gmail.token}` },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }) });
  const d = await r.json();
  if (d.error) throw new Error(d.error.message);
  return d.result;
}

let shareIdx = null;
function shareText(conv, onlyIdx) {
  const msgs = conv.messages, out = [];
  const pairs = [];
  msgs.forEach((m, i) => { if (m.role === "assistant" && !m.error && (onlyIdx == null || i === onlyIdx)) pairs.push([msgs[i - 1], m]); });
  for (const [q, a] of pairs) {
    const ans = (a.content || "").split(/\n?\**FOLLOWUPS:?/i)[0].replace(/\*\*(.+?)\*\*/g, "$1").trim();
    out.push(`QUESTION:\n${q?.content || ""}\n\nANSWER:\n${ans}` +
      (a.sources?.length ? `\n\nSOURCES:\n${a.sources.map(s => `  [${s.n}] ${s.doc} > ${s.section}`).join("\n")}` : "") +
      `\n\n${[a.confidence && `Confidence: ${a.confidence}`, a.safety && "Safety-critical: yes"].filter(Boolean).join(" | ")}`.trimEnd());
  }
  return `Hi,\n\nSharing ${pairs.length > 1 ? "a conversation" : "an answer"} from SafeOps, our oil & gas HSE assistant, for your review.\n\n` +
    out.join("\n\n" + "-".repeat(48) + "\n\n") +
    `\n\n${"-".repeat(48)}\nGenerated by SafeOps (AI) from HSE documents on ${new Date().toLocaleString()}. Please verify against site-specific procedures before acting.\n`;
}
function openShare(onlyIdx = null) {
  const conv = active(); if (!conv) return;
  shareIdx = onlyIdx;
  $("shareTo").value = localStorage.getItem("so_share_to") || "";
  $("shareCc").value = "";
  const q = onlyIdx != null ? conv.messages[onlyIdx - 1]?.content : conv.title;
  $("shareSubject").value = `SafeOps HSE: ${(q || conv.title).slice(0, 90)}`;
  $("shareBody").value = shareText(conv, onlyIdx);
  $("shareLog").textContent = ""; $("shareLog").className = "hint";
  renderGmail(); $("share").showModal();
}
function shareFields() {
  const to = $("shareTo").value.trim(), cc = $("shareCc").value.trim();
  if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+(\s*,\s*[^\s@,]+@[^\s@,]+\.[^\s@,]+)*$/.test(to)) throw new Error("Enter a valid manager email address.");
  localStorage.setItem("so_share_to", to);
  return { to, cc, subject: $("shareSubject").value.trim() || "SafeOps HSE conversation", body: $("shareBody").value };
}
const shareLog = (t, cls = "") => { $("shareLog").textContent = t; $("shareLog").className = `hint ${cls}`; };
async function shareViaMcp(tool) {
  let f; try { f = shareFields(); } catch (e) { return shareLog(e.message, "err"); }
  const btns = [$("shareSend"), $("shareDraft")]; btns.forEach(b => b.disabled = true);
  try {
    if (!gmailConnected()) { shareLog("Connecting to Gmail – complete the Google sign-in popup…"); await connectGmail(); }
    shareLog(`MCP → tools/call ${tool}…`);
    const res = await mcpCall("tools/call", { name: tool, arguments: f });
    const text = res.content?.map(c => c.text).join(" ") || "";
    if (res.isError) {
      if (/expired|not authori/i.test(text)) disconnectGmail();
      throw new Error(text);
    }
    shareLog(`✓ ${text}`, "ok");
    if (tool === "send_email") setTimeout(() => $("share").close(), 1800);
  } catch (e) { shareLog(`✗ ${e.message}`, "err"); }
  btns.forEach(b => b.disabled = !gmail.clientId);
}
$("shareChat").onclick = () => openShare(null);
$("closeShare").onclick = () => $("share").close();
$("shareSend").onclick = () => shareViaMcp("send_email");
$("shareDraft").onclick = () => shareViaMcp("create_draft");
$("shareCompose").onclick = async () => {
  let f; try { f = shareFields(); } catch (e) { return shareLog(e.message, "err"); }
  let body = f.body; const base = "https://mail.google.com/mail/?view=cm&fs=1";
  const url = (b) => `${base}&to=${encodeURIComponent(f.to)}${f.cc ? `&cc=${encodeURIComponent(f.cc)}` : ""}&su=${encodeURIComponent(f.subject)}&body=${encodeURIComponent(b)}`;
  if (url(body).length > 7500) { // Gmail compose links are limited in length
    try { await navigator.clipboard.writeText(f.body); } catch {}
    while (url(body + "\n\n[Truncated – the full text is on your clipboard; paste it here.]").length > 7500) body = body.slice(0, -200);
    body += "\n\n[Truncated – the full text is on your clipboard; paste it here.]";
  }
  window.open(url(body), "_blank", "noopener");
  shareLog("Opened Gmail in a new tab – review and press Send there.", "ok");
};
document.addEventListener("click", (e) => {
  if (e.target.id === "gmailConnect") connectGmail().catch(err => shareLog(err.message, "err"));
  if (e.target.id === "gmailDisconnect") disconnectGmail();
});

// voice input (Chrome / Edge / Safari)
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
if (!SR) $("mic").style.display = "none";
else {
  const rec = new SR(); rec.lang = "en-US"; rec.interimResults = true; let on = false;
  rec.onresult = (e) => { $("input").value = [...e.results].map(r => r[0].transcript).join(""); updateAutocomplete(); };
  rec.onend = () => { on = false; $("mic").classList.remove("rec"); };
  $("mic").onclick = () => { if (on) rec.stop(); else { rec.start(); on = true; $("mic").classList.add("rec"); } };
}

renderChips($("starter"), ["What gas readings are required before confined space entry?", "What are the exposure limits for H2S?", "How long must the fire watch stay after hot work?", "What is API RP 75 and how often is a SEMS audit required?"]);
renderSidebar(); renderMessages();
if (!state.settings.keys[state.settings.provider]) openSettings();

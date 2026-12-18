// PolicyPal front end: chat, past conversations, predictive questions, token cost calculator.
// Everything is kept in localStorage in this browser.
const $ = (id) => document.getElementById(id);
const store = {
  get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem(k, JSON.stringify(v)),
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
const QUESTION_BANK = [
  "How many earned leave days do I get per year?", "How many leave days can I carry forward?", "Do I need a medical certificate for sick leave?",
  "How long is maternity leave?", "How many weeks of paternity leave do I get?", "What is the bereavement leave policy?",
  "How many days do I need to work from the office?", "What is the work from home setup allowance?", "Can I expense a monitor for working from home?",
  "Can I work from another country for a few weeks?", "I'm relocating to another office – what happens to my laptop and leave balance?",
  "What is the daily allowance for international travel?", "What is the hotel limit for business travel?", "Can I fly business class?",
  "How long do I have to submit expense receipts?", "Can I add my parents to health insurance?", "What is the annual learning budget?",
  "What is the notice period after probation?", "How much is the referral bonus?", "How do I report harassment?", "What gifts from vendors can I accept?",
  "How do I reset my password?", "How long must my password be?", "Is MFA mandatory?", "Can I use ChatGPT with company data?",
  "What do I do if my laptop is lost or stolen?", "How do I report a phishing email?", "When will my laptop be refreshed?",
  "Can I use my personal laptop for work?", "Do I need VPN to access Slack?", "My VPN is not connecting – what should I do?",
  "How do I request admin or production access?", "What is the response time for a P1 IT ticket?", "How do I request new software?",
  "What happens to my devices when I leave the company?", "Can I install software on my laptop?",
];

let state = {
  convs: store.get("pp_convs", []),
  activeId: null,
  usage: store.get("pp_usage", []),
  prices: { ...DEFAULT_PRICES, ...store.get("pp_prices", {}) },
  settings: store.get("pp_settings", { provider: "openai", model: "gpt-4o-mini", keys: {} }),
  busy: false,
};
const saveConvs = () => store.set("pp_convs", state.convs);
const active = () => state.convs.find(c => c.id === state.activeId);

// ---------- rendering ----------
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function md(text) {
  const lines = esc(text).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/`([^`]+)`/g, "<code>$1</code>").split("\n");
  let html = "", inList = false;
  for (const l of lines) {
    const m = l.match(/^\s*(?:[-*•]|\d+\.)\s+(.*)/);
    if (m) { if (!inList) { html += "<ul>"; inList = true; } html += `<li>${m[1]}</li>`; continue; }
    if (inList) { html += "</ul>"; inList = false; }
    if (l.trim()) html += `<p>${l.replace(/^#+\s*/, "")}</p>`;
  }
  return html + (inList ? "</ul>" : "");
}
const usd = (n) => n < 0.01 ? `$${n.toFixed(6)}` : `$${n.toFixed(4)}`;
const costOf = (u) => { const [pi, po] = state.prices[u.model] || [0, 0]; return { inC: u.input * pi / 1e6, outC: u.output * po / 1e6 }; };

function renderSidebar() {
  $("convList").innerHTML = state.convs.slice().sort((a, b) => b.updated - a.updated).map(c =>
    `<li data-id="${c.id}" class="${c.id === state.activeId ? "active" : ""}"><span>${esc(c.title)}</span><b class="del" data-del="${c.id}" title="Delete">✕</b></li>`).join("");
}
function renderMessages() {
  const conv = active(), msgs = conv?.messages || [];
  $("empty").style.display = msgs.length ? "none" : "block";
  $("convTitle").textContent = conv?.title || "New chat";
  $("modelBadge").textContent = `${state.settings.provider === "openai" ? "OpenAI" : "Hugging Face"} · ${state.settings.model}`;
  $("messages").innerHTML = msgs.map(m => {
    if (m.role === "user") return `<div class="msg user"><div class="bubble">${esc(m.content)}</div></div>`;
    if (m.error) return `<div class="msg error"><div class="bubble">⚠️ ${esc(m.content)}</div></div>`;
    const tok = (m.usage || []).reduce((a, u) => ({ i: a.i + u.input, o: a.o + u.output }), { i: 0, o: 0 });
    const cost = (m.usage || []).reduce((s, u) => { const c = costOf({ ...u, model: m.model }); return s + c.inC + c.outC; }, 0);
    return `<div class="msg assistant"><div class="bubble">${md(m.content)}</div>
      ${m.sources?.length ? `<details><summary>Sources (${m.sources.length})</summary>${m.sources.map(s => `<div class="src"><b>[${s.n}] ${esc(s.doc)} › ${esc(s.section)}</b> <small>${s.domain}</small>\n${esc(s.text)}</div>`).join("")}</details>` : ""}
      ${m.trace?.length ? `<details><summary>Agent steps</summary><ol>${m.trace.map(t => `<li><b>${esc(t.step)}</b>: ${esc(t.detail)}</li>`).join("")}</ol></details>` : ""}
      <div class="meta">${esc(m.model || "")} · ${tok.i} in / ${tok.o} out tokens · ${usd(cost)}</div></div>`;
  }).join("");
  $("messages").scrollTop = $("messages").scrollHeight;
  const last = msgs[msgs.length - 1];
  renderChips($("followups"), last?.followups || []);
}
function renderChips(el, qs) { el.innerHTML = qs.map(q => `<button data-q="${esc(q)}">${esc(q)}</button>`).join(""); }

// ---------- predictive questions (autocomplete) ----------
let acSel = -1;
function updateAutocomplete() {
  const v = $("input").value.trim().toLowerCase(), ac = $("autocomplete");
  if (v.length < 2) { ac.style.display = "none"; return; }
  const words = v.split(/\s+/);
  const asked = state.convs.flatMap(c => c.messages.filter(m => m.role === "user").map(m => m.content));
  const pool = [...new Set([...QUESTION_BANK, ...asked])];
  const hits = pool.map(q => { const ql = q.toLowerCase(); const score = words.filter(w => ql.includes(w)).length + (ql.startsWith(v) ? 3 : 0); return { q, score }; })
    .filter(x => x.score >= Math.max(1, words.length - 1) && x.q.toLowerCase() !== v).sort((a, b) => b.score - a.score).slice(0, 5);
  acSel = -1;
  ac.innerHTML = hits.map((h, i) => `<li data-i="${i}">${esc(h.q)}</li>`).join("");
  ac.style.display = hits.length ? "block" : "none";
}

// ---------- chat ----------
async function ask(question) {
  question = question.trim();
  if (!question || state.busy) return;
  const { provider, model, keys } = state.settings;
  if (!keys[provider]) { openSettings(); return; }
  let conv = active();
  if (!conv) {
    conv = { id: crypto.randomUUID(), title: question.slice(0, 50), messages: [], updated: Date.now() };
    state.convs.push(conv); state.activeId = conv.id;
  }
  const history = conv.messages.filter(m => !m.error).map(m => ({ role: m.role, content: m.content }));
  conv.messages.push({ role: "user", content: question }); conv.updated = Date.now();
  saveConvs(); renderSidebar(); renderMessages();
  $("input").value = ""; $("autocomplete").style.display = "none";
  state.busy = true; $("send").textContent = "…";
  $("messages").insertAdjacentHTML("beforeend", `<div class="msg assistant" id="thinking"><div class="bubble meta">Routing → retrieving → grading → answering…</div></div>`);
  try {
    const r = await fetch("/api/chat", { method: "POST", headers: { "Content-Type": "application/json", "x-api-key": keys[provider] }, body: JSON.stringify({ provider, model, question, history }) });
    const data = await r.json().catch(() => ({ error: `Server error ${r.status}` }));
    logUsage(data.usage, data.model || model, conv.id);
    if (!r.ok || data.error) throw new Error(data.error || `Error ${r.status}`);
    conv.messages.push({ role: "assistant", content: data.answer, sources: data.sources, trace: data.trace, followups: data.followups, usage: data.usage, model: data.model });
  } catch (e) {
    conv.messages.push({ role: "assistant", error: true, content: e.message });
  }
  state.busy = false; $("send").textContent = "Send";
  conv.updated = Date.now(); saveConvs(); renderSidebar(); renderMessages();
}
function logUsage(usage, model, convId) {
  if (!usage?.length) return;
  const ts = Date.now();
  for (const u of usage) state.usage.push({ ts, model, step: u.step, input: u.input, output: u.output, estimated: !!u.estimated, convId });
  store.set("pp_usage", state.usage);
}

// ---------- cost calculator ----------
function renderCost() {
  const rows = state.usage.map(u => ({ ...u, ...costOf(u) }));
  const sum = (arr, f) => arr.reduce((s, x) => s + f(x), 0);
  const tin = sum(rows, r => r.input), tout = sum(rows, r => r.output), cin = sum(rows, r => r.inC), cout = sum(rows, r => r.outC);
  const queries = new Set(rows.map(r => r.ts)).size;
  $("kpis").innerHTML = [
    ["Input tokens", tin.toLocaleString(), usd(cin)], ["Output tokens", tout.toLocaleString(), usd(cout)],
    ["Total cost", usd(cin + cout), `${(tin + tout).toLocaleString()} tokens`], ["Questions", queries, queries ? `${usd((cin + cout) / queries)} avg` : ""],
  ].map(([a, b, c]) => `<div class="kpi"><small>${a}</small><b>${b}</b><small>${c}</small></div>`).join("");

  const view = $("costView").value, buckets = new Map(), pad = (n) => String(n).padStart(2, "0");
  const keyOf = (ts) => { const d = new Date(ts); const day = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; return view === "day" ? day : `${day} ${pad(d.getHours())}:00`; };
  if (view === "hour") { // show every hour of the last 48h, including empty ones
    const now = new Date(); now.setMinutes(0, 0, 0);
    for (let i = 47; i >= 0; i--) buckets.set(keyOf(now - i * 3600e3), []);
  }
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
  series.forEach((s, i) => {
    const x = P + i * bw + bw * 0.15, w = bw * 0.7;
    svg += `<rect x="${x}" y="${y(s.cin)}" width="${w}" height="${H - 20 - y(s.cin)}" fill="#10a37f"><title>${s.k}\nInput: ${usd(s.cin)}</title></rect>`;
    svg += `<rect x="${x}" y="${y(s.cin + s.cout)}" width="${w}" height="${y(s.cin) - y(s.cin + s.cout)}" fill="#f0a030"><title>${s.k}\nOutput: ${usd(s.cout)}</title></rect>`;
    const every = Math.ceil(series.length / 12);
    if (i % every === 0) svg += `<text x="${x + w / 2}" y="${H - 5}" font-size="10" text-anchor="middle" fill="#57606a">${view === "day" ? s.k.slice(5) : s.k.slice(11)}</text>`;
  });
  $("chart").innerHTML = svg + `</svg><div class="legend"><i style="background:#10a37f"></i>Input cost<i style="background:#f0a030"></i>Output cost</div>`;
}

// ---------- settings ----------
function fillModels() {
  const p = $("provider").value;
  $("model").innerHTML = MODELS[p].map(m => `<option>${m}</option>`).join("");
  if (MODELS[p].includes(state.settings.model)) $("model").value = state.settings.model;
  $("keyLabel").textContent = p === "openai" ? "OpenAI API key" : "Hugging Face token (needs Inference Providers permission)";
  $("apiKey").value = state.settings.keys[p] || "";
}
function openSettings() { $("provider").value = state.settings.provider; fillModels(); $("settings").showModal(); }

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
document.addEventListener("click", (e) => { if (e.target.dataset.q) ask(e.target.dataset.q); });
$("newChat").onclick = () => { state.activeId = null; renderSidebar(); renderMessages(); $("input").focus(); };
$("convList").onclick = (e) => {
  if (e.target.dataset.del) { state.convs = state.convs.filter(c => c.id !== e.target.dataset.del); if (state.activeId === e.target.dataset.del) state.activeId = null; saveConvs(); }
  else { const li = e.target.closest("li"); if (li) state.activeId = li.dataset.id; }
  renderSidebar(); renderMessages();
};
$("openSettings").onclick = openSettings;
$("provider").onchange = fillModels;
$("saveSettings").onclick = () => {
  const p = $("provider").value;
  state.settings.provider = p; state.settings.model = $("model").value; state.settings.keys[p] = $("apiKey").value.trim();
  store.set("pp_settings", state.settings); $("settings").close(); renderMessages();
};
$("clearKey").onclick = () => { delete state.settings.keys[$("provider").value]; $("apiKey").value = ""; store.set("pp_settings", state.settings); };
$("openCost").onclick = () => { renderCost(); $("cost").showModal(); };
$("closeCost").onclick = () => $("cost").close();
$("costView").onchange = renderCost;
$("editPrices").onclick = () => { $("priceEditor").hidden = !$("priceEditor").hidden; };
$("savePrices").onclick = () => {
  document.querySelectorAll("#priceTable input").forEach(inp => { state.prices[inp.dataset.m][+inp.dataset.k] = parseFloat(inp.value) || 0; });
  store.set("pp_prices", state.prices); renderCost(); renderMessages();
};
$("resetUsage").onclick = () => { if (confirm("Delete all recorded token usage?")) { state.usage = []; store.set("pp_usage", []); renderCost(); } };

renderChips($("starter"), ["How many earned leave days do I get per year?", "Can I expense a monitor for working from home?", "My VPN is not connecting – what should I do?", "I'm relocating to another office – what happens to my laptop and leave balance?"]);
renderSidebar(); renderMessages();
if (!state.settings.keys[state.settings.provider]) openSettings();

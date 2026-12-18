// Minimal Gmail MCP server (MCP Streamable HTTP transport, stateless JSON-RPC 2.0).
// Tools: send_email, create_draft. The caller passes the user's Google OAuth access token
// (scope gmail.send or gmail.compose) as "Authorization: Bearer <token>". Nothing is stored.
const PROTOCOL = "2025-06-18";
const TOOLS = [
  {
    name: "send_email",
    description: "Send a plain-text email from the connected Gmail account.",
    inputSchema: {
      type: "object",
      properties: {
        to: { type: "string", description: "Recipient address(es), comma separated" },
        cc: { type: "string", description: "Optional CC address(es)" },
        subject: { type: "string" },
        body: { type: "string", description: "Plain-text body" },
      },
      required: ["to", "subject", "body"],
    },
  },
  {
    name: "create_draft",
    description: "Save a plain-text email as a draft in the connected Gmail account.",
    inputSchema: {
      type: "object",
      properties: { to: { type: "string" }, cc: { type: "string" }, subject: { type: "string" }, body: { type: "string" } },
      required: ["to", "subject", "body"],
    },
  },
];

const EMAIL = /^[^\s@,<>]+@[^\s@,<>]+\.[^\s@,<>]+$/;
const addrList = (s) => String(s || "").split(",").map(x => x.trim()).filter(Boolean);
const b64 = (s) => Buffer.from(s, "utf8").toString("base64");
const b64url = (s) => b64(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function buildMime({ to, cc, subject, body }) {
  const headers = [`To: ${addrList(to).join(", ")}`];
  if (addrList(cc).length) headers.push(`Cc: ${addrList(cc).join(", ")}`);
  headers.push(`Subject: =?UTF-8?B?${b64(subject)}?=`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=UTF-8", "Content-Transfer-Encoding: base64");
  return b64url(`${headers.join("\r\n")}\r\n\r\n${b64(body).replace(/.{76}/g, "$&\r\n")}`);
}

async function callTool(name, args, token) {
  if (!token) throw Object.assign(new Error("Gmail is not connected: missing Google access token."), { code: -32001 });
  const { to, cc, subject, body } = args || {};
  const bad = [...addrList(to), ...addrList(cc)].filter(a => !EMAIL.test(a));
  if (!addrList(to).length || bad.length) throw Object.assign(new Error(`Invalid recipient: ${bad.join(", ") || "(none)"}`), { code: -32602 });
  if (!subject || !body) throw Object.assign(new Error("subject and body are required"), { code: -32602 });
  if (body.length > 200000) throw Object.assign(new Error("body too long"), { code: -32602 });

  const raw = buildMime({ to, cc, subject: String(subject).slice(0, 250), body: String(body) });
  const url = name === "send_email"
    ? "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"
    : "https://gmail.googleapis.com/gmail/v1/users/me/drafts";
  const payload = name === "send_email" ? { raw } : { message: { raw } };
  const r = await fetch(url, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify(payload) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = data?.error?.message || `Gmail API HTTP ${r.status}`;
    return { isError: true, content: [{ type: "text", text: r.status === 401 ? `Gmail session expired or not authorised: ${msg}` : msg }] };
  }
  const id = data.id || data.message?.id;
  return {
    content: [{ type: "text", text: name === "send_email" ? `Email sent to ${addrList(to).join(", ")} (message id ${id}).` : `Draft saved (draft id ${data.id}).` }],
    structuredContent: { id, threadId: data.threadId || data.message?.threadId },
  };
}

module.exports = async (req, res) => {
  res.setHeader("MCP-Protocol-Version", PROTOCOL);
  if (req.method === "GET") return res.status(405).json({ error: "This MCP server uses stateless POST JSON-RPC; no SSE stream." });
  if (req.method !== "POST") return res.status(405).end();
  const msg = req.body || {};
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "") || null;
  const reply = (result) => res.status(200).json({ jsonrpc: "2.0", id: msg.id ?? null, result });
  const fail = (code, message) => res.status(200).json({ jsonrpc: "2.0", id: msg.id ?? null, error: { code, message } });

  if (msg.jsonrpc !== "2.0" || !msg.method) return fail(-32600, "Invalid JSON-RPC request");
  if (msg.id === undefined) return res.status(202).end(); // notifications (e.g. notifications/initialized)

  switch (msg.method) {
    case "initialize":
      return reply({ protocolVersion: PROTOCOL, capabilities: { tools: {} }, serverInfo: { name: "safeops-gmail-mcp", version: "1.0.0" } });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools: TOOLS });
    case "tools/call": {
      const { name, arguments: args } = msg.params || {};
      if (!TOOLS.some(t => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
      try { return reply(await callTool(name, args, token)); }
      catch (e) { return e.code ? fail(e.code, e.message) : reply({ isError: true, content: [{ type: "text", text: e.message }] }); }
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
};

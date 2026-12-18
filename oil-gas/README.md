# SafeOps — Oil & Gas HSE Agentic RAG

An agentic RAG assistant over oil & gas HSE documents, with a plain JavaScript UI and a Vercel serverless backend. Live at https://test-example-oil-gas.vercel.app

> Built on sample documents for demonstration. Always follow your site-specific procedures.

## Document corpus (`docs/`)
| Domain | Documents |
|---|---|
| HSE | HSE Management System Manual (Stop Work Authority, JSA, PPE, incidents, emergency response, environment, training) |
| PERMITS | Permit-to-Work (roles, lifecycle, LOTO, SIMOPS) · Confined Space Entry · Hot Work |
| REGULATORY | OSHA PSM (29 CFR 1910.119) guidance · API RP 75 / BSEE SEMS guidance |
| SDS | Hydrogen sulphide · Natural gas (methane) · Crude oil · Methanol |

Add a folder or Markdown file under `docs/` (using `# Title` and `## Section` headings) and redeploy; `npm run ingest` rebuilds the index.

## Agentic pipeline (`api/chat.js`, streamed as NDJSON)
1. **Route**: picks the domains, writes search queries, and flags safety-critical questions.
2. **Retrieve**: BM25 search over the built-in sections plus any documents you uploaded.
3. **Grade**: the LLM keeps or drops each section (shown as score bars).
4. **Rewrite**: if nothing is relevant, rewrites the query with HSE terms and retries.
5. **Answer**: streamed token by token, with `[n]` citations, a ⚠ safety reminder when needed, and 3 predicted follow-up questions.

## UI features
- Live pipeline animation as each agent step runs
- Streaming answers
- Clickable citations that open the source document with the clause highlighted
- Retrieval score bars (kept / dropped), confidence badge and safety-critical badge
- Document explorer, plus **upload PDF / MD / TXT** (indexed in the browser and searched with each question)
- Predictive questions: autocomplete, starter chips and follow-up chips
- ChatGPT-style history with search; export a conversation to Markdown
- 👍 / 👎 feedback, plus a "Helpful %" figure in the cost dashboard
- Token cost calculator: input and output tokens, day-wise and hour-wise cost, by model and step, editable prices
- Daily budget alert and voice input
- Works with an **OpenAI API key** or a **Hugging Face token**; the key stays in your browser

## Run / deploy
```bash
vercel dev        # local
vercel --prod     # deploy
```

## ✉ Gmail connector (MCP)
`api/mcp.js` is a small **Gmail MCP server** (MCP Streamable HTTP, stateless JSON-RPC) with two tools:
- `send_email {to, cc?, subject, body}`
- `create_draft {to, cc?, subject, body}`

In the app, click **✉ Share** in the header (whole conversation) or under an answer (that answer only). The dialog pre-fills a plain-text email for your manager, and remembers their address. Then:
- **Send via Gmail** / **Save as Gmail draft**: signs you in with Google in a popup (scope `gmail.compose`), then calls the MCP tool with your access token. The token stays in your browser tab's session storage and the server never stores it.
- **Open in Gmail**: opens Gmail's compose window pre-filled, so you press Send yourself. This needs no setup.

### One-time setup for Send / Draft
1. In Google Cloud Console, enable the **Gmail API**.
2. Configure the **OAuth consent screen** (External, in Testing mode) and add the people who will use it as **test users**.
3. Create an **OAuth client ID** of type **Web application**, with authorized JavaScript origin `https://test-example-oil-gas.vercel.app` (and `http://localhost:3000` for local use).
4. Add it to Vercel: `vercel env add GOOGLE_CLIENT_ID production`, then redeploy.

Any MCP client can use the server too: `POST /api/mcp` with `Authorization: Bearer <google access token>`.

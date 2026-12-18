# test-rag — Agentic RAG examples

Two runnable agentic RAG applications, each with a JavaScript UI and Vercel serverless backend, plus a Google Colab notebook.

| | Live app | Code | Documents |
|---|---|---|---|
| 🛢️ **SafeOps: Oil & Gas HSE** | https://test-example-oil-gas.vercel.app | [`oil-gas/`](oil-gas/) | [`oil-gas/docs/`](oil-gas/docs/): HSE manual, permit-to-work, confined space, hot work, OSHA PSM, API RP 75/SEMS, SDS for H2S, methane, crude oil, methanol |
| 🏢 **PolicyPal: HR & IT policies** | https://test-rag-exampledb.vercel.app | repo root (`api/`, `public/`, `scripts/`) | [`docs/`](docs/): leave, remote work, conduct, travel, benefits, IT security, devices, VPN & support |

## 📓 Colab notebook (start here to learn)
[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/SetuAI/test-rag/blob/master/notebooks/SafeOps_Oil_Gas_Agentic_RAG.ipynb)

[`notebooks/SafeOps_Oil_Gas_Agentic_RAG.ipynb`](notebooks/SafeOps_Oil_Gas_Agentic_RAG.ipynb) rebuilds the oil & gas pipeline in Python, one cell per step: ingest → BM25 index → route → retrieve → grade → rewrite → answer with citations → token cost by day and hour → a Gradio chat UI. Run all cells and paste an OpenAI key or a Hugging Face token when asked.

## How the agent works
1. **Route**: the LLM picks the document domains, writes search queries, and flags safety-critical questions.
2. **Retrieve**: BM25 keyword search over the document sections.
3. **Grade**: the LLM keeps only the relevant sections.
4. **Rewrite**: if nothing is relevant, it rewrites the query and retries once.
5. **Answer**: a grounded answer with `[n]` citations and 3 predicted follow-up questions.

Every LLM call's input and output tokens are logged, and the cost calculator shows the breakdown by step, model, day and hour.

## Run the web apps yourself
```bash
git clone https://github.com/SetuAI/test-rag && cd test-rag
npm i -g vercel
cd oil-gas && vercel dev        # Oil & gas app → http://localhost:3000
# or, from the repo root:  vercel dev   (HR & IT app)
```
No API keys are stored anywhere. Each user enters their own OpenAI key or Hugging Face token in the app's Settings, and it is kept in their browser.

## Use your own documents
Add Markdown files with a `# Title` and `## Section` headings to a domain folder (for example `oil-gas/docs/permits/`), then run `npm run ingest` or redeploy. The oil & gas app also accepts PDF, MD and TXT uploads directly in the browser.

> The documents are samples written for teaching and demos. They are not real company procedures.

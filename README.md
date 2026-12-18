# test-rag — Agentic RAG over HR & IT Policies

A runnable agentic RAG assistant for employee HR and IT policy questions. It has a plain JavaScript UI and a Vercel serverless backend.

## Features
- **Bring your own key**: works with an OpenAI API key or a Hugging Face token (Inference Providers). The key is kept in your browser's localStorage and is never stored on the server.
- **Agentic pipeline** (`api/chat.js`):
  1. **Router**: classifies the question as HR / IT / BOTH / out of scope and writes standalone search queries.
  2. **Retriever**: BM25 search over policy sections, filtered by domain.
  3. **Grader**: the LLM keeps only the passages that are relevant.
  4. **Rewriter**: if nothing is relevant, rewrites the query and retries once.
  5. **Answer**: a grounded answer with `[n]` citations plus 3 predicted follow-up questions.
- **Predictive questions**: autocomplete while typing (↑/↓, Tab, Enter), starter questions, and follow-up chips after each answer.
- **Past conversations**: a ChatGPT-style sidebar (stored in localStorage).
- **Token cost calculator**: input and output tokens per pipeline step and model, with costs broken down day-wise and hour-wise. Prices are editable.

## Documents
Sample policies are in `docs/hr` and `docs/it`. To use your own, add Markdown files with `# Title` and `## Section` headings, then run:
```bash
npm run ingest   # writes api/_index.json (also runs on every Vercel build)
```

## Run locally
```bash
npm i -g vercel && vercel dev   # open http://localhost:3000
```

## Deploy
```bash
vercel --prod
```

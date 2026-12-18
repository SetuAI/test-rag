// Ingestion: reads docs/{hr,it}/*.md, splits by "## " section, and writes
// api/_index.json with chunks + BM25 statistics. Run: npm run ingest
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const STOP = new Set("a an the of to and or for in on at by is are be with as from that this it its your you our we can may must not no per all any each up than then after before into".split(" "));
export const tokenize = (t) => t.toLowerCase().replace(/[^a-z0-9.]+/g, " ").split(" ").map(w => w.replace(/^\.+|\.+$/g, "")).filter(w => w.length > 1 && !STOP.has(w));

const chunks = [];
for (const domain of ["hr", "it"]) {
  const dir = path.join(root, "docs", domain);
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith(".md")).sort()) {
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    const title = (text.match(/^# (.+)$/m) || [, file])[1].trim();
    const meta = (text.match(/^Applies to:.*$/m) || [""])[0];
    for (const sec of text.split(/^## /m).slice(1)) {
      const [heading, ...body] = sec.split("\n");
      const content = body.join("\n").trim();
      chunks.push({
        id: `${domain}-${file.replace(".md", "")}-${chunks.length}`,
        domain: domain.toUpperCase(), doc: title, file: `docs/${domain}/${file}`,
        section: heading.trim(), meta, text: content,
      });
    }
  }
}

// BM25 stats. Title + section are included so "VPN" or "leave" match headings.
const df = {}; let totalLen = 0;
for (const c of chunks) {
  const toks = tokenize(`${c.doc} ${c.section} ${c.text}`);
  c.tf = {}; for (const t of toks) c.tf[t] = (c.tf[t] || 0) + 1;
  c.len = toks.length; totalLen += toks.length;
  for (const t of Object.keys(c.tf)) df[t] = (df[t] || 0) + 1;
}
const index = { builtAt: new Date().toISOString(), N: chunks.length, avgdl: totalLen / chunks.length, df, chunks };
fs.writeFileSync(path.join(root, "api", "_index.json"), JSON.stringify(index));
console.log(`Ingested ${chunks.length} chunks from ${new Set(chunks.map(c => c.file)).size} documents.`);

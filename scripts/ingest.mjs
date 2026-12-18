// Ingestion: reads every docs/<domain>/*.md, splits by "## " section, and writes
// api/_index.json (server retrieval) and public/docs.json (document explorer + citation viewer).
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const chunks = [], docs = [];
for (const domain of fs.readdirSync(path.join(root, "docs")).filter(d => fs.statSync(path.join(root, "docs", d)).isDirectory()).sort()) {
  const dir = path.join(root, "docs", domain);
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith(".md")).sort()) {
    const text = fs.readFileSync(path.join(dir, file), "utf8");
    const title = (text.match(/^# (.+)$/m) || [, file])[1].trim();
    const meta = (text.match(/^Applies to:.*$/m) || [""])[0];
    const docId = `${domain}/${file.replace(".md", "")}`;
    const sections = [];
    for (const sec of text.split(/^## /m).slice(1)) {
      const [heading, ...body] = sec.split("\n");
      const c = { id: `${docId}#${sections.length}`, docId, domain: domain.toUpperCase(), doc: title, section: heading.trim(), text: body.join("\n").trim() };
      chunks.push(c); sections.push({ id: c.id, section: c.section, text: c.text });
    }
    docs.push({ docId, domain: domain.toUpperCase(), title, meta, sections });
  }
}
fs.writeFileSync(path.join(root, "api", "_index.json"), JSON.stringify({ builtAt: new Date().toISOString(), chunks }));
fs.writeFileSync(path.join(root, "public", "docs.json"), JSON.stringify({ builtAt: new Date().toISOString(), docs }));
console.log(`Ingested ${chunks.length} sections from ${docs.length} documents across ${new Set(docs.map(d => d.domain)).size} domains.`);

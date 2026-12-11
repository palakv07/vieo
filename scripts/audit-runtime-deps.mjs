// Fails if any runtime dependency on Claude/Anthropic/Ollama (or committed secrets) remains.
import fs from 'node:fs';
import path from 'node:path';
const skipDirs = new Set(['node_modules', 'data', 'tmp', '.git', 'output']);
const skipFiles = new Set(['audit-runtime-deps.mjs', 'package-lock.json', 'IMPLEMENTATION_REPORT.md', 'analytics-audit.test.mjs']);
const banned = [/@anthropic/i, /ANTHROPIC_API_KEY/, /\bclaude(-code)?\b/i, /\bollama\b/i, /api\.anthropic\.com/i, /spawn\(\s*['"]claude/];
const secrets = [/AIza[0-9A-Za-z_\-]{30,}/, /sk-or-v1-[0-9a-f]{20,}/, /\b\d{8,}:[A-Za-z0-9_\-]{35}\b/, /ya29\.[0-9A-Za-z_\-]{30,}/, /GOCSPX-[0-9A-Za-z_\-]{20,}/];
export function scan(root = '.') {
  const hits = [];
  (function walk(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (skipDirs.has(e.name) || skipFiles.has(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { walk(p); continue; }
      if (!/\.(mjs|js|json|md|html|example|txt)$/.test(e.name) && e.name !== '.gitignore' && !e.name.startsWith('.env')) continue;
      const text = fs.readFileSync(p, 'utf8');
      for (const re of banned) if (re.test(text)) hits.push({ file: p, kind: 'claude/anthropic/ollama reference', re: String(re) });
      for (const re of secrets) if (re.test(text)) hits.push({ file: p, kind: 'possible secret', re: String(re) });
    }
  })(root);
  if (fs.existsSync(path.join(root, '.env'))) hits.push({ file: '.env', kind: 'local .env exists (must stay git-ignored; fine locally)', re: '' , info: true });
  return hits;
}
if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('audit-runtime-deps.mjs')) {
  const hits = scan('.').filter((h) => !h.info);
  hits.forEach((h) => console.error(`${h.kind}: ${h.file} (${h.re})`));
  console.log(hits.length ? `${hits.length} problem(s) found` : 'No Claude/Anthropic/Ollama references and no secrets found.');
  process.exit(hits.length ? 1 : 0);
}

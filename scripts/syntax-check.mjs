// Syntax-checks every .mjs file (the project has no build step or linter dependency).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const skip = new Set(['node_modules', 'data', 'tmp', '.git', 'output']);
const files = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { if (skip.has(e.name)) continue; const p = path.join(d, e.name); e.isDirectory() ? walk(p) : p.endsWith('.mjs') && files.push(p); } })('.');
let bad = 0;
for (const f of files) { const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' }); if (r.status !== 0) { bad++; console.error(`FAIL ${f}\n${r.stderr}`); } }
console.log(`${files.length - bad}/${files.length} files OK`);
process.exit(bad ? 1 : 0);

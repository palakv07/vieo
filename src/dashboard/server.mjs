// Local dashboard (127.0.0.1 only). Read-only except for a token-protected approve button.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { STEP_NAMES, approveEpisode } from '../pipeline.mjs';

const HTML = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'index.html'), 'utf8');
const FILES = { 'cover.jpg': 'image/jpeg', 'contact-sheet.jpg': 'image/jpeg', 'video.mp4': 'video/mp4' };

export function startDashboard(ctx, { port = 4777 } = {}) {
  const token = crypto.randomBytes(16).toString('hex');
  const server = http.createServer((req, res) => {
    const host = (req.headers.host || '').split(':')[0];
    if (!['127.0.0.1', 'localhost'].includes(host)) { res.writeHead(403).end('forbidden'); return; } // blocks DNS-rebinding
    const u = new URL(req.url, 'http://127.0.0.1');
    const json = (code, obj) => res.writeHead(code, { 'content-type': 'application/json' }).end(JSON.stringify(obj));
    try {
      if (u.pathname === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(HTML.replace('__TOKEN__', token)); return; }
      if (u.pathname === '/api/state') {
        const runs = ctx.store.listRuns().slice(-10).reverse().map((id) => ctx.store.loadRun(id));
        const latest = runs[0];
        json(200, { steps: STEP_NAMES, runs: runs.map((r) => ({ id: r.id, episode: r.episode, status: r.status, steps: r.steps })), latest: latest && { id: latest.id, episode: latest.episode, topic: latest.data.strategy?.topic, caption: latest.data.caption, script: latest.data.script?.lines?.map((l) => l.text), factcheck: latest.data.factcheck && { status: latest.data.factcheck.status, counts: latest.data.factcheck.counts, results: latest.data.factcheck.results }, frameCheck: latest.data.frameCheck && { status: latest.data.frameCheck.status, reason: latest.data.frameCheck.reason }, approval: latest.data.approval, publish: latest.data.publish, log: (latest.log ?? []).slice(-30) }, usage: ctx.router.getUsage(), dryRun: ctx.dryRun });
        return;
      }
      const f = u.pathname.match(/^\/files\/(e\d+)\/([\w.-]+)$/);
      if (f && FILES[f[2]]) {
        const rel = `${ctx.store.episodeDir(f[1])}/${f[2]}`;
        if (!ctx.guard.exists(rel)) { res.writeHead(404).end(); return; }
        res.writeHead(200, { 'content-type': FILES[f[2]] }).end(fs.readFileSync(ctx.guard.resolve(rel))); return;
      }
      const a = u.pathname.match(/^\/api\/approve\/(e\d+)$/);
      if (a && req.method === 'POST') {
        if (req.headers['x-vieo-token'] !== token) { json(403, { error: 'bad token' }); return; }
        const run = ctx.store.findRunByEpisode(a[1]);
        if (!run) { json(404, { error: 'unknown episode' }); return; }
        approveEpisode(run, 'dashboard'); ctx.store.saveRun(run); json(200, { ok: true }); return;
      }
      res.writeHead(404).end('not found');
    } catch (e) { json(500, { error: e.message }); }
  });
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', () => resolve(server)); });
}

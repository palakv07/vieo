import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createContext } from '../src/pipeline.mjs';
import { analyticsStep } from '../src/agents/feedback.mjs';
import { silentLogger } from '../src/ai/logger.mjs';
import { mockFetch, jsonRes, baseEnv } from '../testkit/helpers.mjs';
import { scan } from '../scripts/audit-runtime-deps.mjs';

function ctxWith(views, normalViews) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vieo-an-'));
  const handler = (url, init, i, call) => {
    if (url.includes('oauth2.googleapis.com')) return jsonRes(200, { access_token: 'tok', expires_in: 3600 });
    if (url.includes('youtubeanalytics')) return jsonRes(200, { columnHeaders: [{ name: 'views' }, { name: 'likes' }], rows: [[views, 5]] });
    if (url.includes('channels?')) return jsonRes(200, { items: [{ id: 'C', contentDetails: { relatedPlaylists: { uploads: 'U' } } }] });
    if (url.includes('playlistItems')) return jsonRes(200, { items: normalViews.map((_, i) => ({ contentDetails: { videoId: 'v' + i } })) });
    if (url.includes('/videos?part=statistics')) return jsonRes(200, { items: normalViews.map((v, i) => ({ id: 'v' + i, statistics: { viewCount: String(v) } })).concat([{ id: 'VID', statistics: { viewCount: String(views) } }]) });
    if (url.includes('generativelanguage')) {
      const p = call.body.contents[0].parts[0].text;
      const o = p.includes('far below') ? { rule: 'Lead with a number.', hypothesis: 'Low views after a vague opener.' } : { hooks: [{ hook: 'a' }, { hook: 'b' }, { hook: 'c' }] };
      return jsonRes(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(o) }] }, finishReason: 'STOP' }] });
    }
    return jsonRes(404, {});
  };
  const ctx = createContext({ root, env: { ...baseEnv(), AI_FALLBACK_PROVIDER: 'none', YOUTUBE_CLIENT_ID: 'i', YOUTUBE_CLIENT_SECRET: 's', YOUTUBE_REFRESH_TOKEN: 'r'.repeat(20) }, fetchImpl: mockFetch(handler), logger: silentLogger, dryRun: false });
  const posted = { episode: 'e01', videoId: 'VID', topic: 'Octopus', hook: 'h', style: 'neon', script: ['a', 'b'], publishedAt: new Date(Date.now() - 5 * 864e5).toISOString() };
  ctx.store.posted.set([posted]);
  return { ctx, posted };
}

test('analytics: flop writes a lesson, hit queues remix hooks, normal does neither, too-early waits', async () => {
  let { ctx, posted } = ctxWith(100, [1000, 1000, 1200]);
  assert.match(await analyticsStep(ctx, { log: [] }, posted), /flop/);
  assert.equal(ctx.store.lessons.get()[0].rule, 'Lead with a number.');
  assert.equal(ctx.store.posted.get()[0].evaluation.outcome, 'flop');

  ({ ctx, posted } = ctxWith(5000, [1000, 1000, 1200]));
  assert.match(await analyticsStep(ctx, { log: [] }, posted), /hit/);
  assert.equal(ctx.store.remixQueue.get().length, 3);

  ({ ctx, posted } = ctxWith(1100, [1000, 1000, 1200]));
  assert.match(await analyticsStep(ctx, { log: [] }, posted), /normal/);
  assert.equal(ctx.store.lessons.get().length + ctx.store.remixQueue.get().length, 0);

  ({ ctx, posted } = ctxWith(1100, [1000]));
  assert.match(await analyticsStep(ctx, { log: [] }, { ...posted, publishedAt: new Date().toISOString() }), /too early/);
});

test('audit: no banned AI-vendor runtime references and no secrets anywhere in the project', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const hits = scan(root).filter((h) => !h.info);
  assert.deepEqual(hits, []);
});

test('package.json has no banned AI-vendor dependency; .gitignore protects secrets', () => {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const deps = Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies, ...pkg.devDependencies });
  assert.ok(!deps.some((d) => new RegExp(['anthro' + 'pic', 'cla' + 'ude', 'olla' + 'ma', 'open' + 'ai'].join('|'), 'i').test(d)), deps.join());
  const gi = fs.readFileSync(path.join(root, '.gitignore'), 'utf8');
  for (const needle of ['.env', 'data/', 'node_modules/', 'client_secret', 'token']) assert.ok(gi.includes(needle), needle);
});

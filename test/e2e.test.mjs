import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createContext, runPipeline, runStep, getOrCreateRun, tick } from '../src/pipeline.mjs';
import { silentLogger } from '../src/ai/logger.mjs';
import { mockFetch, jsonRes, baseEnv } from '../testkit/helpers.mjs';

const FACT = 'Octopuses have three hearts: two pump blood through the gills and one circulates blood to the rest of the body.';
const PAGE = `<html><head><title>Octopus facts</title></head><body><article><p>${FACT} </p><p>${'Octopus blood contains copper-based hemocyanin, which makes it blue. '.repeat(6)}</p></article></body></html>`;
const SCRIPT_LINES = Array.from({ length: 13 }, (_, i) => i === 0 ? 'Did you know that an octopus has three separate hearts working inside its body every single day?'
  : i === 12 ? 'So remember this the next time you wonder: did you know an octopus has three separate hearts?'
  : `Fact ${i}: these animals use two hearts for gills and one for the body.`);

function world({ factVerdicts, telegram = false } = {}) {
  const sent = { telegram: [], youtube: [] };
  const handler = async (url, init, i, call) => {
    const body = call.body;
    // ---- Gemini
    if (url.includes('generativelanguage')) {
      const parts = body.contents[0].parts; const p = parts[0].text; const hasImage = parts.some((x) => x.inlineData);
      const reply = (o) => jsonRes(200, { candidates: [{ content: { parts: [{ text: JSON.stringify(o) }] }, finishReason: 'STOP' }], usageMetadata: { totalTokenCount: 100 } });
      if (hasImage) return reply({ verdict: 'ok', issues: [], patches: [] });
      if (p.includes('analysing short-form videos')) return reply({ hooks: [{ sourceVideoId: 'vid1', pattern: 'direct question', hook: 'Did you know {animal} has {number} hearts?' }, { sourceVideoId: 'MADE-UP', pattern: 'x', hook: 'invented' }] });
      if (p.includes("Pick today's video topic")) return reply({ topic: 'Why octopuses have three hearts', angle: 'Two hearts for gills, one for the body', hookId: 'h1', rationale: 'Question hooks beat the channel median.', searchQueries: ['octopus three hearts'] });
      if (p.includes('Write a looping short-form video script')) return reply({ title: 'Octopus hearts', lines: SCRIPT_LINES.map((t, k) => ({ text: t, sources: k === 1 ? ['S1', 'S99'] : [] })) });
      if (p.includes('Extract every checkable factual claim')) return reply({ claims: [{ id: 'c1', lineIndex: 1, claim: 'Octopuses have three hearts.', searchQuery: 'octopus three hearts' }, { id: 'c2', lineIndex: 2, claim: 'Octopus blood is blue.', searchQuery: 'octopus blue blood' }] });
      if (p.includes('strict fact-checker')) return reply({ verdicts: factVerdicts ?? [
        { claimId: 'c1', verdict: 'supported', severity: 'none', evidence: [{ sourceId: 'S1', quote: 'Octopuses have three hearts: two pump blood through the gills' }] },
        { claimId: 'c2', verdict: 'supported', severity: 'none', evidence: [{ sourceId: 'S1', quote: 'Scientists at Harvard proved octopus blood is bright blue in 1999' }] }] });
      if (p.includes('Plan the on-screen text')) return reply({ scenes: SCRIPT_LINES.map((t, k) => ({ lineIndex: k, text: t.split(' ').slice(0, 8).join(' '), kind: k === 0 ? 'question' : 'statement' })) });
      if (p.includes('YouTube Shorts metadata')) return reply({ title: 'Octopuses have THREE hearts', description: 'Why octopuses need three hearts.', tags: ['octopus', 'animals', '#facts', 'octopus'], pinnedComment: 'Which animal should we cover next?', coverLineIndex: 1 });
      if (p.includes('write replies') || p.includes('You write replies')) return reply({ replies: [{ commentId: 'cm2', action: 'reply', text: 'Glad you liked it!' }] });
      if (p.includes('performed far below')) return reply({ rule: 'Open with a concrete number.', hypothesis: 'x' });
      if (p.includes('performed far above')) return reply({ hooks: [{ hook: 'a' }, { hook: 'b' }, { hook: 'c' }] });
      if (p.includes('edit request')) return reply({ understood: true, patches: [{ sceneIndex: 2, field: 'text', value: 'Edited caption' }], note: '' });
      return jsonRes(500, { error: { message: 'unexpected prompt: ' + p.slice(0, 80) } });
    }
    // ---- web
    if (url.includes('duckduckgo.com')) return new Response('<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Foctopus">Octopus facts</a><a class="result__snippet">hearts</a>', { status: 200 });
    if (url.includes('wikipedia.org/w/api.php')) return jsonRes(200, { query: { search: [] } });
    if (url.startsWith('https://example.org/octopus')) return new Response(PAGE, { headers: { 'content-type': 'text/html' } });
    // ---- telegram
    if (url.includes('api.telegram.org')) {
      const method = url.split('/').pop(); sent.telegram.push({ method, body });
      if (method === 'getUpdates') return jsonRes(200, { ok: true, result: sent.updates ?? [] });
      return jsonRes(200, { ok: true, result: { message_id: 1 } });
    }
    // ---- youtube
    if (url.includes('oauth2.googleapis.com/token')) return jsonRes(200, { access_token: 'ya29.' + 'a'.repeat(40), expires_in: 3600 });
    if (url.includes('upload/youtube/v3/videos?uploadType=resumable')) { sent.youtube.push({ op: 'start', body }); return new Response('{}', { status: 200, headers: { location: 'https://upload.example/session1' } }); }
    if (url === 'https://upload.example/session1') { sent.youtube.push({ op: 'put', bytes: init.body.length }); return jsonRes(200, { id: 'YT123', status: { privacyStatus: 'private', publishAt: '2026-12-12T18:00:00.000Z' } }); }
    if (url.includes('thumbnails/set')) { sent.youtube.push({ op: 'thumb' }); return jsonRes(200, {}); }
    if (url.includes('/commentThreads?part=snippet') && init.method === 'POST') { sent.youtube.push({ op: 'comment', body }); return jsonRes(200, {}); }
    if (url.includes('/commentThreads?')) return jsonRes(200, { items: [
      { snippet: { totalReplyCount: 0, topLevelComment: { id: 'cm1', snippet: { authorDisplayName: 'A', textDisplay: 'AGENT please' } } } },
      { snippet: { totalReplyCount: 0, topLevelComment: { id: 'cm2', snippet: { authorDisplayName: 'B', textDisplay: 'Loved this!' } } } }] });
    if (url.includes('/comments?part=snippet') && init.method === 'POST') { sent.youtube.push({ op: 'reply', body }); return jsonRes(200, {}); }
    return jsonRes(404, { error: { message: 'unmocked ' + url } });
  };
  return { fetchImpl: mockFetch(handler), sent };
}

function setup({ dryRun, env = {}, config = {}, ...w } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vieo-e2e-'));
  const cfg = { channel: { niche: 'animals' }, video: { tts: 'none' }, reply: { keyword: 'AGENT', guideLink: 'https://example.org/guide' }, ...config };
  fs.writeFileSync(path.join(root, 'vieo.config.json'), JSON.stringify(cfg));
  fs.mkdirSync(path.join(root, 'data'));
  fs.writeFileSync(path.join(root, 'data/manual-outliers.json'), JSON.stringify([{ title: 'Why octopuses are weird', url: 'https://www.youtube.com/shorts/vid1', videoId: 'vid1', channel: 'ZooChan', views: 900000, channelMedian: 100000 }]));
  const wd = world(w);
  const environment = { ...baseEnv({ OPENROUTER_API_KEY: '', OPENROUTER_MODEL: '' }), AI_FALLBACK_PROVIDER: 'none', ...env };
  const ctx = createContext({ root, env: environment, dryRun, fetchImpl: wd.fetchImpl, logger: silentLogger });
  return { ctx, root, ...wd };
}

test('full pipeline to approval gate: grounded script, verified evidence, real MP4, local approval note', async () => {
  const { ctx, root } = setup({ dryRun: true });
  const run = await runPipeline(ctx);
  assert.equal(run.status, 'waiting_for_approval');
  const d = run.data;
  // research: only real data, hooks pointing to nonexistent outliers dropped
  assert.equal(d.outliers.length, 1); assert.equal(d.outliers[0].source, 'manual');
  assert.equal(ctx.store.hookBank.get().length, 1, 'fabricated hook source dropped');
  // script grounded: unknown source id S99 stripped
  assert.deepEqual(d.script.lines[1].sources, ['S1']);
  assert.ok(d.sources[0].url.startsWith('https://example.org/octopus'));
  // fact check: c1 verified with real URL + real quote; c2 fabricated quote discarded -> unverified, never "supported"
  const [c1, c2] = d.factcheck.results;
  assert.equal(c1.verdict, 'supported'); assert.equal(c1.evidence[0].url, 'https://example.org/octopus');
  assert.equal(c2.verdict, 'unverified'); assert.match(c2.notes, /could not be found/);
  assert.equal(d.factcheck.status, 'passed');
  // video is real
  const mp4 = path.join(root, d.video.file); assert.ok(fs.statSync(mp4).size > 10000);
  assert.equal(d.video.scenes.length, 13); assert.equal(d.specSource, 'ai');
  assert.ok(fs.existsSync(path.join(root, d.cover)));
  // frame check performed by (mock) vision
  assert.equal(d.frameCheck.status, 'ai_checked');
  assert.equal(d.caption.tags.filter((t) => t === 'octopus').length, 1); assert.match(d.caption.description, /#Shorts/);
  // approval gate + local note, dry-run Telegram outbox untouched by network
  assert.equal(d.approval.status, 'pending');
  assert.ok(fs.readFileSync(path.join(root, 'data/approvals', `${run.episode}.txt`), 'utf8').includes('node vieo.mjs approve'));
  // resume is idempotent: nothing re-run
  const calls = ctx.fetchImpl.calls.length; await runPipeline(ctx); assert.equal(ctx.fetchImpl.calls.length, calls);
  assert.equal(ctx.store.contentMap.get()[0].status, 'produced');
  assert.ok(!JSON.stringify(ctx.store.loadRun(run.id)).includes(baseEnv().GEMINI_API_KEY), 'key never persisted in run state');
});

test('unapproved episodes are never published; dry-run publish makes a package but no upload', async () => {
  const { ctx, root, sent } = setup({ dryRun: true, env: { YOUTUBE_CLIENT_ID: 'id', YOUTUBE_CLIENT_SECRET: 'secret', YOUTUBE_REFRESH_TOKEN: '1//' + 'r'.repeat(30) } });
  const run = await runPipeline(ctx);
  const t1 = await tick(ctx); assert.deepEqual(t1, ['nothing to do']);
  assert.equal(sent.youtube.length, 0);
  const r2 = ctx.store.loadRun(run.id); r2.data.approval.status = 'approved'; ctx.store.saveRun(r2);
  const t2 = await tick(ctx);
  assert.match(t2.join(' '), /dry-run/);
  assert.equal(sent.youtube.length, 0, 'dry-run must not touch YouTube');
  assert.ok(fs.existsSync(path.join(root, `data/episodes/${run.episode}/upload-package/metadata.txt`)));
  assert.equal(ctx.store.posted.get().length, 0, 'dry-run does not record a post');
});

test('real publish path (mocked YouTube): schedules upload, sets thumbnail, posts first comment, records post; replies drafted', async () => {
  const { ctx, sent } = setup({ dryRun: false, env: { YOUTUBE_CLIENT_ID: 'id', YOUTUBE_CLIENT_SECRET: 'secret', YOUTUBE_REFRESH_TOKEN: '1//' + 'r'.repeat(30) } });
  const run = await runPipeline(ctx);
  const r = ctx.store.loadRun(run.id); r.data.approval.status = 'approved'; ctx.store.saveRun(r);
  const res = await tick(ctx);
  const start = sent.youtube.find((s) => s.op === 'start');
  assert.equal(start.body.status.privacyStatus, 'private'); assert.ok(start.body.status.publishAt, 'scheduled');
  assert.equal(start.body.snippet.title, 'Octopuses have THREE hearts');
  assert.ok(sent.youtube.some((s) => s.op === 'put' && s.bytes > 10000));
  assert.ok(sent.youtube.some((s) => s.op === 'thumb')); assert.ok(sent.youtube.some((s) => s.op === 'comment'));
  assert.equal(ctx.store.posted.get()[0].videoId, 'YT123');
  assert.equal(ctx.store.loadRun(run.id).data.publish.status, 'published');
  // replies: keyword reply from code, other from AI; autoPost=false -> drafts only
  const drafts = ctx.store.replyDrafts.get();
  assert.equal(drafts.length, 2); assert.match(drafts.find((d) => d.commentId === 'cm1').reply, /example\.org\/guide/);
  assert.ok(!sent.youtube.some((s) => s.op === 'reply'), 'autoPost is off');
  assert.ok(res.some((x) => /replies/.test(x)));
  // second tick: no duplicate upload, no duplicate drafts
  await tick(ctx); assert.equal(sent.youtube.filter((s) => s.op === 'start').length, 1); assert.equal(ctx.store.replyDrafts.get().length, 2);
});

test('Telegram: approval request is sent; only the configured chat can approve; edit flow re-renders', async () => {
  const env = { TELEGRAM_BOT_TOKEN: '123456789:' + 'T'.repeat(35), TELEGRAM_CHAT_ID: '42' };
  const { ctx, sent } = setup({ dryRun: false, env });
  const run = await runPipeline(ctx);
  assert.ok(sent.telegram.some((t) => t.method === 'sendVideo'));
  const ep = run.episode;
  sent.updates = [{ update_id: 1, callback_query: { id: 'x', data: `ok:${ep}`, message: { chat: { id: 666 } } } }];
  await tick(ctx); assert.equal(ctx.store.loadRun(run.id).data.approval.status, 'pending', 'stranger cannot approve');
  sent.updates = [{ update_id: 2, callback_query: { id: 'y', data: `edit:${ep}`, message: { chat: { id: 42 } } } }];
  await tick(ctx);
  sent.updates = [{ update_id: 3, message: { chat: { id: 42 }, text: 'make scene 2 caption shorter' } }];
  const before = ctx.store.loadRun(run.id).data.video.renderedAt;
  await tick(ctx);
  const after = ctx.store.loadRun(run.id);
  assert.equal(after.data.spec.scenes[2].text, 'Edited caption'); assert.notEqual(after.data.video.renderedAt, before);
  assert.equal(after.data.approval.status, 'pending');
  sent.updates = [{ update_id: 4, callback_query: { id: 'z', data: `ok:${ep}`, message: { chat: { id: 42 } } } }];
  await tick(ctx); assert.equal(ctx.store.loadRun(run.id).data.approval.status, 'approved');
}, { timeout: 180000 });

test('fact check: contradicted claim with verified evidence blocks the run for human review (after bounded rewrites)', async () => {
  const bad = [{ claimId: 'c1', verdict: 'contradicted', severity: 'major', correction: 'Octopuses have three hearts.', evidence: [{ sourceId: 'S1', quote: 'Octopuses have three hearts: two pump blood through the gills' }] },
    { claimId: 'c2', verdict: 'supported', evidence: [] }];
  const { ctx } = setup({ dryRun: true, factVerdicts: bad });
  await assert.rejects(runPipeline(ctx), /still reports major problems/);
  const run = ctx.store.loadRun(Object.values(ctx.store.listRuns())[0]);
  assert.equal(run.status, 'needs_review'); assert.equal(run.data.factcheck.rewrites, 2);
  assert.equal(run.steps.video.status, 'pending', 'pipeline stopped before rendering');
  const scriptCalls = ctx.fetchImpl.calls.filter((c) => c.body?.contents?.[0]?.parts?.[0]?.text?.includes('Write a looping')).length;
  assert.equal(scriptCalls, 3, '1 original + 2 rewrites, no infinite loop');
  // explicit human override continues
  await runStep(ctx, run, 'factcheck', { accept: true }); assert.equal(run.data.factcheck.status, 'accepted_by_user');
}, { timeout: 120000 });

test('no vision-capable provider: frame check is reported as NOT done (manual fallback), never claimed', async () => {
  const env = { GEMINI_API_KEY: '', OPENROUTER_API_KEY: 'sk-or-v1-fake', OPENROUTER_MODEL: 'meta/test-model:free', AI_PRIMARY_PROVIDER: 'openrouter', AI_FALLBACK_PROVIDER: 'none' };
  const { ctx } = setup({ dryRun: true, env });
  const orig = ctx.fetchImpl; // OpenRouter mock: catalog + chat that forwards prompts to the same scripted world
  const router = (await import('../src/ai/router.mjs')).createRouter({ env: ctx.env, logger: silentLogger, fetchImpl: mockFetch(async (u) => {
    if (u.endsWith('/models')) return jsonRes(200, { data: [{ id: 'meta/test-model:free', pricing: { prompt: '0', completion: '0' }, supported_parameters: ['response_format'], architecture: { input_modalities: ['text'] } }] });
    return jsonRes(500, { error: { message: 'unused' } }); }) });
  assert.equal(await router.canAnalyzeImages(), false);
  ctx.router = router;
  const run = getOrCreateRun(ctx);
  // build a minimal run state with a real video, then run only the frame check
  const g = ctx.guard; const ep = run.episode;
  run.data = { script: { title: 't', lines: ['One two three four five six.', 'Seven eight nine ten eleven twelve.'].map((text) => ({ text })) }, style: 'neon' };
  run.data.spec = (await import('../src/video/spec.mjs')).buildFallbackSpec({ title: 't', lines: run.data.script.lines.map((l) => l.text), style: 'neon', video: ctx.cfg.video });
  await (await import('../src/agents/production.mjs')).renderEpisode(ctx, run);
  await runStep(ctx, run, 'framecheck');
  assert.equal(run.data.frameCheck.status, 'skipped_manual'); assert.match(run.steps.framecheck.summary, /SKIPPED/);
  assert.ok(fs.existsSync(g.resolve(`data/episodes/${ep}/contact-sheet.jpg`)));
}, { timeout: 120000 });

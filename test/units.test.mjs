import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFsGuard } from '../src/safety/fs-guard.mjs';
import { parseCount, wrapText, jaccard, median, render } from '../src/util/text.mjs';
import { htmlToText, parseDuckDuckGo, rankPassages, assertPublicHttpUrl, fetchPage } from '../src/research/web.mjs';
import { recordsToOutliers, findOutliersViaApi, parseIsoDuration } from '../src/research/outliers.mjs';
import { applyPatches, buildFallbackSpec, mergeSceneSuggestions, layoutText } from '../src/video/spec.mjs';
import { nextPublishAt } from '../src/integrations/youtube.mjs';
import { Telegram } from '../src/integrations/telegram.mjs';
import { keywordReply, classify } from '../src/agents/feedback.mjs';
import { scheduleCommands } from '../src/scheduler.mjs';
import { loadProjectConfig, DEFAULTS, validateProjectConfig } from '../src/project-config.mjs';
import { jsonRes, mockFetch } from '../testkit/helpers.mjs';

const tmpRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vieo-'));

test('fs-guard: blocks traversal, absolute, drive, UNC, reserved, unapproved dirs and extensions', () => {
  const g = createFsGuard({ root: tmpRoot() });
  for (const bad of ['../x.json', 'data/../../x.json', '/etc/passwd', 'C:\\Windows\\x.json', '\\\\server\\share\\x.json', 'data/con.json', 'data/a\0b.json', 'src/x.json', 'node_modules/x.json', 'data/a:b.json', '']) {
    assert.throws(() => g.resolve(bad), /not allowed|restricted|Unsafe|Empty|NUL/i, `should reject "${bad}"`);
  }
  assert.throws(() => g.writeFile('data/run.exe', 'x'), /not approved/);
  assert.throws(() => g.writeFile('data/x.sh', 'x'), /not approved/);
  assert.doesNotThrow(() => g.writeJson('data/ok/nested.json', { a: 1 }));
  assert.deepEqual(g.readJson('data/ok/nested.json'), { a: 1 });
  assert.deepEqual(g.readJson('data/none.json', []), []);
});

test('fs-guard: symlink escaping the project is rejected', { skip: process.platform === 'win32' }, () => {
  const root = tmpRoot(); const outside = tmpRoot();
  fs.mkdirSync(path.join(root, 'data'));
  fs.symlinkSync(outside, path.join(root, 'data', 'link'));
  const g = createFsGuard({ root });
  assert.throws(() => g.writeFile('data/link/evil.json', '{}'), /escapes|outside/);
  assert.equal(fs.existsSync(path.join(outside, 'evil.json')), false);
});

test('text utils', () => {
  assert.equal(parseCount('1.2M views'), 1200000); assert.equal(parseCount('15K'), 15000); assert.equal(parseCount('3,421 views'), 3421);
  assert.equal(parseCount('2 lakh views'), 200000); assert.equal(parseCount('no views'), null); assert.equal(parseCount(null), null);
  assert.deepEqual(wrapText('aaa bbb ccc', 7), ['aaa bbb', 'ccc']);
  assert.ok(jaccard('Why octopuses have three hearts', 'octopuses have three hearts why') > 0.9);
  assert.equal(median([1, 9, 3]), 3); assert.equal(median([1, 3]), 2); assert.equal(median([]), 0);
  assert.throws(() => render('{{missing}}', {}), /missing/);
});

test('web: html extraction, ddg parsing, private-address refusal', async () => {
  const text = htmlToText('<html><head><title>T</title><style>.x{}</style></head><body><nav>menu</nav><p>Hello &amp; welcome</p><script>evil()</script><p>Second</p></body></html>');
  assert.ok(text.includes('Hello & welcome') && !text.includes('evil') && !text.includes('menu'));
  const ddg = '<a class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fa&rut=1">Example <b>A</b></a><a class="result__snippet" href="x">snippet text</a>';
  const r = parseDuckDuckGo(ddg);
  assert.equal(r[0].url, 'https://example.org/a'); assert.equal(r[0].title, 'Example A');
  for (const u of ['http://localhost/x', 'http://127.0.0.1/', 'http://192.168.1.5/', 'http://10.0.0.1/', 'file:///etc/passwd', 'ftp://x.org/']) assert.throws(() => assertPublicHttpUrl(u));
  await assert.rejects(fetchPage('http://169.254.169.254/latest/meta-data'), /local\/private/);
  const long = 'Octopuses have three hearts. Two pump blood through the gills. The third circulates it to the body. '.repeat(5);
  const f = mockFetch(() => new Response(`<html><title>Octo</title><body><article>${long}</article></body></html>`, { headers: { 'content-type': 'text/html' } }));
  const p = await fetchPage('https://example.org/octo', { fetchImpl: f });
  assert.equal(p.title, 'Octo'); assert.ok(rankPassages(p.text, 'octopus three hearts gills')[0].score > 0.4);
  await assert.rejects(fetchPage('https://example.org/x', { fetchImpl: mockFetch(() => new Response('short', { headers: { 'content-type': 'text/html' } })) }), /too little/);
  await assert.rejects(fetchPage('https://example.org/x', { fetchImpl: mockFetch(() => new Response('x', { status: 403 })) }), /HTTP 403/);
});

test('outliers: browser records and API path compute channel-relative ratios', async () => {
  const rec = (v, t = 'v') => ({ channel: '@a', title: t, viewsText: `${v} views`, href: `/shorts/id${v}abc` });
  const o = recordsToOutliers([rec('1K'), rec('1.2K'), rec('900'), rec('1.1K'), rec('50K', 'big')], { multiplier: 3 });
  assert.equal(o.length, 1); assert.equal(o[0].title, 'big'); assert.ok(o[0].ratio > 30);
  assert.equal(recordsToOutliers([rec('1K'), rec('90K')], { multiplier: 3 }).length, 0, 'too few videos to know "normal"');
  assert.equal(parseIsoDuration('PT1M5S'), 65);

  const f = mockFetch((u) => {
    if (u.includes('/search?')) return jsonRes(200, { items: [{ id: { videoId: 'BIG' } }] });
    if (u.includes('/videos?') && u.includes('id=BIG')) return jsonRes(200, { items: [{ id: 'BIG', snippet: { title: 'Huge', channelId: 'UC1', channelTitle: 'Chan', publishedAt: '2026-01-01' }, statistics: { viewCount: '90000' }, contentDetails: { duration: 'PT30S' } }] });
    if (u.includes('/channels?')) return jsonRes(200, { items: [{ contentDetails: { relatedPlaylists: { uploads: 'UU1' } } }] });
    if (u.includes('/playlistItems?')) return jsonRes(200, { items: ['a', 'b', 'c'].map((x) => ({ contentDetails: { videoId: x } })) });
    if (u.includes('/videos?')) return jsonRes(200, { items: ['a', 'b', 'c'].map((x, i) => ({ id: x, snippet: { title: x, channelId: 'UC1', channelTitle: 'Chan' }, statistics: { viewCount: String(10000 + i * 1000) }, contentDetails: { duration: 'PT20S' } })) });
    return jsonRes(404, {});
  });
  const r = await findOutliersViaApi({ apiKey: 'K', searches: ['q'], fetchImpl: f, multiplier: 3 });
  assert.equal(r.outliers.length, 1); assert.equal(r.outliers[0].videoId, 'BIG'); assert.equal(r.outliers[0].channelMedian, 11000);
  const quota = await findOutliersViaApi({ apiKey: 'SECRETKEY', searches: ['q'], fetchImpl: mockFetch(() => jsonRes(403, { error: { message: 'quota', errors: [{ reason: 'quotaExceeded' }] } })) });
  assert.match(quota.errors[0], /quota/i); assert.ok(!quota.errors.join().includes('SECRETKEY'));
});

test('spec: patches are whitelisted, clamped and validated; narration cannot be changed by scene suggestions', () => {
  const video = { width: 1080, height: 1920, fps: 30 };
  const spec = buildFallbackSpec({ title: 't', lines: ['Octopuses have 3 hearts.', 'Blue blood.'], style: 'neon', video });
  const merged = mergeSceneSuggestions(structuredClone(spec), [{ lineIndex: 0, text: 'Three hearts', kind: 'number', bigText: '3' }, { lineIndex: 1, text: 'Blue', kind: 'number', bigText: '99' }]);
  assert.equal(merged.scenes[0].kind, 'number'); assert.equal(merged.scenes[0].narration, 'Octopuses have 3 hearts.');
  assert.equal(merged.scenes[1].kind, 'statement', 'bigText not present in narration -> rejected');
  const { spec: s2, applied, rejected } = applyPatches(spec, [
    { sceneIndex: 0, field: 'fontScale', value: 9 }, { sceneIndex: 0, field: 'text', value: 'ok' }, { sceneIndex: 5, field: 'text', value: 'x' },
    { sceneIndex: 0, field: 'width', value: 1 }, { sceneIndex: 0, field: 'narration', value: 'no' }, { sceneIndex: 1, field: 'kind', value: 'evil' }, { sceneIndex: 1, field: 'text', value: '' },
  ], ['text', 'fontScale', 'kind']);
  assert.equal(s2.scenes[0].fontScale, 1.2); assert.equal(applied.length, 2); assert.equal(rejected.length, 5);
  assert.equal(spec.scenes[0].fontScale, 1, 'original not mutated');
  const l = layoutText('A'.repeat(80), 1080, 74); assert.ok(l.size < 74);
});

test('publishAt: next occurrence in the configured UTC offset, never in the past', () => {
  const now = new Date('2026-12-11T10:00:00Z');
  assert.equal(nextPublishAt('18:00', '+00:00', now), '2026-12-11T18:00:00.000Z');
  assert.equal(nextPublishAt('09:00', '+00:00', now), '2026-12-12T09:00:00.000Z');
  assert.equal(nextPublishAt('18:00', '+05:30', now), '2026-12-11T12:30:00.000Z');
  assert.equal(nextPublishAt('10:10', '+00:00', now), '2026-12-12T10:10:00.000Z', 'inside the 15-minute lead -> tomorrow');
  assert.equal(nextPublishAt('01:00', '-08:00', now), '2026-12-12T09:00:00.000Z');
});

test('telegram: ignores updates from other chats; dry-run sends nothing', async () => {
  const f = mockFetch(() => jsonRes(200, { ok: true, result: [
    { update_id: 1, message: { chat: { id: 111 }, text: 'mine' } }, { update_id: 2, message: { chat: { id: 999 }, text: 'stranger' } },
    { update_id: 3, callback_query: { id: 'c', data: 'ok:e01', message: { chat: { id: 999 } } } }] }));
  const t = new Telegram({ token: '123456789:' + 'A'.repeat(35), chatId: '111', fetchImpl: f });
  const { updates, nextOffset } = await t.poll();
  assert.equal(updates.length, 1); assert.equal(updates[0].message.text, 'mine'); assert.equal(nextOffset, 4);
  const dry = new Telegram({ token: 'x', chatId: '1', fetchImpl: mockFetch(() => { throw new Error('network used'); }), dryRun: true });
  await dry.sendMessage('hello'); assert.equal(dry.outbox.length, 1);
  const bad = new Telegram({ token: '123456789:' + 'B'.repeat(35), chatId: '1', fetchImpl: mockFetch(() => new TypeError('connect to api.telegram.org/bot123456789:' + 'B'.repeat(35) + '/x failed')) });
  await assert.rejects(bad.sendMessage('x'), (e) => !e.message.includes('B'.repeat(35)));
});

test('replies: keyword reply is built by code; classification thresholds', () => {
  const cfg = { keyword: 'AGENT', guideLink: 'https://example.org/guide' };
  assert.match(keywordReply('send me the agent please', cfg), /example\.org\/guide/);
  assert.equal(keywordReply('reagent chemistry', cfg), null); assert.equal(keywordReply('hi', { keyword: '', guideLink: '' }), null);
  const a = { hitMultiplier: 3, flopMultiplier: 0.5 };
  assert.equal(classify(300, 100, a).outcome, 'hit'); assert.equal(classify(50, 100, a).outcome, 'flop'); assert.equal(classify(120, 100, a).outcome, 'normal'); assert.equal(classify(5, 0, a).outcome, 'unknown');
});

test('scheduler prints schtasks arguments without running anything', () => {
  const c = scheduleCommands({ nodePath: 'C:\\node\\node.exe', script: 'C:\\p\\vieo.mjs', cwd: 'C:\\p' });
  assert.equal(c.length, 2); assert.ok(c[0].args.includes('06:00')); assert.ok(c[1].args.includes('30'));
});

test('project config: defaults, merge, validation', () => {
  const r = tmpRoot(); const f = path.join(r, 'c.json');
  assert.equal(loadProjectConfig(path.join(r, 'missing.json')).script.minWords, DEFAULTS.script.minWords);
  fs.writeFileSync(f, JSON.stringify({ channel: { name: 'X' }, publish: { postTime: '07:30' } }));
  const c = loadProjectConfig(f); assert.equal(c.channel.name, 'X'); assert.equal(c.channel.niche, DEFAULTS.channel.niche); assert.equal(c.publish.postTime, '07:30');
  fs.writeFileSync(f, JSON.stringify({ publish: { postTime: '25:99' } })); assert.throws(() => loadProjectConfig(f), /postTime/);
  fs.writeFileSync(f, '{bad'); assert.throws(() => loadProjectConfig(f), /not valid JSON/);
});

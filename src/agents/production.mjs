// Stages 7-9: video (spec -> deterministic render), frame check, cover & caption.
import fs from 'node:fs';
import path from 'node:path';
import { prompt, ask, numbered } from './common.mjs';
import { scenesSchema, frameCheckSchema, repairSchema, editSchema, captionSchema } from './schemas.mjs';
import { buildFallbackSpec, mergeSceneSuggestions, applyPatches, MAX_ON_SCREEN } from '../video/spec.mjs';
import { renderVideo, verifyRender, makeContactSheet, extractFrame } from '../video/render.mjs';

const ENV_ERROR = /No suitable ffmpeg|ENOENT|EACCES|spawn|not found|No usable font|timed out|Windows speech|only works on Windows|musicFile/i;

const sceneTable = (spec) => spec.scenes.map((s, i) => `${i}: ${s.text} | ${s.kind} | ${s.bigText || '-'} | ${s.fontScale ?? 1}`).join('\n');

/** Render the episode's current spec into data/episodes/eNN/video.mp4 (scratch work happens under tmp/). */
export async function renderEpisode(ctx, run) {
  const g = ctx.store.guard; const ep = run.episode;
  const work = `tmp/render-${ep}`;
  fs.rmSync(g.resolve(work), { recursive: true, force: true });
  g.mkdirp(work); g.mkdirp(ctx.store.episodeDir(ep));
  const scratchOut = path.join(g.resolve(work), 'out.mp4');
  const result = await renderVideo(run.data.spec, { workDir: g.resolve(work), outFile: scratchOut, video: ctx.cfg.video, env: ctx.env, logger: ctx.logger });
  const rel = `${ctx.store.episodeDir(ep)}/video.mp4`;
  g.copyIn(scratchOut, rel);
  const problems = await verifyRender(result, run.data.spec);
  g.writeJson(`${ctx.store.episodeDir(ep)}/spec.json`, run.data.spec);
  run.data.video = { file: rel, durationSec: result.durationSec, scenes: result.scenes, narrated: result.narrated, warnings: problems, renderedAt: new Date().toISOString() };
  return result;
}

export async function videoStep(ctx, run) {
  const lines = run.data.script.lines.map((l) => l.text);
  const style = run.data.style ?? ctx.cfg.styles[0];
  let spec = buildFallbackSpec({ title: run.data.script.title, lines, style, video: ctx.cfg.video });
  let specSource = 'deterministic';
  try {
    const out = await ask(ctx, run, 'scenes', {
      prompt: prompt('scenes', { style, lines: numbered(lines), maxChars: MAX_ON_SCREEN }), schema: scenesSchema, temperature: 0.3,
      check: (d) => (d.scenes.length === lines.length && d.scenes.every((s, i) => s.lineIndex === i) ? null : `need exactly ${lines.length} scenes with lineIndex 0..${lines.length - 1} in order`),
    });
    spec = mergeSceneSuggestions(spec, out.scenes); specSource = 'ai';
  } catch (e) {
    ctx.logger.warn(`Scene planning by AI failed (${String(e.message).split('\n')[0]}); using plain captions taken from the script.`);
  }
  run.data.spec = spec; run.data.specSource = specSource;

  const maxRepairs = ctx.cfg.video.maxRepairAttempts;
  for (let attempt = 0; ; attempt++) {
    try { await renderEpisode(ctx, run); break; }
    catch (e) {
      if (ENV_ERROR.test(e.message) && !/Invalid filter|Error (initializing|parsing)|Unable to parse/i.test(e.message)) throw e; // environment problem: AI cannot fix it
      if (attempt >= maxRepairs) throw new Error(`Rendering failed after ${maxRepairs} repair attempt(s): ${e.message}`);
      ctx.logger.warn(`Render failed (attempt ${attempt + 1}); asking AI for spec corrections.`);
      const fix = await ask(ctx, run, 'spec-repair', { prompt: prompt('spec-repair', { error: e.message.slice(-1500), scenes: sceneTable(run.data.spec) }), schema: repairSchema, temperature: 0 });
      const { spec: patched, applied } = applyPatches(run.data.spec, fix.patches, ['text', 'bigText', 'fontScale', 'kind']);
      if (!applied.length) throw new Error(`Rendering failed and no valid correction was proposed: ${e.message}`);
      run.data.spec = patched;
    }
  }
  const v = run.data.video;
  return `${v.durationSec}s video, ${run.data.spec.scenes.length} scenes, ${v.narrated ? 'narrated (SAPI)' : 'silent track (no TTS)'}, spec by ${specSource}${v.warnings.length ? `, warnings: ${v.warnings.join('; ')}` : ''}`;
}

export async function frameCheckStep(ctx, run) {
  const g = ctx.store.guard; const ep = run.episode; const dir = ctx.store.episodeDir(ep);
  const sheetRel = `${dir}/contact-sheet.jpg`;
  const makeSheet = async () => {
    const work = `tmp/sheet-${ep}`; fs.rmSync(g.resolve(work), { recursive: true, force: true });
    await makeContactSheet(g.resolve(run.data.video.file), run.data.video.scenes, g.resolve(work), path.join(g.mkdirp(work), 'sheet-out.jpg'), ctx.env, ctx.cfg.video.fontFile);
    g.copyIn(path.join(g.resolve(work), 'sheet-out.jpg'), sheetRel);
  };
  await makeSheet();
  const fc = { sheet: sheetRel, rounds: [], deterministicWarnings: run.data.video.warnings };
  run.data.frameCheck = fc;

  if (!(await ctx.router.canAnalyzeImages())) {
    Object.assign(fc, { status: 'skipped_manual', reason: 'No configured provider/model supports image input (Gemini key missing or OpenRouter vision model not set/confirmed).' });
    return `AI frame check SKIPPED (no vision model). Inspect ${sheetRel} manually before approving.`;
  }
  for (let round = 1; round <= ctx.cfg.video.maxFrameCheckRounds; round++) {
    let r;
    try {
      const img = { mimeType: 'image/jpeg', data: fs.readFileSync(g.resolve(sheetRel)).toString('base64') };
      r = (await ctx.router.analyzeImage({
        prompt: prompt('frame-check', { scenes: sceneTable(run.data.spec), maxChars: MAX_ON_SCREEN }), images: [img], schema: frameCheckSchema, temperature: 0.1,
      }));
      (run.log ??= []).push({ at: new Date().toISOString(), step: 'framecheck', provider: r.provider, model: r.model, tokens: r.usage?.totalTokens ?? null });
    } catch (e) {
      Object.assign(fc, { status: 'skipped_manual', reason: `Vision analysis failed: ${String(e.message).split('\n')[0]}` });
      return `AI frame check FAILED, not completed (${fc.reason}). Inspect ${sheetRel} manually.`;
    }
    const d = r.data;
    const issues = d.issues ?? [];
    fc.rounds.push({ round, provider: r.provider, model: r.model, verdict: d.verdict, issues });
    if (d.verdict === 'ok' || !issues.length) { fc.status = 'ai_checked'; fc.remainingIssues = []; return `AI frame check passed (${r.provider}/${r.model}, round ${round})`; }
    const { spec, applied } = applyPatches(run.data.spec, d.patches ?? [], ['text', 'bigText', 'fontScale']);
    fc.remainingIssues = issues;
    if (!applied.length) break;
    run.data.spec = spec;
    await renderEpisode(ctx, run); await makeSheet();
  }
  fc.status = 'ai_checked_with_remaining_issues';
  return `AI frame check finished with ${fc.remainingIssues.length} unresolved issue(s); they will be shown at approval`;
}

export async function captionStep(ctx, run) {
  const g = ctx.store.guard; const lines = run.data.script.lines.map((l) => l.text);
  const c = await ask(ctx, run, 'caption', {
    prompt: prompt('caption', { voice: ctx.cfg.channel.voice, topic: run.data.strategy.topic, lines: numbered(lines) }), schema: captionSchema, temperature: 0.6,
    check: (d) => (d.coverLineIndex >= lines.length ? `coverLineIndex must be < ${lines.length}` : null),
  });
  const tags = []; let total = 0;
  for (const t of c.tags.map((x) => x.replace(/^#/, '').trim()).filter(Boolean)) {
    if (tags.some((x) => x.toLowerCase() === t.toLowerCase()) || total + t.length + 1 > 450) continue;
    tags.push(t); total += t.length + 1;
  }
  let description = c.description.trim();
  if (!/#shorts/i.test(description)) description += '\n#Shorts';
  const caption = { title: c.title.slice(0, 100), description: description.slice(0, 4900), tags, pinnedComment: (c.pinnedComment ?? '').slice(0, 300), coverLineIndex: c.coverLineIndex };
  run.data.caption = caption;

  const sc = run.data.video.scenes[caption.coverLineIndex] ?? run.data.video.scenes[0];
  const work = `tmp/cover-${run.episode}`; g.mkdirp(work);
  const out = path.join(g.resolve(work), 'cover.jpg');
  await extractFrame(g.resolve(run.data.video.file), +((sc.start + sc.end) / 2).toFixed(2), out);
  const coverRel = `${ctx.store.episodeDir(run.episode)}/cover.jpg`;
  g.copyIn(out, coverRel);
  run.data.cover = coverRel;

  const map = ctx.store.contentMap.get().filter((m) => m.episode !== run.episode);
  ctx.store.contentMap.set([...map, { episode: run.episode, topic: run.data.strategy.topic, style: run.data.style, hook: run.data.strategy.hook, date: run.id, status: 'produced' }]);
  g.writeFile(`${ctx.store.episodeDir(run.episode)}/script.txt`, `${run.data.script.title}\n\n${lines.join('\n')}\n`);
  return `title: "${caption.title}", ${tags.length} tags, cover from line ${caption.coverLineIndex}`;
}

/** Owner edit request (free text) -> validated spec patches -> re-render. */
export async function applyEditRequest(ctx, run, request) {
  const spec = run.data.spec;
  const table = spec.scenes.map((s, i) => `${i}: ${s.narration} | ${s.text} | ${s.kind} | ${s.bigText || '-'}`).join('\n');
  const out = await ask(ctx, run, 'edit', { prompt: prompt('edit', { request: request.slice(0, 1500), scenes: table }), schema: editSchema, temperature: 0 });
  if (!out.understood || !out.patches.length) return { ok: false, note: out.note || 'I could not turn that into a concrete change.' };
  const { spec: next, applied, rejected } = applyPatches(spec, out.patches, ['narration', 'text', 'bigText', 'kind', 'fontScale']);
  if (!applied.length) return { ok: false, note: `None of the proposed changes were valid (${rejected.map((r) => r.why).join(', ')}).` };
  run.data.spec = next;
  let spoken = false;
  for (const p of applied) if (p.field === 'narration') { run.data.script.lines[p.sceneIndex].text = p.value; spoken = true; }
  await renderEpisode(ctx, run);
  run.data.edits = [...(run.data.edits ?? []), { at: new Date().toISOString(), request, applied }];
  if (spoken && run.data.factcheck) run.data.factcheck.editedAfterCheck = true;
  return { ok: true, note: `Applied ${applied.length} change(s)${rejected.length ? `, ${rejected.length} rejected` : ''}.${spoken ? ' Spoken text changed: it was NOT re-fact-checked.' : ''}` };
}

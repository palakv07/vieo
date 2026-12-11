#!/usr/bin/env node
// vieo CLI entry point.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createContext, runPipeline, runStep, getOrCreateRun, tick, STEP_NAMES, PLAN_UNTIL, approveEpisode } from './src/pipeline.mjs';
import { startDashboard } from './src/dashboard/server.mjs';
import { scheduleCommands, defaultScript } from './src/scheduler.mjs';
import { loginFlow, TOKEN_FILE } from './src/integrations/youtube.mjs';
import { ffmpegReport } from './src/video/ffmpeg.mjs';
import { findFont } from './src/video/ffmpeg.mjs';
import { listSapiVoices, resolveTtsProvider } from './src/video/tts.mjs';
import { factCheckScript } from './src/agents/writing.mjs';
import { AllProvidersFailedError } from './src/ai/errors.mjs';
import { sleep } from './src/util/text.mjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const flags = new Set(argv.filter((a) => a.startsWith('--')));
const pos = argv.filter((a) => !a.startsWith('--'));
const [cmd, ...rest] = pos;

const HELP = `vieo - short-video pipeline (Gemini + free OpenRouter models)

  node vieo.mjs doctor [--live]       check setup (add --live to make one tiny Gemini/OpenRouter call)
  node vieo.mjs models                list models your keys can use and verify your .env choices
  node vieo.mjs status                what is configured + latest run
  node vieo.mjs plan                  research -> strategy -> fact-checked script -> style (no video)
  node vieo.mjs run [--new]           full pipeline up to the approval gate (resumes if interrupted)
  node vieo.mjs step <name> [--accept]  re-run one step: ${STEP_NAMES.join(', ')}
  node vieo.mjs approve <eNN>         approve an episode without Telegram
  node vieo.mjs tick                  publish approved episodes, draft replies, run analytics
  node vieo.mjs watch                 long-running: poll Telegram every few seconds, tick every 30 min
  node vieo.mjs fact-check <file.txt> fact-check a script (one line per line) and print the report
  node vieo.mjs login                 YouTube OAuth sign-in
  node vieo.mjs telegram-id           find your Telegram chat id (message your bot first)
  node vieo.mjs dashboard             local dashboard at http://127.0.0.1:4777
  node vieo.mjs schedule [--apply]    Windows Task Scheduler jobs (prints commands unless --apply)

  Global: --dry-run   never upload, send messages or post comments`;

const mask = (v) => (v ? 'set' : 'not set');
const out = (s = '') => process.stdout.write(s + '\n');

async function main() {
  if (!cmd || cmd === 'help' || flags.has('--help')) return out(HELP);
  const ctx = createContext({ root: ROOT, dryRun: flags.has('--dry-run') ? true : undefined });
  if (ctx.dryRun) out('[dry-run] no uploads, messages or comments will be sent.');

  switch (cmd) {
    case 'doctor': return doctor(ctx);
    case 'models': return models(ctx);
    case 'status': return status(ctx);
    case 'plan': { const r = await runPipeline(ctx, { until: PLAN_UNTIL }); return summary(ctx, r); }
    case 'run': { const r = await runPipeline(ctx, { fresh: flags.has('--new') }); return summary(ctx, r); }
    case 'step': {
      const name = rest[0]; if (!name) throw new Error(`Usage: step <${STEP_NAMES.join('|')}>`);
      const run = getOrCreateRun(ctx); await runStep(ctx, run, name, { accept: flags.has('--accept') }); return summary(ctx, run);
    }
    case 'approve': {
      const ep = rest[0]; const run = ep && ctx.store.findRunByEpisode(ep);
      if (!run) throw new Error(`Unknown episode "${ep ?? ''}". Example: node vieo.mjs approve e01`);
      approveEpisode(run, 'cli'); ctx.store.saveRun(run); return out(`${ep} approved. Run "node vieo.mjs tick" to publish.`);
    }
    case 'tick': for (const l of await tick(ctx)) out('• ' + l); return;
    case 'watch': {
      out('Watching (Ctrl+C to stop). Polling Telegram; ticking every 30 minutes.');
      let last = 0;
      for (;;) { const n = Date.now(); const res = await tick(ctx).catch((e) => [`tick failed: ${e.message}`]); if (n - last > 0) res.filter((r) => r !== 'nothing to do').forEach((r) => out('• ' + r)); last = n; await sleep(Math.max(3, ctx.cfg.telegram.pollSeconds) * 1000); }
    }
    case 'fact-check': return factCheckCmd(ctx, rest[0]);
    case 'login': return login(ctx);
    case 'telegram-id': {
      if (!ctx.env.TELEGRAM_BOT_TOKEN) throw new Error('Set TELEGRAM_BOT_TOKEN in .env first, then message your bot once.');
      const r = await ctx.telegram.discoverChatId();
      return out(r ? `Chat id: ${r.chatId} (from ${r.from}). Put it in .env as TELEGRAM_CHAT_ID.` : 'No messages found. Send any message to your bot, then retry.');
    }
    case 'dashboard': { const s = await startDashboard(ctx); return out(`Dashboard: http://127.0.0.1:${s.address().port}  (Ctrl+C to stop)`); }
    case 'schedule': return schedule(ctx);
    default: out(`Unknown command "${cmd}".\n`); out(HELP); process.exitCode = 1;
  }
}

function summary(ctx, run) {
  out(`\nRun ${run.id} (${run.episode}): ${run.status}`);
  for (const [n, s] of Object.entries(run.steps)) out(`  ${s.status.padEnd(12)} ${n}${s.summary ? ' - ' + s.summary : ''}${s.error ? ' - ' + s.error.split('\n')[0] : ''}`);
  const u = ctx.router.getUsage(); if (Object.keys(u).length) out('\nAI usage: ' + Object.entries(u).map(([p, x]) => `${p}: ${x.calls} ok / ${x.failures} failed, ${x.totalTokens} tokens`).join(' | '));
  if (run.status === 'waiting_for_approval') out(`\nNext: approve with Telegram, or "node vieo.mjs approve ${run.episode}" then "node vieo.mjs tick".`);
}

function status(ctx) {
  const e = ctx.env;
  out('Configuration');
  out(`  Gemini key:      ${mask(e.GEMINI_API_KEY)}  model: ${ctx.router.config.gemini.model}`);
  out(`  OpenRouter key:  ${mask(e.OPENROUTER_API_KEY)}  models: ${ctx.router.config.openrouter.models.join(', ') || '(none)'}`);
  out(`  YouTube API key: ${mask(e.YOUTUBE_API_KEY)} | OAuth: ${ctx.youtube.canWrite ? 'authorised' : 'not authorised'}`);
  out(`  Telegram:        ${ctx.telegram.configured ? 'configured' : 'not configured (local approval)'}`);
  const id = ctx.store.listRuns().at(-1);
  if (id) summary(ctx, ctx.store.loadRun(id)); else out('\nNo runs yet.');
}

async function doctor(ctx) {
  const ok = (b) => (b ? 'OK  ' : 'FAIL'); const e = ctx.env; const c = ctx.router.config;
  out(`${ok(Number(process.versions.node.split('.')[0]) >= 20)} Node ${process.versions.node} (need >= 20)`);
  out(`${ok(fs.existsSync(path.join(ROOT, '.env')))} .env file present`);
  out(`${ok(e.GEMINI_API_KEY || (e.OPENROUTER_API_KEY && c.openrouter.models.length))} at least one AI provider configured (Gemini key: ${mask(e.GEMINI_API_KEY)}, OpenRouter key: ${mask(e.OPENROUTER_API_KEY)}, free models: ${c.openrouter.models.length})`);
  out(`     Vision (frame check) available: ${(await ctx.router.canAnalyzeImages()) ? 'yes' : 'no (manual contact-sheet review will be required)'}`);
  const rep = await ffmpegReport(e);
  for (const r of rep) out(`     ffmpeg via ${r.origin}: ${r.runs ? (r.missing.length ? 'unusable, missing ' + r.missing.join(', ') : 'usable') : 'not runnable'}`);
  out(`${ok(rep.some((r) => r.runs && !r.missing.length))} usable ffmpeg for rendering`);
  try { out(`OK   font: ${findFont(e, ctx.cfg.video.fontFile)}`); } catch (x) { out(`FAIL font: ${x.message}`); }
  const tts = resolveTtsProvider(ctx.cfg.video.tts);
  out(`     narration: ${tts}${tts === 'sapi' ? ` (voices: ${(await listSapiVoices()).join(', ') || 'none found'})` : ' (silent videos; set video.tts on Windows to enable SAPI voices)'}`);
  try { await import('playwright'); out('OK   playwright installed (browser research available; needs Google Chrome)'); } catch { out('     playwright not installed (optional; only for research.mode "browser")'); }
  out(`     YouTube API key ${mask(e.YOUTUBE_API_KEY)}, OAuth ${ctx.youtube.canWrite ? 'authorised' : 'not authorised'}, Telegram ${ctx.telegram.configured ? 'configured' : 'not configured'}`);
  if (flags.has('--live')) {
    out('\nLive check (uses a few tokens of free quota):');
    try { const r = await ctx.router.generateText({ prompt: 'Reply with the single word: OK', maxOutputTokens: 20 }); out(`OK   ${r.provider}/${r.model} answered: ${r.text.trim().slice(0, 40)}`); }
    catch (x) { out(`FAIL ${x.message}`); process.exitCode = 1; }
    for (const [name, p] of Object.entries(ctx.router.providers)) {
      if (name === ctx.router.config.primary || !p.isConfigured()) continue;
      try { const saved = ctx.router.config; const r = await p.complete({ model: p.modelsFor('text')[0], prompt: 'Reply with the single word: OK', maxOutputTokens: 20 }); out(`OK   fallback ${name}/${r.model} answered: ${r.text.trim().slice(0, 40)}`); }
      catch (x) { out(`FAIL fallback ${name}: ${x.message}`); process.exitCode = 1; }
    }
  }
}

async function models(ctx) {
  const { gemini, openrouter } = ctx.router.providers;
  if (gemini.isConfigured() || gemini.apiKey) {
    try { const list = await gemini.listModels(); out(`Gemini models available to your key (${list.length}):`); list.filter((m) => /gemini/.test(m.id)).forEach((m) => out(`  ${m.id}${m.id === gemini.model ? '   <- configured' : ''}`)); if (!list.some((m) => m.id === gemini.model)) out(`  WARNING: configured GEMINI_MODEL "${gemini.model}" is not in this list.`); }
    catch (e) { out(`Gemini: ${e.message}`); }
  } else out('Gemini: GEMINI_API_KEY not set.');
  try {
    const free = await openrouter.listFreeModels();
    out(`\nOpenRouter free models (${free.length}; json = supports JSON mode, img = accepts images):`);
    free.forEach((m) => out(`  ${m.id}  ctx=${m.contextLength ?? '?'} ${m.json ? 'json ' : ''}${m.images ? 'img' : ''}`));
    for (const id of [...openrouter.models, openrouter.visionModel].filter(Boolean)) out(`${free.some((m) => m.id === id) ? 'OK  ' : 'FAIL'} configured model ${id} ${free.some((m) => m.id === id) ? 'is listed as free' : 'is NOT in the current free list'}`);
  } catch (e) { out(`OpenRouter: ${e.message}`); }
  out('\nFree tiers, model names and quotas change. Verify current limits on each provider\'s site.');
}

async function factCheckCmd(ctx, file) {
  if (!file) throw new Error('Usage: node vieo.mjs fact-check <file.txt>  (one script line per line)');
  const lines = fs.readFileSync(path.resolve(file), 'utf8').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const r = await factCheckScript(ctx, { log: [] }, { lines, sources: [] });
  out(`Fact check ${r.passed ? 'PASSED' : 'FOUND MAJOR PROBLEMS'}: ${JSON.stringify(r.counts)}`);
  for (const x of r.results) { out(`\n[${x.verdict}/${x.severity}] line ${x.lineIndex}: ${x.claim}`); x.evidence.forEach((e) => out(`   ${e.url}\n   "${e.quote}"`)); if (x.correction) out(`   suggested: ${x.correction}`); if (x.notes) out(`   note: ${x.notes}`); }
  if (r.retrievalErrors.length) out(`\n${r.retrievalErrors.length} retrieval problem(s), e.g. ${r.retrievalErrors[0]}`);
}

async function login(ctx) {
  const { YOUTUBE_CLIENT_ID: id, YOUTUBE_CLIENT_SECRET: secret } = ctx.env;
  if (!id || !secret) throw new Error('Set YOUTUBE_CLIENT_ID and YOUTUBE_CLIENT_SECRET in .env first (see README: YouTube setup).');
  const openUrl = (u) => { if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', u.replace(/&/g, '^&')], { stdio: 'ignore', detached: true }).unref(); };
  const t = await loginFlow({ clientId: id, clientSecret: secret, fetchImpl: ctx.fetchImpl, openUrl, logger: ctx.logger });
  ctx.guard.writeJson(TOKEN_FILE, t);
  out(`Signed in. Refresh token saved to ${TOKEN_FILE} (git-ignored).`);
}

function schedule(ctx) {
  const cmds = scheduleCommands({ script: defaultScript(ROOT), cwd: ROOT });
  if (process.platform !== 'win32' || !flags.has('--apply')) {
    out(process.platform === 'win32' ? 'Run with --apply to create these tasks, or paste them yourself:\n' : 'Task Scheduler is Windows-only. On Windows these commands would be run:\n');
    cmds.forEach((c) => out(`schtasks ${c.args.map((a) => (/\s/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ')}`));
    return;
  }
  for (const c of cmds) { const r = spawnSync('schtasks', c.args, { encoding: 'utf8' }); out(`${r.status === 0 ? 'created' : 'FAILED'} ${c.name}${r.status === 0 ? '' : ': ' + (r.stderr || r.stdout)}`); }
  out('The PC must be on (or able to wake) at run time. Remove tasks with: schtasks /Delete /TN vieo-daily-run /F');
}

main().catch((e) => {
  if (e instanceof AllProvidersFailedError) { process.stderr.write(`\nError: ${e.message}\n${e.quotaExhausted ? '\nFree quota appears to be exhausted on every provider. Wait for the quota to reset (no paid model will be used) or add another free provider/model in .env.\n' : ''}`); }
  else process.stderr.write(`\nError: ${e.message}\n`);
  process.exitCode = 1;
});

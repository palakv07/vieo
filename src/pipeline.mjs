// Pipeline runner: ordered steps, per-step state, resume, review gates.
import fs from 'node:fs';
import { createRouter } from './ai/router.mjs';
import { createLogger } from './ai/logger.mjs';
import { loadEnvFile } from './ai/config.mjs';
import { createFsGuard } from './safety/fs-guard.mjs';
import { createStore } from './store.mjs';
import { loadProjectConfig } from './project-config.mjs';
import { Telegram } from './integrations/telegram.mjs';
import { YouTube, loadRefreshToken } from './integrations/youtube.mjs';
import { researchStep, hooksStep, strategyStep } from './agents/discovery.mjs';
import { scriptStep, factcheckStep, styleStep, NeedsReviewError } from './agents/writing.mjs';
import { videoStep, frameCheckStep, captionStep, applyEditRequest } from './agents/production.mjs';
import { approvalStep, publishStep, approveEpisode, approvalSummary } from './agents/delivery.mjs';
import { replyStep, analyticsStep } from './agents/feedback.mjs';
import { todayId } from './util/text.mjs';
import { approvalKeyboard } from './integrations/telegram.mjs';

export const STEPS = [
  ['research', researchStep], ['hooks', hooksStep], ['strategy', strategyStep], ['script', scriptStep], ['factcheck', factcheckStep],
  ['style', styleStep], ['video', videoStep], ['framecheck', frameCheckStep], ['caption', captionStep], ['approval', approvalStep], ['publish', publishStep],
];
export const STEP_NAMES = STEPS.map(([n]) => n);
export const PLAN_UNTIL = 'style';

export function createContext({ root = process.cwd(), env = process.env, dryRun, fetchImpl = fetch, logger, router } = {}) {
  loadEnvFile(`${root}/.env`, env);
  const dry = dryRun ?? /^(1|true|yes)$/i.test(env.DRY_RUN ?? '');
  const log = logger ?? createLogger();
  const guard = createFsGuard({ root });
  const store = createStore(guard);
  const cfg = loadProjectConfig(`${root}/vieo.config.json`);
  const ctx = {
    root, env, cfg, store, guard, fetchImpl, logger: log, dryRun: dry,
    router: router ?? createRouter({ env, fetchImpl, logger: log }),
  };
  ctx.telegram = new Telegram({ token: env.TELEGRAM_BOT_TOKEN, chatId: env.TELEGRAM_CHAT_ID, fetchImpl, dryRun: dry, logger: log });
  ctx.youtube = new YouTube({ clientId: env.YOUTUBE_CLIENT_ID, clientSecret: env.YOUTUBE_CLIENT_SECRET, refreshToken: loadRefreshToken(env, guard), apiKey: env.YOUTUBE_API_KEY, fetchImpl, dryRun: dry, logger: log });
  return ctx;
}

function newRun(ctx, id) {
  return { id, episode: ctx.store.nextEpisodeId(), status: 'running', createdAt: new Date().toISOString(), dryRun: ctx.dryRun, steps: Object.fromEntries(STEP_NAMES.map((n) => [n, { status: 'pending' }])), data: {}, log: [] };
}

export function getOrCreateRun(ctx, { id = todayId(), fresh = false } = {}) {
  if (fresh) { let n = 2, rid = id; while (ctx.store.loadRun(rid)) rid = `${id}-${n++}`; return ctx.store.saveRun(newRun(ctx, rid)); }
  return ctx.store.loadRun(id) ?? ctx.store.saveRun(newRun(ctx, id));
}

export async function runStep(ctx, run, name, opts = {}) {
  const fn = STEPS.find(([n]) => n === name)?.[1];
  if (!fn) throw new Error(`Unknown step "${name}". Steps: ${STEP_NAMES.join(', ')}`);
  const st = (run.steps[name] ??= { status: 'pending' });
  Object.assign(st, { status: 'running', startedAt: new Date().toISOString(), error: undefined });
  ctx.store.saveRun(run);
  ctx.logger.info(`▶ ${name}`);
  try {
    const summary = await fn(ctx, run, opts);
    st.status = name === 'approval' ? 'waiting' : 'done'; st.summary = summary; st.finishedAt = new Date().toISOString();
    ctx.logger.info(`✔ ${name}: ${summary}`);
  } catch (e) {
    st.status = e instanceof NeedsReviewError ? 'needs_review' : 'failed'; st.error = e.message; st.finishedAt = new Date().toISOString();
    run.status = st.status;
    ctx.store.saveRun(run);
    throw e;
  }
  ctx.store.saveRun(run);
  return st;
}

/** Run steps in order (skipping completed ones unless force). Stops at the approval gate. */
export async function runPipeline(ctx, { until = 'approval', force = false, fresh = false, id } = {}) {
  const run = getOrCreateRun(ctx, { fresh, id });
  if (run.steps.publish?.status === 'done') { ctx.logger.info(`Run ${run.id} is already complete.`); return run; }
  run.status = 'running';
  for (const [name] of STEPS) {
    if (name === 'publish') break; // publishing happens in `tick` after approval
    const st = run.steps[name];
    if (!force && st?.status === 'done') continue;
    if (name === 'approval' && st?.status === 'waiting' && !force) { run.status = 'waiting_for_approval'; break; }
    await runStep(ctx, run, name);
    if (name === until) break;
  }
  run.status = run.steps.approval?.status === 'waiting' ? 'waiting_for_approval' : until === 'approval' ? 'done' : 'planned';
  ctx.store.saveRun(run);
  return run;
}

// ---------- tick: telegram, publish, replies, analytics ---------------------------------------

async function processTelegram(ctx, results) {
  if (!ctx.telegram.configured || ctx.dryRun) return;
  const stateFile = 'data/telegram-state.json';
  const state = ctx.guard.exists(stateFile) ? ctx.guard.readJson(stateFile) : { offset: undefined, awaiting: null };
  const { updates, nextOffset } = await ctx.telegram.poll(state.offset);
  for (const u of updates) {
    if (u.callback_query) {
      const [action, ep] = (u.callback_query.data ?? '').split(':');
      const run = ctx.store.findRunByEpisode(ep);
      if (!run || !['ok', 'edit'].includes(action)) { await ctx.telegram.answerCallback(u.callback_query.id, 'Unknown episode'); continue; }
      if (action === 'ok') { approveEpisode(run, 'telegram'); ctx.store.saveRun(run); await ctx.telegram.answerCallback(u.callback_query.id, 'Approved'); await ctx.telegram.sendMessage(`✅ ${ep} approved. It will be uploaded on the next tick.`); results.push(`${ep} approved via Telegram`); }
      else { state.awaiting = ep; await ctx.telegram.answerCallback(u.callback_query.id, 'Send your edit'); await ctx.telegram.sendMessage(`✏️ What should change in ${ep}? Reply with a short instruction (for example: "shorten scene 3 text" or "change line 5 to say ...").`); }
    } else if (u.message?.text && state.awaiting && !u.message.text.startsWith('/')) {
      const run = ctx.store.findRunByEpisode(state.awaiting); state.awaiting = null;
      if (!run) continue;
      try {
        const r = await applyEditRequest(ctx, run, u.message.text);
        ctx.store.saveRun(run);
        await ctx.telegram.sendMessage(r.ok ? `Edit applied. ${r.note}` : `Could not apply that edit: ${r.note}`);
        if (r.ok) { run.data.approval = { ...run.data.approval, status: 'pending' }; ctx.store.saveRun(run); await ctx.telegram.sendVideo(ctx.guard.resolve(run.data.video.file), approvalSummary(run), approvalKeyboard(run.episode)); }
        results.push(`${run.episode} edit ${r.ok ? 'applied' : 'rejected'}`);
      } catch (e) { await ctx.telegram.sendMessage(`Edit failed: ${e.message.split('\n')[0]}`); results.push(`${run.episode} edit failed: ${e.message.split('\n')[0]}`); }
    }
  }
  ctx.guard.writeJson(stateFile, { ...state, offset: nextOffset });
}

export async function tick(ctx) {
  const results = []; const safe = async (label, fn) => { try { await fn(); } catch (e) { ctx.logger.error(`${label}: ${e.message}`); results.push(`${label} FAILED: ${e.message.split('\n')[0]}`); } };
  await safe('telegram', () => processTelegram(ctx, results));
  const runs = ctx.store.listRuns().map((id) => ctx.store.loadRun(id)).filter(Boolean);
  for (const run of runs) {
    if (run.data.approval?.status === 'approved' && !['published', 'dry_run', 'manual'].includes(run.data.publish?.status)) {
      await safe(`publish ${run.episode}`, async () => { const st = await runStep(ctx, run, 'publish'); results.push(`${run.episode}: ${st.summary}`); });
    }
  }
  const pseudo = { log: [] };
  for (const p of ctx.store.posted.get().filter((x) => x.videoId && x.videoId !== 'DRYRUN')) {
    if (!ctx.youtube.canWrite) break;
    if (Date.now() - Date.parse(p.publishedAt) < 14 * 864e5) await safe(`replies ${p.episode}`, async () => results.push(`${p.episode} replies: ${await replyStep(ctx, pseudo, p)}`));
    if (!p.evaluation) await safe(`analytics ${p.episode}`, async () => results.push(`analytics ${await analyticsStep(ctx, pseudo, p)}`));
  }
  if (!results.length) results.push('nothing to do');
  return results;
}

export { approveEpisode };

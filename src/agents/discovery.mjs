// Stages 1-3: research (real data), hook extraction, topic strategy.
import { discoverOutliers } from '../research/outliers.mjs';
import { prompt, ask, bullets } from './common.mjs';
import { hooksSchema, strategySchema } from './schemas.mjs';
import { jaccard } from '../util/text.mjs';

export async function researchStep(ctx, run) {
  const { outliers, discoveredChannels, errors, modesTried } = await discoverOutliers({
    research: ctx.cfg.research, env: ctx.env, store: ctx.store, fetchImpl: ctx.fetchImpl, logger: ctx.logger,
  });
  run.data.outliers = outliers;
  run.data.researchErrors = errors;
  if (discoveredChannels.length) {
    const known = ctx.store.discoveredChannels.get();
    const ids = new Set(known.map((c) => c.channelId));
    ctx.store.discoveredChannels.set([...known, ...discoveredChannels.filter((c) => !ids.has(c.channelId)).map((c) => ({ ...c, keep: true }))]);
  }
  if (!outliers.length) {
    const why = errors.length ? errors.join(' | ') : 'no research source is configured';
    ctx.logger.warn(`No outliers found (${why}). Continuing: the strategy step will rely on your lessons, content map and niche. ` +
      'To supply outliers, set YOUTUBE_API_KEY, install Playwright, or add data/manual-outliers.json.');
  }
  return `${outliers.length} outliers via [${modesTried.join(', ') || 'none'}]${errors.length ? `, ${errors.length} warning(s)` : ''}`;
}

const fmtOutlier = (o) => `- id=${o.videoId ?? o.url} | "${o.title}" | ${o.channel} | ${o.views} views | ${o.ratio ?? '?'}x channel median`;

export async function hooksStep(ctx, run) {
  const outliers = run.data.outliers ?? [];
  if (!outliers.length) { run.data.newHooks = []; return 'skipped (no outliers to learn from)'; }
  const out = await ask(ctx, run, 'hooks', {
    prompt: prompt('hooks', { niche: ctx.cfg.channel.niche, outliers: outliers.map(fmtOutlier).join('\n'), max: 8 }),
    schema: hooksSchema, temperature: 0.4,
  });
  // Keep only hooks that point at a real outlier we actually fetched.
  const valid = new Set(outliers.flatMap((o) => [o.videoId, o.url].filter(Boolean)));
  const bank = ctx.store.hookBank.get();
  const fresh = out.hooks.filter((h) => valid.has(h.sourceVideoId)).map((h, i) => ({
    id: `h${bank.length + i + 1}`, ...h, addedAt: new Date().toISOString(),
    sourceUrl: outliers.find((o) => o.videoId === h.sourceVideoId || o.url === h.sourceVideoId)?.url,
  }));
  const dropped = out.hooks.length - fresh.length;
  ctx.store.hookBank.set([...bank, ...fresh]);
  run.data.newHooks = fresh;
  return `${fresh.length} hooks saved${dropped ? `, ${dropped} dropped (did not reference a real outlier)` : ''}`;
}

export async function strategyStep(ctx, run) {
  const made = ctx.store.contentMap.get();
  const lessons = ctx.store.lessons.get();
  const remix = ctx.store.remixQueue.get().filter((r) => !r.used);
  const hooks = ctx.store.hookBank.get().slice(-40);
  const args = (extra = '') => ({
    prompt: prompt('strategy', {
      channelName: ctx.cfg.channel.name, niche: ctx.cfg.channel.niche, audience: ctx.cfg.channel.audience,
      made: bullets(made.map((m) => m.topic)), lessons: bullets(lessons.map((l) => l.rule)),
      remix: bullets(remix.map((r) => `${r.topic}: ${r.hook}`)),
      outliers: (run.data.outliers ?? []).map(fmtOutlier).join('\n') || '(no research data this run)',
      hooks: hooks.map((h) => `${h.id}: [${h.pattern}] ${h.hook}`).join('\n') || '(none yet)',
    }) + extra,
    schema: strategySchema, temperature: 0.7,
  });
  let pick = await ask(ctx, run, 'strategy', args());
  const dup = (p) => made.find((m) => jaccard(m.topic, p.topic) >= 0.7);
  if (dup(pick)) {
    const d = dup(pick);
    pick = await ask(ctx, run, 'strategy', args(`\n\nYour previous choice "${pick.topic}" is too close to the already-made topic "${d.topic}". Choose a clearly different topic.`));
    if (dup(pick)) throw new Error(`Strategy kept proposing an already-made topic ("${pick.topic}"). Add new niche ideas to research.searches or edit data/content-map.json.`);
  }
  if (pick.hookId && !hooks.some((h) => h.id === pick.hookId)) pick.hookId = '';
  run.data.strategy = { ...pick, hook: hooks.find((h) => h.id === pick.hookId)?.hook ?? '' };
  return `topic: ${pick.topic}`;
}

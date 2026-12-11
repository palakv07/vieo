// Stages 12-14: comment replies, 3-day analytics, lesson (flop) / remix (hit).
import { prompt, ask, bullets } from './common.mjs';
import { replySchema, lessonSchema, remixSchema } from './schemas.mjs';
import { median } from '../util/text.mjs';

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Keyword replies are built by code (the AI never writes or alters the link). */
export function keywordReply(text, { keyword, guideLink }) {
  if (!keyword || !guideLink) return null;
  return new RegExp(`(^|\\W)${escapeRe(keyword)}(\\W|$)`, 'i').test(text) ? `Thanks for commenting! Here is the guide: ${guideLink}` : null;
}

export async function replyStep(ctx, run, posted) {
  if (!ctx.youtube?.canWrite) return 'skipped (YouTube not authorised)';
  const seen = new Set(ctx.store.replyDrafts.get().map((d) => d.commentId));
  const comments = (await ctx.youtube.listComments(posted.videoId, 50)).filter((c) => !seen.has(c.id) && c.replies === 0);
  const todo = comments.slice(0, ctx.cfg.reply.maxPerTick);
  if (!todo.length) return 'no new comments';
  const kw = []; const rest = [];
  for (const c of todo) { const r = keywordReply(c.text, ctx.cfg.reply); (r ? kw : rest).push({ c, r }); }
  const drafts = kw.map(({ c, r }) => ({ commentId: c.id, videoId: posted.videoId, author: c.author, comment: c.text, reply: r, kind: 'keyword' }));
  if (rest.length) {
    const out = await ask(ctx, run, 'reply', { prompt: prompt('reply', { voice: ctx.cfg.reply.voice || ctx.cfg.channel.voice, topic: posted.topic, comments: rest.map(({ c }) => `${c.id} | ${c.author} | ${c.text.replace(/\s+/g, ' ').slice(0, 300)}`).join('\n') }), schema: replySchema, temperature: 0.7 });
    const byId = new Map(rest.map(({ c }) => [c.id, c]));
    for (const r of out.replies) {
      const c = byId.get(r.commentId); if (!c) continue;
      if (r.action === 'reply' && r.text?.trim() && !/https?:\/\//i.test(r.text)) drafts.push({ commentId: c.id, videoId: posted.videoId, author: c.author, comment: c.text, reply: r.text.trim().slice(0, 220), kind: 'ai' });
    }
  }
  let posts = 0;
  for (const d of drafts) {
    d.status = 'drafted';
    if (ctx.cfg.reply.autoPost && !ctx.dryRun) { await ctx.youtube.replyTo(d.commentId, d.reply); d.status = 'posted'; posts++; }
  }
  ctx.store.replyDrafts.set([...ctx.store.replyDrafts.get(), ...drafts.map((d) => ({ ...d, at: new Date().toISOString() }))]);
  return `${drafts.length} repl${drafts.length === 1 ? 'y' : 'ies'} ${ctx.cfg.reply.autoPost && !ctx.dryRun ? `posted (${posts})` : 'drafted in data/reply-drafts.json'}`;
}

export function classify(views, normal, { hitMultiplier, flopMultiplier }) {
  if (!(normal > 0)) return { ratio: null, outcome: 'unknown' };
  const ratio = views / normal;
  return { ratio: +ratio.toFixed(2), outcome: ratio >= hitMultiplier ? 'hit' : ratio <= flopMultiplier ? 'flop' : 'normal' };
}

export async function analyticsStep(ctx, run, posted) {
  const a = ctx.cfg.analytics;
  const ageDays = (Date.now() - Date.parse(posted.scheduledFor ?? posted.publishedAt)) / 864e5;
  if (ageDays < a.evaluateAfterDays) return `too early (${ageDays.toFixed(1)}d of ${a.evaluateAfterDays}d)`;
  const start = new Date(Date.parse(posted.scheduledFor ?? posted.publishedAt)).toISOString().slice(0, 10);
  const end = new Date().toISOString().slice(0, 10);
  const rich = await ctx.youtube.analytics(posted.videoId, start, end);
  const [pub] = await ctx.youtube.videoStats([posted.videoId]);
  const metrics = rich ?? { views: pub?.views ?? 0, likes: pub?.likes ?? 0 };
  const history = ctx.store.posted.get().filter((p) => p.evaluation?.metrics?.views != null && p.videoId !== posted.videoId).map((p) => p.evaluation.metrics.views);
  let normal = history.length >= 3 ? median(history) : median(await ctx.youtube.recentUploadViews(20));
  const { ratio, outcome } = classify(metrics.views, normal, a);
  const evaluation = { evaluatedAt: new Date().toISOString(), metrics, normal: Math.round(normal), ratio, outcome, source: rich ? 'analytics-api' : 'public-statistics' };
  const vars = { topic: posted.topic, hook: posted.hook || '(none)', lines: bullets(posted.script ?? []), days: a.evaluateAfterDays, metrics: JSON.stringify(metrics), normal: Math.round(normal) };
  if (outcome === 'flop') {
    const existing = ctx.store.lessons.get();
    const l = await ask(ctx, run, 'lesson', { prompt: prompt('lesson', { ...vars, style: posted.style, existing: bullets(existing.map((x) => x.rule)) }), schema: lessonSchema, temperature: 0.3 });
    ctx.store.lessons.set([...existing, { rule: l.rule, hypothesis: l.hypothesis, episode: posted.episode, ratio, at: evaluation.evaluatedAt }]);
    evaluation.lesson = l.rule;
  } else if (outcome === 'hit') {
    const r = await ask(ctx, run, 'remix', { prompt: prompt('remix', vars), schema: remixSchema, temperature: 0.8 });
    ctx.store.remixQueue.set([...ctx.store.remixQueue.get(), ...r.hooks.map((h) => ({ topic: posted.topic, hook: h.hook, angle: h.angle, fromEpisode: posted.episode, used: false }))]);
    evaluation.remix = r.hooks.map((h) => h.hook);
  }
  ctx.store.posted.set(ctx.store.posted.get().map((p) => (p.videoId === posted.videoId ? { ...p, evaluation } : p)));
  return `${posted.episode}: ${outcome} (${metrics.views} views, ${ratio ?? '?'}x normal ${Math.round(normal)}, ${evaluation.source})`;
}

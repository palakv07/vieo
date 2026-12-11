// Stages 10-11: approval (Telegram or local file) and publish (YouTube, with manual-upload package).
import fs from 'node:fs';
import path from 'node:path';
import { approvalKeyboard } from '../integrations/telegram.mjs';
import { nextPublishAt } from '../integrations/youtube.mjs';

export function approvalSummary(run) {
  const d = run.data; const fc = d.factcheck; const f = d.frameCheck;
  const lines = [`Episode ${run.episode}: ${d.caption?.title ?? d.strategy?.topic}`, `Duration: ${d.video?.durationSec}s | style: ${d.style}`, ''];
  if (fc) {
    const c = fc.counts ?? {};
    lines.push(`Fact check: ${fc.status} - ${c.supported ?? 0} supported, ${c.contradicted ?? 0} contradicted, ${c.unsupported ?? 0} unsupported, ${c.unverified ?? 0} unverified.`);
    if (fc.editedAfterCheck) lines.push('WARNING: spoken text was edited after the fact check and has not been re-checked.');
    for (const r of (fc.results ?? []).filter((x) => x.verdict !== 'supported').slice(0, 4)) lines.push(`  - [${r.verdict}] ${r.claim.slice(0, 110)}`);
  }
  if (f) lines.push(f.status === 'skipped_manual' ? `Frame check: NOT done by AI (${f.reason}). Please review the contact sheet.` : `Frame check: ${f.status}${f.remainingIssues?.length ? `, ${f.remainingIssues.length} unresolved issue(s)` : ''}.`);
  if (d.video?.warnings?.length) lines.push(`Render warnings: ${d.video.warnings.join('; ')}`);
  return lines.join('\n');
}

export async function approvalStep(ctx, run) {
  const g = ctx.store.guard; const ep = run.episode; const dir = ctx.store.episodeDir(ep);
  const summary = approvalSummary(run);
  g.writeFile(`data/approvals/${ep}.txt`, `${summary}\n\nVideo: ${g.resolve(run.data.video.file)}\nContact sheet: ${g.resolve(`${dir}/contact-sheet.jpg`)}\n\nTo approve:  node vieo.mjs approve ${ep}\n`);
  run.data.approval = { status: 'pending', channel: 'local', requestedAt: new Date().toISOString() };
  if (ctx.telegram?.configured) {
    await ctx.telegram.sendVideo(g.resolve(run.data.video.file), summary, approvalKeyboard(ep));
    if (run.data.frameCheck?.status !== 'ai_checked') await ctx.telegram.sendPhoto(g.resolve(`${dir}/contact-sheet.jpg`), `Contact sheet for ${ep} (scene numbers top-left)`);
    run.data.approval.channel = ctx.dryRun ? 'telegram(dry-run)' : 'telegram';
  }
  return `waiting for approval via ${run.data.approval.channel}; local note: data/approvals/${ep}.txt`;
}

export function approveEpisode(run, by = 'local') {
  run.data.approval = { ...(run.data.approval ?? {}), status: 'approved', approvedAt: new Date().toISOString(), by };
}

export function writeUploadPackage(ctx, run) {
  const g = ctx.store.guard; const dir = `${ctx.store.episodeDir(run.episode)}/upload-package`;
  g.mkdirp(dir);
  g.copyIn(g.resolve(run.data.video.file), `${dir}/video.mp4`);
  if (run.data.cover) g.copyIn(g.resolve(run.data.cover), `${dir}/cover.jpg`);
  const c = run.data.caption;
  g.writeFile(`${dir}/metadata.txt`, `TITLE\n${c.title}\n\nDESCRIPTION\n${c.description}\n\nTAGS\n${c.tags.join(', ')}\n\nPINNED COMMENT (pin it manually in YouTube Studio; the API cannot pin)\n${c.pinnedComment}\n`);
  return g.resolve(dir);
}

export async function publishStep(ctx, run) {
  if (run.data.approval?.status !== 'approved') throw new Error(`Episode ${run.episode} is not approved yet.`);
  const c = run.data.caption; const g = ctx.store.guard; const pub = ctx.cfg.publish;
  const pkg = writeUploadPackage(ctx, run);
  const publishAt = pub.privacy === 'scheduled' ? nextPublishAt(pub.postTime, pub.utcOffset) : undefined;
  if (!ctx.youtube?.canWrite && !ctx.dryRun) {
    run.data.publish = { status: 'manual', package: pkg, note: 'YouTube is not authorised; upload manually from the package folder.' };
    return `YouTube not configured. Manual upload package ready: ${pkg}`;
  }
  const r = await ctx.youtube.uploadVideo({ file: g.resolve(run.data.video.file), title: c.title, description: c.description, tags: c.tags, categoryId: pub.categoryId, language: pub.language, madeForKids: pub.madeForKids, privacy: pub.privacy, publishAt });
  if (r.dryRun) { run.data.publish = { status: 'dry_run', package: pkg, publishAt }; return `[dry-run] would upload and schedule for ${publishAt ?? pub.privacy}; package: ${pkg}`; }
  const extras = [];
  try { if (run.data.cover) await ctx.youtube.setThumbnail(r.id, g.resolve(run.data.cover)); } catch (e) { extras.push(`thumbnail not set (${e.message.split('\n')[0]})`); }
  try { if (c.pinnedComment) await ctx.youtube.postComment(r.id, c.pinnedComment); extras.push('first comment posted (pin it manually in Studio)'); } catch (e) { extras.push(`comment not posted (${e.message.split('\n')[0]})`); }
  const url = `https://www.youtube.com/shorts/${r.id}`;
  run.data.publish = { status: 'published', videoId: r.id, url, publishAt: r.publishAt ?? publishAt, privacyStatus: r.privacyStatus, extras, package: pkg };
  ctx.store.posted.set([...ctx.store.posted.get(), { episode: run.episode, videoId: r.id, url, topic: run.data.strategy.topic, hook: run.data.strategy.hook, style: run.data.style, title: c.title, script: run.data.script.lines.map((l) => l.text), publishedAt: new Date().toISOString(), scheduledFor: r.publishAt ?? publishAt }]);
  ctx.store.contentMap.set(ctx.store.contentMap.get().map((m) => (m.episode === run.episode ? { ...m, status: 'published' } : m)));
  const lock = r.privacyStatus === 'private' && !r.publishAt ? ' NOTE: unverified API projects are locked to private; switch it to public/scheduled in YouTube Studio.' : '';
  return `uploaded ${url} (${r.privacyStatus}${r.publishAt ? `, goes public ${r.publishAt}` : ''}).${lock} ${extras.join('; ')}`;
}

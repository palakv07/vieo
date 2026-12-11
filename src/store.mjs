// JSON state store. All persistence goes through the FsGuard (approved directories only).
import { todayId } from './util/text.mjs';

export function createStore(guard) {
  const J = (rel, fb) => guard.readJson(rel, fb);
  const W = (rel, v) => guard.writeJson(rel, v);
  return {
    guard,
    hookBank: { get: () => J('data/hook-bank.json', []), set: (v) => W('data/hook-bank.json', v) },
    contentMap: { get: () => J('data/content-map.json', []), set: (v) => W('data/content-map.json', v) },
    lessons: { get: () => J('data/lessons.json', []), set: (v) => W('data/lessons.json', v) },
    posted: { get: () => J('data/posted.json', []), set: (v) => W('data/posted.json', v) },
    replyDrafts: { get: () => J('data/reply-drafts.json', []), set: (v) => W('data/reply-drafts.json', v) },
    remixQueue: { get: () => J('data/remix-queue.json', []), set: (v) => W('data/remix-queue.json', v) },
    discoveredChannels: { get: () => J('data/discovered-channels.json', []), set: (v) => W('data/discovered-channels.json', v) },
    usage: { get: () => J('data/usage.json', {}), set: (v) => W('data/usage.json', v) },

    runPath: (id) => `data/runs/${id}.json`,
    loadRun(id = todayId()) { return guard.exists(`data/runs/${id}.json`) ? J(`data/runs/${id}.json`) : null; },
    saveRun(run) { run.updatedAt = new Date().toISOString(); W(`data/runs/${run.id}.json`, run); return run; },
    listRuns() { return guard.list('data/runs').filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, '')).sort(); },
    findRunByEpisode(ep) { for (const id of this.listRuns().reverse()) { const r = this.loadRun(id); if (r?.episode === ep) return r; } return null; },
    nextEpisodeId() {
      const used = [...this.contentMap.get().map((c) => c.episode), ...this.posted.get().map((p) => p.episode),
        ...this.listRuns().map((id) => this.loadRun(id)?.episode)].filter(Boolean);
      const max = used.map((e) => Number(String(e).replace(/\D/g, ''))).filter(Number.isFinite).reduce((a, b) => Math.max(a, b), 0);
      return `e${String(max + 1).padStart(2, '0')}`;
    },
    episodeDir: (ep) => `data/episodes/${ep}`,
  };
}

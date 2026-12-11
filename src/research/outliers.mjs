// Outlier discovery: find short videos whose views are >= N x their channel's normal.
// Three data sources, none of which involve an AI model (so nothing here can be hallucinated):
//   api     - YouTube Data API v3 (free daily quota)
//   browser - Playwright driving the locally installed Chrome (optional dependency)
//   manual  - user-supplied list in config / data/manual-outliers.json
import { median, parseCount } from '../util/text.mjs';

const YT = 'https://www.googleapis.com/youtube/v3';

async function yt(path, params, { apiKey, fetchImpl = fetch }) {
  const url = `${YT}/${path}?${new URLSearchParams({ ...params, key: apiKey })}`;
  const res = await fetchImpl(url);
  const j = await res.json().catch(() => ({}));
  if (!res.ok) {
    const reason = j?.error?.errors?.[0]?.reason || '';
    const hint = reason === 'quotaExceeded' ? ' (daily YouTube API quota exhausted; resets at midnight Pacific time)' : '';
    throw new Error(`YouTube API ${path} failed: HTTP ${res.status} ${j?.error?.message ?? ''}${hint}`.replace(apiKey, '[REDACTED]'));
  }
  return j;
}

export function parseIsoDuration(d) {
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(d || '');
  return m ? (+m[1] || 0) * 3600 + (+m[2] || 0) * 60 + (+m[3] || 0) : Infinity;
}

async function videoStats(ids, ctx) {
  const out = [];
  for (let i = 0; i < ids.length; i += 50) {
    const j = await yt('videos', { part: 'snippet,statistics,contentDetails', id: ids.slice(i, i + 50).join(',') }, ctx);
    for (const v of j.items ?? []) out.push({
      videoId: v.id, title: v.snippet.title, channelId: v.snippet.channelId, channel: v.snippet.channelTitle,
      publishedAt: v.snippet.publishedAt, views: Number(v.statistics?.viewCount ?? 0), durationSec: parseIsoDuration(v.contentDetails?.duration),
    });
  }
  return out;
}

async function channelRecentViews(channelId, ctx, lookback) {
  const c = await yt('channels', { part: 'contentDetails', id: channelId }, ctx);
  const uploads = c.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
  if (!uploads) return [];
  const p = await yt('playlistItems', { part: 'contentDetails', playlistId: uploads, maxResults: String(Math.min(lookback, 50)) }, ctx);
  return videoStats((p.items ?? []).map((i) => i.contentDetails.videoId), ctx);
}

export async function findOutliersViaApi({ apiKey, searches = [], channels = [], multiplier = 3, lookback = 15, maxSearches = 4, max = 15, fetchImpl = fetch, logger }) {
  const ctx = { apiKey, fetchImpl };
  const errors = []; const candidateIds = new Set();
  const after = new Date(Date.now() - 90 * 864e5).toISOString();
  for (const q of searches.slice(0, maxSearches)) {
    try {
      const j = await yt('search', { part: 'snippet', type: 'video', videoDuration: 'short', order: 'viewCount', publishedAfter: after, maxResults: '25', q }, ctx);
      (j.items ?? []).forEach((i) => candidateIds.add(i.id.videoId));
    } catch (e) { errors.push(e.message); logger?.warn?.(e.message); }
  }
  const channelIds = new Set();
  for (const ch of channels) {
    try {
      const j = await yt('channels', ch.startsWith('UC') ? { part: 'id', id: ch } : { part: 'id', forHandle: ch }, ctx);
      if (j.items?.[0]?.id) channelIds.add(j.items[0].id); else errors.push(`Channel not found: ${ch}`);
    } catch (e) { errors.push(e.message); }
  }

  const outliers = []; const medians = new Map();
  const consider = async (channelId, candidates) => {
    if (!medians.has(channelId)) {
      const recent = await channelRecentViews(channelId, ctx, lookback);
      medians.set(channelId, { recent, med: median(recent.map((v) => v.views)) });
    }
    const { med } = medians.get(channelId);
    if (med <= 0) return;
    for (const v of candidates) {
      if (v.durationSec > 180) continue; // shorts only
      const ratio = v.views / med;
      if (ratio >= multiplier) outliers.push({ ...v, url: `https://www.youtube.com/shorts/${v.videoId}`, channelMedian: Math.round(med), ratio: +ratio.toFixed(2), source: 'youtube-api', fetchedAt: new Date().toISOString() });
    }
  };
  try {
    const stats = await videoStats([...candidateIds], ctx);
    const byChannel = Map.groupBy(stats, (v) => v.channelId);
    for (const [cid, vids] of byChannel) { try { await consider(cid, vids); } catch (e) { errors.push(e.message); } }
    for (const cid of channelIds) { try { await consider(cid, medians.get(cid)?.recent ?? (await channelRecentViews(cid, ctx, lookback))); } catch (e) { errors.push(e.message); } }
  } catch (e) { errors.push(e.message); }
  const seen = new Set();
  const unique = outliers.filter((o) => !seen.has(o.videoId) && seen.add(o.videoId)).sort((a, b) => b.ratio - a.ratio).slice(0, max);
  const discoveredChannels = [...new Set(unique.map((o) => o.channelId))].map((id) => ({ channelId: id, channel: unique.find((o) => o.channelId === id).channel }));
  return { outliers: unique, discoveredChannels, errors };
}

// ---- browser mode -----------------------------------------------------------

/** Pure: turn scraped {channel, title, viewsText, href} rows into outliers (testable without a browser). */
export function recordsToOutliers(records, { multiplier = 3, max = 15 } = {}) {
  const parsed = records.map((r) => ({ ...r, views: parseCount(r.viewsText) })).filter((r) => r.views != null && r.href);
  const byChannel = Map.groupBy(parsed, (r) => r.channel || 'unknown');
  const out = [];
  for (const [channel, vids] of byChannel) {
    if (vids.length < 4) continue; // need enough videos to know the channel's "normal"
    const med = median(vids.map((v) => v.views));
    if (med <= 0) continue;
    for (const v of vids) {
      const ratio = v.views / med;
      if (ratio >= multiplier) out.push({ videoId: (v.href.match(/shorts\/([\w-]{6,})/) || [])[1] ?? null, url: new URL(v.href, 'https://www.youtube.com').href, title: v.title, channel, views: v.views, channelMedian: Math.round(med), ratio: +ratio.toFixed(2), source: 'browser', fetchedAt: new Date().toISOString() });
    }
  }
  return out.sort((a, b) => b.ratio - a.ratio).slice(0, max);
}

export async function findOutliersViaBrowser({ channels = [], multiplier = 3, max = 15, showBrowser = false, logger }) {
  let chromium;
  try { ({ chromium } = await import('playwright')); }
  catch { throw new Error('Browser research needs Playwright: run "npm install playwright" (uses your installed Google Chrome, no extra download).'); }
  if (!channels.length) throw new Error('Browser research needs research.channels (e.g. ["@somechannel"]) in vieo.config.json.');
  const browser = await chromium.launch({ channel: 'chrome', headless: !showBrowser }).catch((e) => { throw new Error(`Could not start Google Chrome via Playwright: ${e.message}`); });
  const records = []; const errors = [];
  try {
    const page = await browser.newPage({ locale: 'en-US' });
    for (const ch of channels) {
      try {
        const handle = ch.startsWith('@') ? ch : `@${ch}`;
        await page.goto(`https://www.youtube.com/${handle}/shorts`, { waitUntil: 'domcontentloaded', timeout: 45000 });
        await page.waitForTimeout(2500);
        for (let i = 0; i < 4; i++) { await page.mouse.wheel(0, 3000); await page.waitForTimeout(800); }
        const rows = await page.evaluate(() => [...document.querySelectorAll('a[href*="/shorts/"]')].map((a) => {
          const box = a.closest('ytm-shorts-lockup-view-model, ytd-rich-item-renderer, ytd-grid-video-renderer') || a.parentElement;
          const lines = (box?.innerText || a.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean);
          return { href: a.getAttribute('href'), lines };
        }));
        for (const r of rows) {
          const viewsText = r.lines.find((l) => /\d.*views?$/i.test(l)) || '';
          const title = r.lines.find((l) => !/views?$/i.test(l)) || '';
          if (viewsText) records.push({ channel: handle, title, viewsText, href: r.href });
        }
        if (!rows.length) errors.push(`${ch}: no Shorts found on the page (layout change, consent screen, or channel has none)`);
      } catch (e) { errors.push(`${ch}: ${e.message}`); logger?.warn?.(`browser research ${ch}: ${e.message}`); }
    }
  } finally { await browser.close(); }
  return { outliers: recordsToOutliers(records, { multiplier, max }), discoveredChannels: [], errors };
}

// ---- orchestration ----------------------------------------------------------

export async function discoverOutliers({ research, env = process.env, store, fetchImpl, logger }) {
  const manual = [...(research.manualOutliers ?? []), ...(store ? store.guard.readJson('data/manual-outliers.json', []) : [])]
    .filter((o) => o?.title && o?.url)
    .map((o) => ({ ...o, source: 'manual', ratio: o.channelMedian ? +(o.views / o.channelMedian).toFixed(2) : null, fetchedAt: new Date().toISOString() }));
  const tried = [];
  const mode = research.mode;
  const wantApi = (mode === 'api' || mode === 'auto') && env.YOUTUBE_API_KEY;
  const wantBrowser = mode === 'browser' || (mode === 'auto' && !wantApi && research.channels.length);
  let result = { outliers: [], discoveredChannels: [], errors: [] };

  if (wantApi) {
    tried.push('api');
    result = await findOutliersViaApi({ apiKey: env.YOUTUBE_API_KEY, ...pick(research), fetchImpl, logger });
  } else if (mode === 'api') {
    result.errors.push('research.mode is "api" but YOUTUBE_API_KEY is not set.');
  }
  if (wantBrowser && !result.outliers.length) {
    tried.push('browser');
    try { const b = await findOutliersViaBrowser({ ...pick(research), logger }); result.outliers.push(...b.outliers); result.errors.push(...b.errors); }
    catch (e) { result.errors.push(e.message); }
  }
  if (manual.length) { tried.push('manual'); result.outliers.push(...manual); }
  result.outliers = result.outliers.slice(0, research.maxOutliers);
  return { ...result, modesTried: tried };
}
const pick = (r) => ({ searches: r.searches, channels: r.channels, multiplier: r.multiplier, lookback: r.lookbackVideos, maxSearches: r.maxSearches, max: r.maxOutliers, showBrowser: r.showBrowser });

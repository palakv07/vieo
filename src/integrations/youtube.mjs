// YouTube Data API v3 + Analytics API client (OAuth2 desktop flow with PKCE).
import fs from 'node:fs';
import http from 'node:http';
import crypto from 'node:crypto';
import { redact } from '../ai/errors.mjs';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const API = 'https://www.googleapis.com/youtube/v3';
const UPLOAD = 'https://www.googleapis.com/upload/youtube/v3/videos';
const ANALYTICS = 'https://youtubeanalytics.googleapis.com/v2/reports';
export const SCOPES = [
  'https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.force-ssl',
  'https://www.googleapis.com/auth/youtube.readonly', 'https://www.googleapis.com/auth/yt-analytics.readonly',
];
export const TOKEN_FILE = 'data/secrets/youtube-token.json';

/** Next occurrence of HH:MM in the given UTC offset, at least `minLeadMin` minutes from now. Returns ISO UTC. */
export function nextPublishAt(postTime, utcOffset, now = new Date(), minLeadMin = 15) {
  const [hh, mm] = postTime.split(':').map(Number);
  const sign = utcOffset[0] === '-' ? -1 : 1; const [oh, om] = utcOffset.slice(1).split(':').map(Number);
  const offMin = sign * (oh * 60 + om);
  const localNow = new Date(now.getTime() + offMin * 60000);
  let cand = Date.UTC(localNow.getUTCFullYear(), localNow.getUTCMonth(), localNow.getUTCDate(), hh, mm) - offMin * 60000;
  while (cand < now.getTime() + minLeadMin * 60000) cand += 864e5;
  return new Date(cand).toISOString();
}

export class YouTube {
  constructor({ clientId, clientSecret, refreshToken, apiKey, fetchImpl = fetch, dryRun = false, logger }) {
    Object.assign(this, { clientId, clientSecret, refreshToken, apiKey, fetchImpl, dryRun, logger });
    this._access = null; this.calls = [];
  }
  get canWrite() { return Boolean(this.clientId && this.clientSecret && this.refreshToken); }
  get secrets() { return [this.clientSecret, this.refreshToken, this.apiKey, this._access?.token]; }

  async accessToken() {
    if (this._access && this._access.expires > Date.now() + 60000) return this._access.token;
    if (!this.canWrite) throw new Error('YouTube is not authorised. Set YOUTUBE_CLIENT_ID / YOUTUBE_CLIENT_SECRET and run "node vieo.mjs login".');
    const res = await this.fetchImpl(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: this.clientId, client_secret: this.clientSecret, refresh_token: this.refreshToken, grant_type: 'refresh_token' }) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`YouTube token refresh failed: ${j.error_description || j.error || res.status}. ${j.error === 'invalid_grant' ? 'Run "node vieo.mjs login" again (test-mode refresh tokens expire after 7 days).' : ''}`);
    this._access = { token: j.access_token, expires: Date.now() + (j.expires_in ?? 3600) * 1000 };
    return this._access.token;
  }

  async #api(url, { method = 'GET', body, headers = {}, auth = true, raw = false } = {}) {
    const h = { ...headers };
    if (auth) h.authorization = `Bearer ${await this.accessToken()}`;
    if (body && !(body instanceof Uint8Array) && typeof body !== 'string') { h['content-type'] = 'application/json'; body = JSON.stringify(body); }
    const res = await this.fetchImpl(url, { method, headers: h, body });
    if (raw) return res;
    const j = await res.json().catch(() => ({}));
    if (!res.ok) {
      const reason = j?.error?.errors?.[0]?.reason ?? '';
      const hint = { quotaExceeded: ' Daily API quota exhausted; it resets at midnight Pacific time.', uploadLimitExceeded: ' Upload limit reached for this channel today.',
        forbidden: ' Check that the YouTube Data API v3 is enabled and your account is a test user.', commentsDisabled: ' Comments are disabled on this video.' }[reason] ?? '';
      throw new Error(redact(`YouTube API ${res.status} ${reason}: ${j?.error?.message ?? ''}.${hint}`, this.secrets));
    }
    return j;
  }

  async uploadVideo({ file, title, description, tags, categoryId = '28', language = 'en', madeForKids = false, privacy = 'scheduled', publishAt }) {
    const status = { selfDeclaredMadeForKids: madeForKids, privacyStatus: privacy === 'public' ? 'public' : 'private' };
    if (privacy === 'scheduled') status.publishAt = publishAt;
    const metadata = { snippet: { title, description, tags, categoryId, defaultLanguage: language, defaultAudioLanguage: language }, status };
    if (this.dryRun) { this.calls.push({ op: 'uploadVideo', metadata, file }); this.logger?.info?.(`[dry-run] would upload ${file} as "${title}" (${JSON.stringify(status)})`); return { id: 'DRYRUN', dryRun: true }; }
    const size = fs.statSync(file).size;
    const start = await this.#api(`${UPLOAD}?uploadType=resumable&part=snippet,status`, { method: 'POST', body: metadata, raw: true,
      headers: { 'x-upload-content-length': String(size), 'x-upload-content-type': 'video/mp4' } });
    if (!start.ok) { const j = await start.json().catch(() => ({})); throw new Error(redact(`YouTube upload could not start: ${start.status} ${j?.error?.errors?.[0]?.reason ?? ''} ${j?.error?.message ?? ''}`, this.secrets)); }
    const loc = start.headers.get('location');
    if (!loc) throw new Error('YouTube did not return an upload URL.');
    const put = await this.fetchImpl(loc, { method: 'PUT', headers: { 'content-type': 'video/mp4', 'content-length': String(size) }, body: fs.readFileSync(file) });
    const j = await put.json().catch(() => ({}));
    if (!put.ok) throw new Error(redact(`YouTube upload failed: ${put.status} ${j?.error?.message ?? ''}`, this.secrets));
    return { id: j.id, privacyStatus: j.status?.privacyStatus, publishAt: j.status?.publishAt };
  }

  async setThumbnail(videoId, file) {
    if (this.dryRun) { this.calls.push({ op: 'setThumbnail', videoId }); return { dryRun: true }; }
    const res = await this.#api(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}`, { method: 'POST', body: fs.readFileSync(file), headers: { 'content-type': 'image/jpeg' } });
    return res;
  }

  async postComment(videoId, text) {
    if (this.dryRun) { this.calls.push({ op: 'postComment', videoId, text }); return { dryRun: true }; }
    return this.#api(`${API}/commentThreads?part=snippet`, { method: 'POST', body: { snippet: { videoId, topLevelComment: { snippet: { textOriginal: text } } } } });
  }

  async replyTo(parentId, text) {
    if (this.dryRun) { this.calls.push({ op: 'replyTo', parentId, text }); return { dryRun: true }; }
    return this.#api(`${API}/comments?part=snippet`, { method: 'POST', body: { snippet: { parentId, textOriginal: text } } });
  }

  async listComments(videoId, max = 50) {
    const j = await this.#api(`${API}/commentThreads?${new URLSearchParams({ part: 'snippet', videoId, maxResults: String(max), order: 'time', textFormat: 'plainText' })}`);
    return (j.items ?? []).map((i) => ({ id: i.snippet.topLevelComment.id, author: i.snippet.topLevelComment.snippet.authorDisplayName, authorChannelId: i.snippet.topLevelComment.snippet.authorChannelId?.value, text: i.snippet.topLevelComment.snippet.textDisplay, replies: i.snippet.totalReplyCount }));
  }

  async myChannel() {
    const j = await this.#api(`${API}/channels?part=id,contentDetails&mine=true`);
    const c = j.items?.[0]; return c ? { id: c.id, uploads: c.contentDetails.relatedPlaylists.uploads } : null;
  }

  async videoStats(ids) {
    const out = [];
    for (let i = 0; i < ids.length; i += 50) {
      const j = await this.#api(`${API}/videos?part=statistics&id=${ids.slice(i, i + 50).join(',')}`);
      for (const v of j.items ?? []) out.push({ id: v.id, views: +v.statistics.viewCount || 0, likes: +v.statistics.likeCount || 0, comments: +v.statistics.commentCount || 0 });
    }
    return out;
  }

  async recentUploadViews(limit = 20) {
    const ch = await this.myChannel(); if (!ch) return [];
    const p = await this.#api(`${API}/playlistItems?part=contentDetails&playlistId=${ch.uploads}&maxResults=${limit}`);
    const stats = await this.videoStats((p.items ?? []).map((i) => i.contentDetails.videoId));
    return stats.map((s) => s.views);
  }

  /** Analytics API: views, likes, shares, subscribersGained for one video. Returns null if unavailable. */
  async analytics(videoId, startDate, endDate) {
    try {
      const q = new URLSearchParams({ ids: 'channel==MINE', startDate, endDate, metrics: 'views,likes,shares,subscribersGained,estimatedMinutesWatched', filters: `video==${videoId}` });
      const j = await this.#api(`${ANALYTICS}?${q}`);
      const row = j.rows?.[0]; if (!row) return null;
      return Object.fromEntries(j.columnHeaders.map((h, i) => [h.name, row[i]]));
    } catch (e) { this.logger?.warn?.(`Analytics API unavailable (${e.message}); falling back to public statistics.`); return null; }
  }
}

// ---- OAuth login (loopback + PKCE) ------------------------------------------------------------

export function buildAuthUrl({ clientId, redirectUri, state, challenge }) {
  return `${AUTH}?${new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '), access_type: 'offline', prompt: 'consent', state, code_challenge: challenge, code_challenge_method: 'S256' })}`;
}

export async function loginFlow({ clientId, clientSecret, fetchImpl = fetch, openUrl, timeoutMs = 300000, logger }) {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const state = crypto.randomBytes(16).toString('hex');
  let redirectUri = '';
  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/callback') { res.writeHead(404).end(); return; }
      const ok = u.searchParams.get('state') === state && u.searchParams.get('code');
      res.writeHead(ok ? 200 : 400, { 'content-type': 'text/html' }).end(ok ? '<h3>Signed in. You can close this tab and return to the terminal.</h3>' : '<h3>Sign-in failed (state mismatch or denied).</h3>');
      clearTimeout(timer); server.close();
      ok ? resolve(u.searchParams.get('code')) : reject(new Error(`Sign-in was denied or the state did not match (${u.searchParams.get('error') ?? 'state'}).`));
    });
    const timer = setTimeout(() => { server.close(); reject(new Error('Timed out waiting for sign-in (5 minutes).')); }, timeoutMs);
    server.listen(0, '127.0.0.1', () => {
      redirectUri = `http://127.0.0.1:${server.address().port}/callback`;
      const url = buildAuthUrl({ clientId, redirectUri, state, challenge });
      logger?.info?.(`Open this URL to sign in:\n${url}`);
      openUrl?.(url);
    });
  });
  const res = await fetchImpl(TOKEN, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code', code_verifier: verifier }) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.refresh_token) throw new Error(`Token exchange failed: ${j.error_description || j.error || res.status}${j.refresh_token ? '' : ' (no refresh token returned; revoke the app in your Google account and retry)'}`);
  return { refreshToken: j.refresh_token, scope: j.scope, obtainedAt: new Date().toISOString() };
}

export function loadRefreshToken(env, guard) {
  if (env.YOUTUBE_REFRESH_TOKEN) return env.YOUTUBE_REFRESH_TOKEN;
  try { return guard.readJson(TOKEN_FILE, {}).refreshToken || ''; } catch { return ''; }
}

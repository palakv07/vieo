// Locating and running ffmpeg/ffprobe. Arguments are always passed as an array (no shell),
// and only this project's own code builds them.
import fs from 'node:fs';
import { spawn } from 'node:child_process';

let cached = {};

const REQUIRED_FILTERS = ['drawtext', 'drawbox', 'tile', 'fade', 'amix'];
const REQUIRED_ENCODERS = ['libx264', 'aac'];

async function candidatesFor(name, env) {
  const list = [];
  const envVar = env[name === 'ffmpeg' ? 'FFMPEG_PATH' : 'FFPROBE_PATH'];
  if (envVar) list.push({ path: envVar, origin: 'env' });
  try {
    if (name === 'ffmpeg') { const m = await import('ffmpeg-static'); if (m.default) list.push({ path: m.default, origin: 'ffmpeg-static' }); }
    else { const m = await import('ffprobe-static'); if (m.default?.path) list.push({ path: m.default.path, origin: 'ffprobe-static' }); }
  } catch { /* optional package missing */ }
  list.push({ path: name, origin: 'PATH' });
  return list;
}

/** Inspect one ffmpeg binary: does it run, and does it have everything the renderer needs? */
export async function inspectFfmpeg(bin) {
  const v = await exec(bin, ['-version'], { timeoutMs: 15000 }).catch(() => null);
  if (v?.code !== 0) return { path: bin, runs: false, missing: ['(does not run)'] };
  const [f, e] = await Promise.all([exec(bin, ['-hide_banner', '-filters']), exec(bin, ['-hide_banner', '-encoders'])]);
  const missing = [
    ...REQUIRED_FILTERS.filter((x) => !new RegExp(`\\s${x}\\s`).test(f.stdout)).map((x) => `filter:${x}`),
    ...REQUIRED_ENCODERS.filter((x) => !new RegExp(`\\s${x}\\s`).test(e.stdout)).map((x) => `encoder:${x}`),
  ];
  return { path: bin, runs: true, version: v.stdout.split('\n')[0], missing };
}

/** Report on every candidate (used by `vieo doctor`). */
export async function ffmpegReport(env = process.env) {
  const out = [];
  for (const c of await candidatesFor('ffmpeg', env)) {
    if (c.origin !== 'PATH' && !fs.existsSync(c.path)) { out.push({ ...c, runs: false, missing: ['(file not found)'] }); continue; }
    out.push({ ...c, ...(await inspectFfmpeg(c.path)) });
  }
  return out;
}

export async function resolveBinary(name, env = process.env) {
  if (cached[name]) return cached[name];
  if (name === 'ffmpeg') {
    const report = await ffmpegReport(env);
    const ok = report.find((r) => r.runs && !r.missing.length);
    if (ok) return (cached[name] = ok.path);
    const detail = report.map((r) => `  - ${r.origin} (${r.path}): ${r.runs ? 'missing ' + r.missing.join(', ') : r.missing.join(', ')}`).join('\n');
    throw new Error(`No suitable ffmpeg found. The renderer needs the filters ${REQUIRED_FILTERS.join(', ')} and encoders ${REQUIRED_ENCODERS.join(', ')} (a "full" or "essentials" build).\n${detail}\n` +
      'Windows: run "winget install Gyan.FFmpeg" (then reopen the terminal) or download a build from https://www.gyan.dev/ffmpeg/builds/ and set FFMPEG_PATH in .env.');
  }
  for (const c of await candidatesFor(name, env)) {
    if (c.origin !== 'PATH' && !fs.existsSync(c.path)) continue;
    const r = await exec(c.path, ['-version'], { timeoutMs: 15000 }).catch(() => null);
    if (r?.code === 0) return (cached[name] = c.path);
  }
  throw new Error(`${name} not found. Run "npm install" or set FFPROBE_PATH in .env (it normally ships alongside ffmpeg).`);
}
export const resetBinaryCache = () => { cached = {}; };

export function exec(bin, args, { cwd, timeoutMs = 300000, env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env: env ?? process.env, windowsHide: true, shell: false });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`${bin} timed out after ${timeoutMs} ms`)); }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; if (stdout.length > 2e6) stdout = stdout.slice(-1e6); });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 2e6) stderr = stderr.slice(-1e6); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

export async function ffmpeg(args, opts) {
  const bin = await resolveBinary('ffmpeg');
  const r = await exec(bin, ['-hide_banner', '-loglevel', 'error', '-y', ...args], opts);
  if (r.code !== 0) { const e = new Error(`ffmpeg failed (exit ${r.code}): ${r.stderr.trim().split('\n').slice(-12).join('\n')}`); e.stderr = r.stderr; throw e; }
  return r;
}

export async function probe(file) {
  const bin = await resolveBinary('ffprobe');
  const r = await exec(bin, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file], { timeoutMs: 30000 });
  if (r.code !== 0) throw new Error(`ffprobe failed: ${r.stderr.trim().slice(-300)}`);
  const j = JSON.parse(r.stdout);
  const v = j.streams.find((s) => s.codec_type === 'video'); const a = j.streams.find((s) => s.codec_type === 'audio');
  return { duration: Number(j.format.duration), width: v?.width, height: v?.height, hasVideo: !!v, hasAudio: !!a, sizeBytes: Number(j.format.size) };
}

export function findFont(env = process.env, configured = '') {
  const list = [configured, env.VIDEO_FONT_FILE,
    'C:\\Windows\\Fonts\\arialbd.ttf', 'C:\\Windows\\Fonts\\segoeuib.ttf', 'C:\\Windows\\Fonts\\arial.ttf',
    '/System/Library/Fonts/Supplemental/Arial Bold.ttf', '/Library/Fonts/Arial Bold.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf', '/usr/share/fonts/TTF/DejaVuSans-Bold.ttf',
    '/usr/share/fonts/truetype/liberation/LiberationSans-Bold.ttf'].filter(Boolean);
  const hit = list.find((f) => fs.existsSync(f));
  if (!hit) throw new Error('No usable font found. Set video.fontFile in vieo.config.json or VIDEO_FONT_FILE in .env to a .ttf file.');
  return hit;
}

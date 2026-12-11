// Narration. Free options only: Windows built-in SAPI voices (offline), or silent video.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { exec } from './ffmpeg.mjs';

// The text, output path and voice reach PowerShell through environment variables, never through
// string interpolation, so script text cannot inject commands.
const PS = `
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
if ($env:VIEO_TTS_VOICE) { $s.SelectVoice($env:VIEO_TTS_VOICE) }
$s.SetOutputToWaveFile($env:VIEO_TTS_OUT)
$s.Speak([System.IO.File]::ReadAllText($env:VIEO_TTS_TEXT, [System.Text.Encoding]::UTF8))
$s.Dispose()
`;

export function resolveTtsProvider(setting, platform = process.platform) {
  if (setting === 'none') return 'none';
  if (setting === 'sapi') return 'sapi';
  return platform === 'win32' ? 'sapi' : 'none';
}

export async function synthesize({ text, provider, voice = '', cacheDir, tmpDir }) {
  if (provider === 'none') return null;
  if (provider !== 'sapi') throw new Error(`Unknown TTS provider "${provider}".`);
  if (process.platform !== 'win32') throw new Error('video.tts = "sapi" only works on Windows. Use "none" or run on Windows.');
  const key = crypto.createHash('sha1').update(`${voice}\n${text}`).digest('hex').slice(0, 16);
  const out = path.join(cacheDir, `tts-${key}.wav`);
  if (fs.existsSync(out)) return out;
  const txt = path.join(tmpDir, `tts-${key}.txt`);
  fs.writeFileSync(txt, text, 'utf8');
  const r = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', PS], {
    timeoutMs: 120000, env: { ...process.env, VIEO_TTS_VOICE: voice, VIEO_TTS_OUT: out, VIEO_TTS_TEXT: txt },
  });
  if (r.code !== 0 || !fs.existsSync(out)) throw new Error(`Windows speech synthesis failed: ${r.stderr.trim().slice(0, 300) || 'no output file'}. Check video.voice (installed voices: run "node vieo.mjs doctor").`);
  return out;
}

export async function listSapiVoices() {
  if (process.platform !== 'win32') return [];
  const r = await exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name }'], { timeoutMs: 30000 }).catch(() => null);
  return r?.code === 0 ? r.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean) : [];
}

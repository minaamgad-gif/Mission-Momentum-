// Downloads each long ElevenLabs take listed in audio/sources.json and cuts it into
// one MP3 per line, at the 1.5 s pauses placed between lines. Runs in GitHub Actions.
import { readFile, writeFile, mkdir, readdir, copyFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';

const sources = JSON.parse(await readFile('audio/sources.json', 'utf8'));
await mkdir('tmp', { recursive: true });
const report = [];
const batch = sources.batch || 'main';
const list = sources.chunks || sources;
const ff = args => execFileSync('ffmpeg', ['-hide_banner', '-nostdin', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

for (const src of list) {
  const file = `tmp/chunk-${src.n}.mp3`;
  try {
    const res = await fetch(src.url);
    if (!res.ok) throw new Error('download HTTP ' + res.status);
    await writeFile(file, Buffer.from(await res.arrayBuffer()));
    const dur = parseFloat(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file]).toString());
    // find pauses
    const log = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', '-i', file, '-af', 'silencedetect=noise=-40dB:d=0.75', '-f', 'null', '-'], { encoding: 'utf8' }).stderr || '';
    const sil = []; let s = null;
    for (const m of log.matchAll(/silence_(start|end): ([\d.]+)/g)) {
      if (m[1] === 'start') s = parseFloat(m[2]);
      else if (s != null) { sil.push({ start: s, end: parseFloat(m[2]), len: parseFloat(m[2]) - s }); s = null; }
    }
    // only interior pauses count (not leading/trailing)
    const inner = sil.filter(x => x.start > 0.05 && x.end < dur - 0.05);
    const need = src.ids.length - 1;
    if (inner.length < need) throw new Error(`found ${inner.length} pauses, need ${need}`);
    const cuts = inner.slice().sort((a, b) => b.len - a.len).slice(0, need).sort((a, b) => a.start - b.start);
    const out = [];
    for (let i = 0; i < src.ids.length; i++) {
      const a = i === 0 ? 0 : Math.max(0, cuts[i - 1].end - 0.08);
      const b = i === need ? dur : cuts[i].start + 0.15;
      const ids = [].concat(src.ids[i]);
      ff(['-ss', a.toFixed(3), '-to', b.toFixed(3), '-i', file, '-af', 'silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,apad=pad_dur=0.12', '-ac', '1', '-ar', '44100', '-b:a', '80k', `audio/${ids[0]}.mp3`]);
      for (const extra of ids.slice(1)) await copyFile(`audio/${ids[0]}.mp3`, `audio/${extra}.mp3`);
      out.push({ id: ids.join(','), secs: +(b - a).toFixed(2) });
    }
    const shortest = Math.min(...cuts.map(c => c.len)), longestLeft = inner.filter(x => !cuts.includes(x)).reduce((m, x) => Math.max(m, x.len), 0);
    report.push({ batch, n: src.n, ok: true, dur: +dur.toFixed(1), pauses: inner.length, shortestCut: +shortest.toFixed(2), longestUncut: +longestLeft.toFixed(2), clips: out });
  } catch (e) {
    report.push({ batch, n: src.n, ok: false, error: String(e.message || e) });
  }
}

const have = new Set((await readdir('audio')).filter(f => f.endsWith('.mp3')).map(f => f.slice(0, -4)));
const script = JSON.parse(await readFile('audio/script.json', 'utf8'));
await writeFile('audio/manifest.json', JSON.stringify({ clips: script.map(c => c.id).filter(id => have.has(id)) }));
let old = []; try { old = JSON.parse(await readFile('audio/report.json', 'utf8')); } catch (e) {}
const merged = [...old.filter(o => !report.some(r => r.n === o.n && r.batch === o.batch)), ...report];
await writeFile('audio/report.json', JSON.stringify(merged, null, 1));
console.log(JSON.stringify(report.map(r => ({ n: r.n, ok: r.ok, error: r.error, pauses: r.pauses, shortestCut: r.shortestCut, longestUncut: r.longestUncut })), null, 1));

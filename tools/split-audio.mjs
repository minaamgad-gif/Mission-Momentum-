// Downloads each long ElevenLabs take listed in audio/sources.json and cuts it into
// one MP3 per line, at the 1.5 s pauses placed between lines. Runs in GitHub Actions.
import { readFile, writeFile, mkdir, readdir, copyFile } from 'node:fs/promises';
import { execFileSync, spawnSync } from 'node:child_process';

const sources = JSON.parse(await readFile('audio/sources.json', 'utf8'));
const script = Object.fromEntries(JSON.parse(await readFile('audio/script.json', 'utf8')).map(c => [c.id, c]));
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
    const log = spawnSync('ffmpeg', ['-hide_banner', '-nostdin', '-i', file, '-af', 'silencedetect=noise=-40dB:d=0.3', '-f', 'null', '-'], { encoding: 'utf8' }).stderr || '';
    const sil = []; let s = null;
    for (const m of log.matchAll(/silence_(start|end): ([\d.]+)/g)) {
      if (m[1] === 'start') s = parseFloat(m[2]);
      else if (s != null) { sil.push({ start: s, end: parseFloat(m[2]), len: parseFloat(m[2]) - s }); s = null; }
    }
    // candidate pauses: every interior pause of 0.3 s or more
    const inner = sil.filter(x => x.start > 0.05 && x.end < dur - 0.05 && x.len >= 0.3);
    const need = src.ids.length - 1;
    if (inner.length < need) throw new Error(`found ${inner.length} pauses, need ${need}`);
    // expected length of each line from its text; choose the cuts that best fit those
    // lengths while preferring the long (1.5 s) break pauses: dynamic programming
    const lens = src.ids.map(x => script[[].concat(x)[0]].text.length);
    const totalChars = lens.reduce((a, b) => a + b, 0);
    const rate = (dur - 1.5 * need) / totalChars;
    const exp = lens.map(l => l * rate);
    const m = inner.length, K = need, INF = 1e18;
    const segCost = (d, e) => { const r = (d - e) / Math.max(e, 1.2); return r * r; };
    const bonus = c => 1.2 * Math.min(c.len, 1.6);
    // D[j][i]: best cost with j cuts, the j-th at candidate i
    const D = Array.from({ length: K + 1 }, () => new Float64Array(m).fill(INF));
    const P = Array.from({ length: K + 1 }, () => new Int32Array(m).fill(-1));
    for (let i = 0; i < m; i++) D[1][i] = segCost(inner[i].start, exp[0]) - bonus(inner[i]);
    for (let j = 2; j <= K; j++) for (let i = j - 1; i < m; i++) {
      let best = INF, arg = -1;
      for (let h = j - 2; h < i; h++) { if (D[j - 1][h] >= INF) continue; const c = D[j - 1][h] + segCost(inner[i].start - inner[h].end, exp[j - 1]); if (c < best) { best = c; arg = h; } }
      if (arg >= 0) { D[j][i] = best - bonus(inner[i]); P[j][i] = arg; }
    }
    let bestEnd = INF, last = -1;
    for (let i = K - 1; i < m; i++) { if (D[K][i] >= INF) continue; const c = D[K][i] + segCost(dur - inner[i].end, exp[K]); if (c < bestEnd) { bestEnd = c; last = i; } }
    if (last < 0) throw new Error('no cut plan found');
    const pick = []; for (let j = K, i = last; j >= 1; j--) { pick.unshift(inner[i]); i = P[j][i]; }
    const cuts = pick;
    const out = [];
    for (let i = 0; i < src.ids.length; i++) {
      const a = i === 0 ? 0 : Math.max(0, cuts[i - 1].end - 0.08);
      const b = i === need ? dur : cuts[i].start + 0.15;
      const ids = [].concat(src.ids[i]);
      ff(['-ss', a.toFixed(3), '-to', b.toFixed(3), '-i', file, '-af', 'silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,apad=pad_dur=0.12', '-ac', '1', '-ar', '44100', '-b:a', '80k', `audio/${ids[0]}.mp3`]);
      for (const extra of ids.slice(1)) await copyFile(`audio/${ids[0]}.mp3`, `audio/${extra}.mp3`);
      out.push({ id: ids.join(','), secs: +(b - a).toFixed(2), expected: +exp[i].toFixed(2) });
    }
    const shortest = Math.min(...cuts.map(c => c.len)), longestLeft = inner.filter(x => !cuts.includes(x)).reduce((mx, x) => Math.max(mx, x.len), 0);
    report.push({ batch, n: src.n, ok: true, dur: +dur.toFixed(1), pauses: inner.length, shortestCut: +shortest.toFixed(2), longestUncut: +longestLeft.toFixed(2), clips: out });
  } catch (e) {
    report.push({ batch, n: src.n, ok: false, error: String(e.message || e) });
  }
}

const have = new Set((await readdir('audio')).filter(f => f.endsWith('.mp3')).map(f => f.slice(0, -4)));
await writeFile('audio/manifest.json', JSON.stringify({ clips: Object.keys(script).filter(id => have.has(id)) }));
let old = []; try { old = JSON.parse(await readFile('audio/report.json', 'utf8')); } catch (e) {}
const merged = [...old.filter(o => !report.some(r => r.n === o.n && r.batch === o.batch)), ...report];
await writeFile('audio/report.json', JSON.stringify(merged, null, 1));
console.log(JSON.stringify(report.map(r => ({ n: r.n, ok: r.ok, error: r.error, pauses: r.pauses, shortestCut: r.shortestCut, longestUncut: r.longestUncut })), null, 1));

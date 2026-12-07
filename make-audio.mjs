// Host English: one-time audio pack generator (build time only).
// The app itself never calls ElevenLabs. Run this once on your own computer:
//
//   node make-audio.mjs --estimate                  // shows clip count and credit cost, generates nothing
//   ELEVENLABS_API_KEY=your_key node make-audio.mjs // writes audio/<id>.mp3 and audio/manifest.json
//
// Needs Node 18 or newer. Run it in the folder that holds index.html and audio/.
// Clips that already exist are skipped, so it is safe to run again after an interruption.
// Then upload the audio/ folder next to index.html. The app plays each MP3 when it is
// listed in audio/manifest.json, and otherwise uses the browser's built-in voice.

import { readFile, writeFile, mkdir, access, readdir } from 'node:fs/promises';

const VOICES = {
  tutor:  'CaJGGnGTRWSly2yoC75U', // Katherine: professional, clear, warm
  guestA: 'cjVigY5qzO86Huf0OWal', // Eric: smooth, trustworthy
  guestB: 'cgSgspJ2msm6clMCkdW9'  // Jessica: bright, warm
};
const MODEL = 'eleven_multilingual_v2'; // about 1 credit per character
const SETTINGS = {
  tutor:  { stability: 0.6,  similarity_boost: 0.8, style: 0.15, use_speaker_boost: true },
  guestA: { stability: 0.45, similarity_boost: 0.8, style: 0.3,  use_speaker_boost: true },
  guestB: { stability: 0.45, similarity_boost: 0.8, style: 0.3,  use_speaker_boost: true }
};
const CONCURRENCY = 3;

const clips = JSON.parse(await readFile(new URL('./audio/script.json', import.meta.url), 'utf8'));
const chars = clips.reduce((n, c) => n + c.text.length, 0);
const exists = p => access(p).then(() => true, () => false);
await mkdir(new URL('./audio/', import.meta.url), { recursive: true });

const todo = [];
for (const c of clips) if (!(await exists(new URL(`./audio/${c.id}.mp3`, import.meta.url)))) todo.push(c);
const todoChars = todo.reduce((n, c) => n + c.text.length, 0);
console.log(`${clips.length} clips, ${chars} characters in all. Still to generate: ${todo.length} clips, about ${todoChars} credits.`);

if (process.argv.includes('--estimate')) process.exit(0);
const key = process.env.ELEVENLABS_API_KEY;
if (!key) { console.error('Set ELEVENLABS_API_KEY first (only needed for this one-time build).'); process.exit(1); }

async function make(c, attempt = 1) {
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${VOICES[c.who]}?output_format=mp3_44100_128`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'audio/mpeg' },
    body: JSON.stringify({ text: c.text, model_id: MODEL, voice_settings: SETTINGS[c.who] })
  });
  if (res.status === 429 && attempt < 6) { await new Promise(r => setTimeout(r, 2000 * attempt)); return make(c, attempt + 1); }
  if (!res.ok) throw new Error(`${c.id}: HTTP ${res.status} ${await res.text()}`);
  await writeFile(new URL(`./audio/${c.id}.mp3`, import.meta.url), Buffer.from(await res.arrayBuffer()));
}

let done = 0, failed = 0;
const queue = todo.slice();
await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
  while (queue.length) {
    const c = queue.shift();
    try { await make(c); done++; process.stdout.write(`\r${done}/${todo.length} generated`); }
    catch (e) { failed++; console.error('\n' + e.message); }
  }
}));

const have = new Set((await readdir(new URL('./audio/', import.meta.url))).filter(f => f.endsWith('.mp3')).map(f => f.slice(0, -4)));
const listed = clips.map(c => c.id).filter(id => have.has(id));
await writeFile(new URL('./audio/manifest.json', import.meta.url), JSON.stringify({ voices: VOICES, model: MODEL, clips: listed }, null, 0));
console.log(`\nDone. ${listed.length} of ${clips.length} clips are in audio/manifest.json.${failed ? ` ${failed} failed: run again to retry them.` : ''}`);

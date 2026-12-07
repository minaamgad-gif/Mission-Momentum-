# Transcribes every clip and compares it with its script line. Writes audio/verify.json.
import json, re, difflib
from faster_whisper import WhisperModel
script = {c['id']: c for c in json.load(open('audio/script.json'))}
clips = json.load(open('audio/manifest.json'))['clips']
model = WhisperModel('base.en', device='cpu', compute_type='int8')
def norm(s):
    s = s.lower().replace('’', "'")
    return re.sub(r'[^a-z0-9 ]', ' ', s).split()
seen = {}
out = []
for cid in clips:
    t = script[cid]['text']
    segs, _ = model.transcribe(f'audio/{cid}.mp3', language='en', beam_size=1, vad_filter=False)
    heard = ' '.join(s.text.strip() for s in segs)
    r = difflib.SequenceMatcher(None, norm(t), norm(heard)).ratio()
    out.append({'id': cid, 'score': round(r, 3), 'text': t, 'heard': heard})
out.sort(key=lambda x: x['score'])
json.dump(out, open('audio/verify.json', 'w'), indent=1, ensure_ascii=False)
print('lowest:', [(o['id'], o['score']) for o in out[:15]])

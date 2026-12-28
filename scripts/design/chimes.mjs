// The two sounds of a ride, made from sine partials like a small struck bell:
//   node scripts/design/chimes.mjs
// turn: two rising notes before a spoken prompt. off: two falling notes when leaving the route.
import fs from 'node:fs';
const RATE = 22050;

function chime(notes, seconds) {
  const n = Math.round(RATE * seconds), mix = new Float64Array(n);
  for (const [freq, at, level] of notes) {
    // A soft mallet: the overtones are quiet and die first, which keeps it warm but clear over wind and engine.
    for (const [ratio, gain, decay] of [[1, 1, 5.5], [2, 0.35, 8], [3, 0.16, 12], [4.2, 0.07, 20]]) {
      for (let i = Math.round(at * RATE); i < n; i++) {
        const t = i / RATE - at;
        mix[i] += level * gain * Math.min(1, t / 0.006) * Math.exp(-decay * t) * Math.sin(2 * Math.PI * freq * ratio * t);
      }
    }
  }
  const peak = mix.reduce((m, x) => Math.max(m, Math.abs(x)), 0);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(RATE, 24); buf.writeUInt32LE(RATE * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const fade = Math.min(1, (n - i) / (RATE * 0.05));
    buf.writeInt16LE(Math.round((mix[i] / peak) * 0.8 * fade * 32767), 44 + i * 2);
  }
  return buf;
}

const sounds = {
  turn: chime([[784, 0, 0.8], [1175, 0.13, 1]], 0.6), // G5 to D6
  off: chime([[659, 0, 1], [440, 0.2, 1]], 0.75), // E5 to A4
};
for (const [name, wav] of Object.entries(sounds)) {
  for (const dir of ['sounds', 'android/app/src/main/res/raw']) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(`${dir}/${name}.wav`, wav);
  }
}

// Renders the identity options for ZAMA as PNG boards: node scripts/design/make.mjs docs/design
// Needs Playwright with Chromium (present in Claude cloud sessions) and the @fontsource dev dependencies.
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import path from 'node:path';

const here = path.dirname(new URL(import.meta.url).pathname);
const font = (pkg, file) => `data:font/woff2;base64,${fs.readFileSync(`${here}/../../node_modules/@fontsource/${pkg}/files/${file}`).toString('base64')}`;
const face = (family, weight, pkg, file) => `@font-face{font-family:"${family}";font-weight:${weight};src:url(${font(pkg, file)}) format("woff2");}`;
const FONTS = [
  face('Inter', 400, 'inter', 'inter-latin-400-normal.woff2'), face('Inter', 600, 'inter', 'inter-latin-600-normal.woff2'), face('Inter', 800, 'inter', 'inter-latin-800-normal.woff2'),
  face('Fraunces', 400, 'fraunces', 'fraunces-latin-400-normal.woff2'), face('Fraunces', 600, 'fraunces', 'fraunces-latin-600-normal.woff2'), face('Fraunces', 700, 'fraunces', 'fraunces-latin-700-normal.woff2'),
  face('Barlow Condensed', 500, 'barlow-condensed', 'barlow-condensed-latin-500-normal.woff2'), face('Barlow Condensed', 700, 'barlow-condensed', 'barlow-condensed-latin-700-normal.woff2'),
  face('Barlow', 400, 'barlow', 'barlow-latin-400-normal.woff2'), face('Barlow', 600, 'barlow', 'barlow-latin-600-normal.woff2'),
].join('\n');

// Each mark is drawn in a 0..512 box, in currentColor (line) and var(--accent).
export const MARKS = {
  // A: an ensō, the Zen brush circle, left open; the brush stroke is a road and the rider is the dot at the opening.
  enso: `
    <path d="M356 120 A150 150 0 1 0 398 214" fill="none" stroke="currentColor" stroke-width="46" stroke-linecap="round"/>
    <path d="M352 122 A146 146 0 0 0 132 196" fill="none" stroke="currentColor" stroke-width="20" stroke-linecap="round" opacity=".55" transform="translate(-10 -12)"/>
    <path d="M356 120 A150 150 0 1 0 398 214" fill="none" stroke="var(--bg)" stroke-width="5" stroke-dasharray="20 22" stroke-linecap="round" stroke-dashoffset="-30"/>
    <circle cx="398" cy="150" r="24" fill="var(--accent)"/>`,
  // B: one line climbing a ridge in switchbacks, which also reads as a Z.
  switchback: `
    <path d="M96 150 H392 Q420 150 400 172 L138 330 Q112 350 146 350 H416" fill="none" stroke="currentColor" stroke-width="44" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M96 150 H392 Q420 150 400 172 L138 330 Q112 350 146 350 H416" fill="none" stroke="var(--bg)" stroke-width="5" stroke-dasharray="20 22" stroke-linecap="round"/>
    <circle cx="416" cy="350" r="0" fill="var(--accent)"/>
    <circle cx="96" cy="150" r="24" fill="var(--accent)"/>`,
  // C: a road winding to the horizon under a low sun, like a travel badge.
  horizon: `
    <circle cx="256" cy="212" r="92" fill="var(--accent)"/>
    <rect x="60" y="244" width="392" height="230" fill="var(--bg)"/>
    <path d="M70 246 H442" stroke="currentColor" stroke-width="12" stroke-linecap="round"/>
    <path d="M256 250 C330 290 150 330 250 372 C330 406 210 430 196 474" fill="none" stroke="currentColor" stroke-width="40" stroke-linecap="round"/>
    <path d="M256 250 C330 290 150 330 250 372 C330 406 210 430 196 474" fill="none" stroke="var(--bg)" stroke-width="5" stroke-dasharray="16 18" stroke-linecap="round"/>`,
};

export const OPTIONS = [
  { id: 'A', key: 'enso', name: 'Ensō', line: 'The Zen brush circle, drawn as a road and left open. Quiet and modern.',
    bg: '#14171c', paper: '#f3efe6', accent: '#ff7a1a', card: '#1e232b', muted: '#98a1ad', good: '#3ecf8e',
    display: '"Inter"', body: '"Inter"', track: '0.32em', weight: 800, wordmark: 'ZAMA', tag: 'Zen and the Art of Motorcycle Adventure' },
  { id: 'B', key: 'switchback', name: 'Switchback', line: 'One line climbing a ridge, which is also a Z. Literary, like a ride journal.',
    bg: '#10202a', paper: '#efe9dc', accent: '#e4572e', card: '#19303d', muted: '#8fa3ad', good: '#7fc8a9',
    display: '"Fraunces"', body: '"Inter"', track: '0.06em', weight: 600, wordmark: 'Zama', tag: 'Zen and the Art of Motorcycle Adventure' },
  { id: 'C', key: 'horizon', name: 'Horizon', line: 'A road winding to a low sun. Warm and classic, like an old touring badge.',
    bg: '#1c1b19', paper: '#f5ecd7', accent: '#e3a72f', card: '#2a2824', muted: '#a39c8c', good: '#9bbf7a',
    display: '"Barlow Condensed"', body: '"Barlow"', track: '0.22em', weight: 700, wordmark: 'ZAMA', tag: 'Zen and the Art of Motorcycle Adventure' },
];

export const markSvg = (o, size, pad = 0) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-pad} ${-pad} ${512 + 2 * pad} ${512 + 2 * pad}" width="${size}" height="${size}" style="color:${o.paper};--accent:${o.accent};--bg:${o.bg}">${MARKS[o.key]}</svg>`;

export const board = (o) => `<!doctype html><meta charset="utf-8"><style>${FONTS}
*{box-sizing:border-box;margin:0} body{width:1200px;background:#e9e6e0;font-family:${o.body},sans-serif;padding:36px;color:#222}
h1{font:600 30px ${o.body};margin-bottom:6px} .sub{font-size:20px;color:#555;margin-bottom:26px}
.row{display:flex;gap:28px;margin-bottom:28px} .panel{background:${o.bg};color:${o.paper};border-radius:26px;padding:34px;flex:1}
.icon{width:220px;height:220px;border-radius:50px;background:${o.bg};display:grid;place-items:center;box-shadow:0 10px 30px rgba(0,0,0,.25)}
.lockup{display:flex;align-items:center;gap:26px} .wm{font:${o.weight} 92px/1 ${o.display};letter-spacing:${o.track}} .tag{font-size:19px;color:${o.muted};margin-top:12px;letter-spacing:.02em}
.sw{display:flex;gap:12px;margin-top:26px} .sw div{width:74px;height:74px;border-radius:16px;border:1px solid rgba(255,255,255,.15)} .sw span{font-size:13px;color:${o.muted};display:block;margin-top:6px;width:74px;text-align:center}
.cardt{font:${o.weight === 800 ? 700 : o.weight} 34px ${o.display};letter-spacing:${o.key === 'horizon' ? '.06em' : '0'}} .meta{color:${o.muted};font-size:19px;margin-top:8px}
.route{background:${o.card};border-radius:20px;padding:24px;margin-top:6px;border:1px solid rgba(255,255,255,.06)} .badge{display:inline-block;background:${o.accent};color:${o.bg};font-weight:700;border-radius:99px;padding:3px 14px;font-size:17px;margin-left:10px;vertical-align:middle}
.stats{display:flex;gap:22px;justify-content:space-between;margin-top:16px;font-size:20px} .stats b{display:block;white-space:nowrap;font:${o.weight === 800 ? 700 : o.weight} 34px ${o.display}} .stats span{color:${o.muted}}
.btn{background:${o.accent};color:${o.bg};font-weight:700;font-size:22px;border-radius:14px;padding:14px 0;text-align:center;margin-top:20px}
.ride{text-align:center} .ride .d{font:${o.weight} 120px/1 ${o.display};margin-top:10px} .ride .d small{font-size:52px;margin-left:6px} .ride .s{font-size:34px;font-weight:600;margin-top:10px} .ride .e{color:${o.muted};font-size:22px;margin-top:22px}
.phone{background:${o.bg};border-radius:40px;padding:22px;width:150px;height:150px;display:grid;place-items:center} .home{display:flex;gap:40px;align-items:center;justify-content:center;background:linear-gradient(160deg,#5b7a8c,#27394a);border-radius:26px;padding:34px;flex:1}
.home .lab{color:#fff;font:500 18px ${o.body};text-align:center;margin-top:10px}
</style>
<h1>Option ${o.id}: ${o.name}</h1><div class="sub">${o.line}</div>
<div class="row">
  <div class="panel"><div class="lockup">${markSvg(o, 170)}<div><div class="wm">${o.wordmark}</div><div class="tag">${o.tag}</div></div></div>
    <div class="sw"><div><div style="background:${o.bg};width:74px;height:74px;border-radius:16px;border:1px solid rgba(255,255,255,.3)"></div><span>ink</span></div><div><div style="background:${o.paper}"></div><span>paper</span></div><div><div style="background:${o.accent}"></div><span>accent</span></div><div><div style="background:${o.card}"></div><span>card</span></div></div></div>
  <div class="home"><div><div class="icon">${markSvg(o, 200, 30)}</div><div class="lab">ZAMA</div></div><div><div class="icon" style="width:120px;height:120px;border-radius:28px">${markSvg(o, 110, 30)}</div><div class="lab">ZAMA</div></div></div>
</div>
<div class="row">
  <div class="panel"><div class="cardt">Sunday canyon loop<span class="badge">Very twisty</span></div><div class="meta">Boulder → Lefthand Canyon → Peak to Peak → Boulder</div>
    <div class="route"><svg viewBox="0 0 480 90" width="100%" height="90"><path d="M0 70 C40 60 60 30 100 34 S150 60 190 40 S250 8 300 22 S380 60 420 48 S460 30 480 36" fill="none" stroke="${o.accent}" stroke-width="5" stroke-linecap="round"/><path d="M0 90 V70 C40 60 60 30 100 34 S150 60 190 40 S250 8 300 22 S380 60 420 48 S460 30 480 36 V90Z" fill="${o.accent}" opacity=".14"/></svg>
      <div class="stats"><div><b>58 mi</b><span>distance</span></div><div><b>1 h 55</b><span>riding time</span></div><div><b>4,200 ft</b><span>climbing</span></div><div><b>0%</b><span>highway</span></div></div></div>
    <div class="btn">Ride</div></div>
  <div class="panel ride" style="flex:.8"><svg viewBox="-100 -100 200 200" width="190" height="190" style="color:${o.accent}"><path d="M0 90 V10" fill="none" stroke="currentColor" stroke-width="22" stroke-linecap="round"/><g transform="translate(0 10) rotate(90)"><path d="M0 0 V-55" fill="none" stroke="currentColor" stroke-width="22" stroke-linecap="round"/><path d="M0 -95 L-38 -45 H38 Z" fill="currentColor"/></g></svg>
    <div class="d">400<small>ft</small></div><div class="s">Ridge Road</div><div class="e">34 mi · arrive 3:42 PM</div></div>
</div>`;

if (process.argv[1].endsWith('make.mjs')) {
const out = process.argv[2] || here;
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: 1200, height: 900 }, deviceScaleFactor: 1 });
for (const o of OPTIONS) {
  await p.setContent(board(o));
  await p.evaluate(() => document.fonts.ready);
  await p.screenshot({ path: `${out}/zama-identity-${o.id}.png`, fullPage: true });
}
await b.close();
console.log('boards written');
}

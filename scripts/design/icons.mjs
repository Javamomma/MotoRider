// App icons and splash screens for Android, iOS and the website, from the chosen identity mark:
//   node scripts/design/icons.mjs . A
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
import fs from 'node:fs';
import { OPTIONS, markSvg } from './make.mjs';
const repo = process.argv[2];
const o = OPTIONS.find((x) => x.id === (process.argv[3] || 'A'));
const b = await chromium.launch();
const shot = async (file, w, h, html, transparent = false) => {
  const p = await b.newPage({ viewport: { width: w, height: h } });
  await p.setContent(`<style>*{margin:0}html,body{width:${w}px;height:${h}px;background:${transparent ? 'transparent' : o.bg};display:grid;place-items:center;overflow:hidden}</style>${html}`);
  fs.mkdirSync(file.replace(/\/[^/]+$/, ''), { recursive: true });
  await p.screenshot({ path: file, omitBackground: transparent });
  await p.close();
};
const res = `${repo}/android/app/src/main/res`;
// Android: legacy icons, and the adaptive icon's foreground (the mark sits in the middle 61% so any mask shape keeps it whole).
for (const [d, px] of [['mdpi', 48], ['hdpi', 72], ['xhdpi', 96], ['xxhdpi', 144], ['xxxhdpi', 192]]) {
  const legacy = `<div style="width:${px}px;height:${px}px;background:${o.bg};border-radius:22%;display:grid;place-items:center">${markSvg(o, px * 0.8)}</div>`;
  await shot(`${res}/mipmap-${d}/ic_launcher.png`, px, px, legacy, true);
  await shot(`${res}/mipmap-${d}/ic_launcher_round.png`, px, px, legacy.replace('border-radius:22%', 'border-radius:50%'), true);
  const fg = Math.round(px * 2.25);
  await shot(`${res}/mipmap-${d}/ic_launcher_foreground.png`, fg, fg, markSvg(o, fg * 0.58), true);
}
// Splash: the mark, small, on ink.
for (const [dir, w, h] of [['drawable', 480, 320], ['drawable-land-mdpi', 480, 320], ['drawable-land-hdpi', 800, 480], ['drawable-land-xhdpi', 1280, 720], ['drawable-land-xxhdpi', 1600, 960], ['drawable-land-xxxhdpi', 1920, 1280],
  ['drawable-port-mdpi', 320, 480], ['drawable-port-hdpi', 480, 800], ['drawable-port-xhdpi', 720, 1280], ['drawable-port-xxhdpi', 960, 1600], ['drawable-port-xxxhdpi', 1280, 1920]]) {
  await shot(`${res}/${dir}/splash.png`, w, h, markSvg(o, Math.min(w, h) * 0.34));
}
// iOS: one 1024 icon (no transparency, no rounding: iOS masks it) and the splash image set.
const ios = `${repo}/ios/App/App/Assets.xcassets`;
await shot(`${ios}/AppIcon.appiconset/AppIcon-512@2x.png`, 1024, 1024, markSvg(o, 760));
for (const n of ['splash-2732x2732.png', 'splash-2732x2732-1.png', 'splash-2732x2732-2.png']) await shot(`${ios}/Splash.imageset/${n}`, 2732, 2732, markSvg(o, 560));
// Website icons.
await shot(`${repo}/icons/icon-512.png`, 512, 512, markSvg(o, 400));
await shot(`${repo}/icons/icon-192.png`, 192, 192, markSvg(o, 150));
await shot(`${repo}/icons/icon-180.png`, 180, 180, markSvg(o, 140));
fs.writeFileSync(`${repo}/icons/icon.svg`, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512"><rect width="512" height="512" fill="${o.bg}"/><g transform="translate(51 51) scale(.8)" style="color:${o.paper};--accent:${o.accent};--bg:${o.bg}">${markSvg(o, 512).replace(/^<svg[^>]*>|<\/svg>$/g, '')}</g></svg>\n`);
await b.close();
console.log('icons written for option', o.id);

// Rides a recorded route through the real page in a phone-sized browser and photographs the riding screen:
//   node tests/ui/riding.mjs <folder for pictures>
// The GPS is simulated and the map tiles are blank here; everything else is the app as shipped.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fixtures, along } from '../drives.mjs';
import { cumulative, destination } from '../../js/geo.js';
import { shareUrl } from '../../js/share.js';

// Uses the Chrome that is already on the machine when CHROME_CHANNEL=chrome, else Playwright's own.
const channel = process.env.CHROME_CHANNEL;
const { chromium } = createRequire(import.meta.url)(channel ? 'playwright-core' : 'playwright');
const root = new URL('../../', import.meta.url).pathname;
const out = process.argv[2] || 'ui-out';
fs.mkdirSync(out, { recursive: true });
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.wav': 'audio/wav', '.woff2': 'font/woff2', '.png': 'image/png' };
const server = http.createServer((q, r) => {
  const f = path.join(root, decodeURIComponent(new URL(q.url, 'http://x').pathname).replace(/\/$/, '/index.html'));
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(r);
}).listen(0);
const base = `http://localhost:${server.address().port}/`;

const route = JSON.parse(fs.readFileSync(new URL('../fixtures/live/boulder-estes.json', import.meta.url)));
const cum = cumulative(route.points), total = cum.at(-1);
const { encodePolyline } = await import('../../js/geo.js');
const trip = { summary: { length: route.km, time: route.seconds }, legs: [{ shape: encodePolyline(route.points, 6), maneuvers: route.maneuvers.map((m) => ({ type: m.type, instruction: m.instruction, verbal_transition_alert_instruction: m.alert, verbal_pre_transition_instruction: m.pre, street_names: [m.street], length: m.km, time: m.seconds, begin_shape_index: m.idx })) }] };

const browser = await chromium.launch(channel ? { channel } : {});
const open = async (viewport, when = '2026-06-13T17:00:00Z') => {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 2, isMobile: true, hasTouch: true, serviceWorkers: 'block' });
  const page = await ctx.newPage();
  page.errors = [];
  page.on('pageerror', (e) => page.errors.push(e.message));
  await page.clock.install({ time: new Date(when) });
  await page.addInitScript(() => {
    window.said = [];
    window.speechSynthesis.speak = (u) => u.text.trim() && window.said.push(u.text);
    navigator.geolocation.getCurrentPosition = (_, no) => no({ code: 1 });
    navigator.geolocation.watchPosition = (ok) => { window.gps = ok; return 1; };
    navigator.geolocation.clearWatch = () => { window.gps = null; };
  });
  page.routes = 0;
  await page.route(/^https:/, (r) => {
    if (!r.request().url().endsWith('/route')) return r.abort();
    page.routes++;
    return r.fulfill({ json: { trip } });
  });
  page.fix = (p, speed, heading) => page.evaluate(([p, speed, heading]) => window.gps({ coords: { latitude: p[0], longitude: p[1], speed, heading, accuracy: 5 } }), [p, speed, heading]);
  page.at = async (m, speed = 20) => { const a = along(route, cum, m); await page.fix(a.p, speed, a.heading); };
  page.shot = async (name) => { await page.clock.runFor(700); await page.screenshot({ path: `${out}/${name}.png` }); };
  /** Taps a button that starts guidance and waits until it is listening for GPS. */
  page.start = async (button) => {
    await page.locator(button).click();
    for (let i = 0; i < 200 && !(await page.evaluate(() => !!window.gps)); i++) await new Promise((r) => setTimeout(r, 50));
  };
  page.state = () => page.locator('#nav').getAttribute('data-state');
  return page;
};
const ride = { name: 'Boulder to Estes Park', locations: route.locations, prefs: {} };
const phone = { width: 390, height: 844 };

// ---- a whole ride ----
const page = await open(phone);
await page.goto(shareUrl(ride, base));
await page.start('#btn-go');
await page.shot('1-waiting');
const turn = route.maneuvers.findIndex((m, i) => i > 3 && cum[m.idx] - cum[route.maneuvers[i - 1].idx] > 4000);
const T = cum[route.maneuvers[turn].idx];
for (let m = 0; m < T - 1500; m += 20) await page.at(m);
assert.equal(await page.state(), 'ride');
await page.shot('2-riding');
for (let m = T - 1500; m < T - 110; m += 20) await page.at(m);
assert.equal(await page.state(), 'now');
await page.shot('3-turn-now');
for (let m = T - 110; m < T + 700; m += 20) await page.at(m);
const off = along(route, cum, T + 700);
for (let i = 1; i < 14; i++) { await page.fix(destination(off.p, off.heading + 90, i * 20), 20, off.heading + 90); await page.clock.runFor(100); }
assert.equal(await page.state(), 'off');
await page.shot('4-off-route');
assert.equal(page.routes, 1, 'no new route yet');
await page.locator('#btn-stop').click();
await page.shot('5-end');
await page.locator('#btn-keep').click();

// The page is killed and opened again: the ride is offered back where it was.
await page.clock.runFor(11000);
await page.at(T + 740);
await page.goto('about:blank');
await page.goto(base);
await page.locator('#resume').waitFor();
await page.shot('6-resume');
await page.start('#btn-resume');
for (let m = T + 760; m < total; m += 20) await page.at(m);
await page.at(total, 0);
assert.equal(await page.state(), 'arrived');
await page.shot('7-arrived');
const said = await page.evaluate(() => window.said);
assert.match(said[0], /^Guidance resumed\./);
assert.equal(said.at(-1), 'You have arrived. Enjoy!');
await page.clock.runFor(60000);
await page.locator('#btn-stop').click();
await page.locator('#dlg-done').waitFor();
await page.shot('8-finished');
assert.deepEqual(page.errors, []);

// ---- staying off the route asks for a new one by itself ----
const lost = await open(phone);
await lost.goto(shareUrl(ride, base));
await lost.start('#btn-go');
for (let m = 0; m < 3000; m += 20) await lost.at(m);
const from = along(route, cum, 3000);
for (let i = 1; i < 20; i++) { await lost.fix(destination(from.p, from.heading + 90, i * 25), 20, from.heading + 90); await lost.clock.runFor(1000); }
await lost.waitForFunction(() => true);
assert.equal(lost.routes, 2, 'one new route asked for');
assert.deepEqual(lost.errors, []);

// ---- night, and the phone on its side ----
for (const [name, viewport, when] of [['9-night', phone, '2026-06-14T05:00:00Z'], ['10-sideways', { width: 844, height: 390 }, undefined]]) {
  const p = await open(viewport, when);
  await p.goto(shareUrl(ride, base));
  await p.start('#btn-go');
  for (let m = 0; m < T - 700; m += 20) await p.at(m);
  assert.equal(await p.locator('body').evaluate((b) => b.classList.contains('night')), name === '9-night');
  // Everything a glove has to hit is at least 56 px, and nothing is cut off.
  for (const b of await p.locator('#nav-buttons button').all()) assert.ok((await b.boundingBox()).height >= 56);
  assert.ok(await p.evaluate(() => [...document.querySelectorAll('#nav-dist, #nav-stats b, #nav-buttons')].every((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight && e.scrollWidth <= e.clientWidth + 1; })), `${name}: something is cut off`);
  await p.shot(name);
  assert.deepEqual(p.errors, []);
}
await browser.close();
server.close();
console.log(`ok: ${said.length} prompts after resuming, pictures in ${out}`);

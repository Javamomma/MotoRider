// Simulated drives over real routes: one GPS fix a second, with the noise, gaps, wrong turns and stops of a real ride.
// Used by the tests here and, through scripts/guidance-vectors.mjs, to check the Android and iPhone copies of the guidance.
import fs from 'node:fs';
import { cumulative, bearing, destination } from '../js/geo.js';

const dir = new URL('./fixtures/live/', import.meta.url);
export const fixtures = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
  const fx = JSON.parse(fs.readFileSync(new URL(f, dir)));
  return { name: f.replace('.json', ''), route: { points: fx.points, maneuvers: fx.maneuvers, km: fx.km, seconds: fx.seconds } };
});

/** Small seeded random generator, so every drive is the same every time. */
function rng(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function along(route, cum, m) {
  let i = 0, hi = cum.length - 1;
  while (i < hi - 1) { const mid = (i + hi) >> 1; if (cum[mid] <= m) i = mid; else hi = mid; }
  const a = route.points[i], b = route.points[i + 1];
  const f = Math.min(1, (m - cum[i]) / (cum[i + 1] - cum[i] || 1));
  return { p: [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f], heading: bearing(a, b) };
}

/**
 * opts: speed (m/s), noise (m), gap [fromM, toM] with no signal, wrong [atM, metres] a wrong turn and back,
 * from (start part-way), stopAt (stand still for a minute). Fixes are [lat, lon, speed, heading, accuracy].
 */
export function drive(route, { speed = 20, noise = 6, gap, wrong, from = 0, stopAt, seed = 1 } = {}) {
  const cum = cumulative(route.points), total = cum[cum.length - 1], rand = rng(seed);
  const fixes = [];
  const fix = (p, v, h) => {
    const q = noise ? destination(p, rand() * 360, rand() * noise) : p;
    // Standing still there is no heading; now and then the phone reports a very vague position.
    fixes.push([+q[0].toFixed(6), +q[1].toFixed(6), +v.toFixed(2), v < 1 ? null : Math.round(h + (rand() - 0.5) * 10 + 360) % 360, rand() < 0.01 ? 400 : Math.round(4 + rand() * 12)]);
  };
  let m = from, wrongDone = false, stopped = false;
  while (m < total) {
    const { p, heading } = along(route, cum, m);
    if (!(gap && m > gap[0] && m < gap[1])) fix(p, speed, heading);
    if (stopAt && !stopped && m >= stopAt) { stopped = true; for (let i = 0; i < 60; i++) fix(p, 0, heading); }
    if (wrong && !wrongDone && m >= wrong[0]) {
      wrongDone = true;
      const h = heading + 90, n = Math.ceil(wrong[1] / speed);
      for (let i = 1; i <= n; i++) fix(destination(p, h, i * speed), speed, h);
      for (let i = n - 1; i >= 0; i--) fix(destination(p, h, i * speed), speed, h + 180);
    }
    m += speed * (0.85 + rand() * 0.3);
  }
  for (let i = 0; i < 5; i++) fix(route.points[route.points.length - 1], 0, 0);
  return fixes;
}

export const scenarios = (total) => ({
  'steady ride': {},
  'fast, poor signal': { speed: 31, noise: 25, seed: 2 },
  'slow, stops for a minute': { speed: 11, stopAt: total * 0.4, seed: 3 },
  'wrong turn and back': { wrong: [total * 0.37, 900], seed: 4 },
  'tunnel': { gap: [total * 0.5, total * 0.5 + 2500], seed: 5 },
  'joins part-way': { from: total * 0.3, seed: 6 },
});

export const toFix = ([lat, lon, speed, heading, accuracy]) => [[lat, lon], { speed, heading, accuracy }];

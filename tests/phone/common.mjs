import fs from 'node:fs';
import { cumulative, encodePolyline } from '../../js/geo.js';
import { shareUrl } from '../../js/share.js';
import { Guidance } from '../../js/nav.js';
import { along } from '../drives.mjs';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fx = JSON.parse(fs.readFileSync(new URL('../fixtures/live/with-stop.json', import.meta.url)));
export const route = { points: fx.points, maneuvers: fx.maneuvers, km: fx.km, seconds: fx.seconds };
export const cum = cumulative(route.points);
export const total = cum[cum.length - 1];
export const at = (m) => along(route, cum, Math.min(m, total));

/** Script for the page: opens the recorded ride (the routing server's answer is the recorded one) and taps Ride. */
export function rideScript() {
  const trip = { summary: { length: route.km, time: route.seconds }, legs: [{ shape: encodePolyline(route.points, 6), maneuvers: route.maneuvers.map((m) => ({ type: m.type, instruction: m.instruction, verbal_transition_alert_instruction: m.alert, verbal_pre_transition_instruction: m.pre, street_names: [m.street], length: m.km, time: m.seconds, begin_shape_index: m.idx })) }] };
  const hash = new URL(shareUrl({ name: 'Test ride', locations: fx.locations, prefs: {} }, 'https://x.test/')).hash;
  return `(() => {
    const real = window.fetch;
    window.fetch = (url, init) => String(url).endsWith('/route') ? Promise.resolve(new Response(${JSON.stringify(JSON.stringify({ trip }))}, { headers: { 'Content-Type': 'application/json' } })) : real(url, init);
    location.hash = ${JSON.stringify(hash)};
    const wait = setInterval(() => { if (!document.querySelector('#results').hidden) { clearInterval(wait); document.querySelector('#btn-go').click(); } }, 300);
    return 'ok';
  })()`;
}

/** The turn prompts a perfect guide speaks up to `metres`, at this speed. */
export function expectedTurns(speed, metres) {
  const g = new Guidance(route), out = [];
  for (let m = 0; m <= metres; m += speed) {
    const { p, heading } = at(m);
    const u = g.update(p, { speed, heading, accuracy: 5 });
    if (u.cue === 'turn') out.push(u.speak);
  }
  return out;
}

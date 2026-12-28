// Turn-by-turn guidance: tracks progress along a route from GPS fixes and decides what to say and when.
//
// This logic exists three times, because a locked phone freezes web pages: here (website and what the screen shows),
// in android/…/Guidance.java and in ios/App/App/Guidance.swift (what is spoken in the apps). They must behave the same:
// scripts/guidance-vectors.mjs records this one on simulated drives and the other two are tested against it.
// Change all three together.

import { cumulative } from './geo.js';

const OFF_ROUTE_M = 80;
const MAX_TOLERANCE_M = 150; // a fix vaguer than this says nothing about the road we are on
const OFF_ROUTE_FIXES = 3;
const BEHIND_M = 60;
const SKIP_AHEAD_M = 1500;
const M_PER_DEG = (6371008.8 * Math.PI) / 180;

/** Warn early enough to brake calmly at the speed being ridden (m/s). */
export const lateAlertM = (speed) => Math.min(300, Math.max(120, (speed || 0) * 8));
export const earlyAlertM = (speed) => Math.min(1600, Math.max(800, (speed || 0) * 35));

const isArrival = (m) => m.type >= 4 && m.type <= 6;

export class Guidance {
  /** opts: units 'mi'|'km'; opening: first words spoken; along: metres already ridden (when resuming). */
  constructor(route, { units = 'mi', opening = 'Ride started.', along = 0 } = {}) {
    this.route = route;
    this.units = units;
    this.opening = opening;
    this.cum = cumulative(route.points);
    this.total = this.cum[this.cum.length - 1];
    this.at = route.maneuvers.map((m) => this.cum[Math.min(m.idx, this.cum.length - 1)]);
    this.along = along;
    this.joined = false; // has been on the route at least once
    this.opened = false;
    this.offCount = 0;
    this.farCount = 0;
    this.farAlong = 0;
    this.wasOff = false;
    this.arrived = false;
    this.early = new Set();
    this.late = new Set();
    this.turns = 0; // turns ridden through, and how many of them were announced
    this.announced = 0;
  }

  /** Index of the route point at or just before the current position. */
  get idx() {
    let lo = 0, hi = this.cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (this.cum[mid] <= this.along) lo = mid; else hi = mid - 1;
    }
    return lo;
  }

  /** Closest place on the road between fromM and toM along the route, preferring places near where we already are. */
  match(p, fromM, toM, perMetre, maxPenalty, heading) {
    const pts = this.route.points;
    const kx = Math.cos((p[0] * Math.PI) / 180) * M_PER_DEG;
    let cost = Infinity, distance = Infinity, along = -1;
    for (let i = 0; i < pts.length - 1; i++) {
      if (this.cum[i + 1] < fromM) continue;
      if (this.cum[i] > toM) break;
      const ax = (pts[i][1] - p[1]) * kx, ay = (pts[i][0] - p[0]) * M_PER_DEG;
      const dx = (pts[i + 1][1] - pts[i][1]) * kx, dy = (pts[i + 1][0] - pts[i][0]) * M_PER_DEG;
      const len2 = dx * dx + dy * dy;
      if (heading != null && len2 > 0) {
        const road = (Math.atan2(dx, dy) * 180) / Math.PI;
        const diff = Math.abs(((road - heading + 540) % 360 + 360) % 360 - 180);
        if (diff > 60) continue;
      }
      const t = len2 > 0 ? Math.min(1, Math.max(0, -(ax * dx + ay * dy) / len2)) : 0;
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      const a = this.cum[i] + t * (this.cum[i + 1] - this.cum[i]);
      const c = d + Math.min(maxPenalty, Math.abs(a - this.along) * perMetre);
      if (c < cost) { cost = c; distance = d; along = a; }
    }
    return { distance, along };
  }

  /**
   * Feed a GPS fix: position [lat, lon], and speed (m/s), heading (degrees) and accuracy (m) when known. Returns
   * { idx, along, distanceToRoute, next, nextIndex, distanceToNext, remainingM, offRoute, now, arrived, speak, cue }.
   * cue says what kind of prompt `speak` is: start, soon, turn, off, back or arrive (null when silent).
   */
  update(p, { speed = null, heading = null, accuracy = null } = {}) {
    const v = speed > 0 ? speed : 0;
    const before = this.along;
    let distanceToRoute = Infinity;
    if (!(accuracy > MAX_TOLERANCE_M)) {
      const tol = Math.max(OFF_ROUTE_M, accuracy || 0);
      // Look only a little way ahead, so road that is ridden twice (loops, out-and-back) can't make us jump.
      const near = this.match(p, this.along - BEHIND_M, this.along + Math.max(250, v * 10), 0.05, 60, null);
      distanceToRoute = near.distance;
      if (near.distance <= tol) {
        this.settle(Math.max(this.along, near.along));
      } else {
        // Not where expected: a gap in the signal, a short cut, joining part-way, or off the route.
        this.offCount++;
        const far = this.match(p, 0, this.total, 0.002, 60, v >= 3 ? heading : null);
        if (far.distance <= tol) {
          const ahead = far.along - this.along;
          this.farCount = this.farCount > 0 && Math.abs(far.along - this.farAlong) < 300 ? this.farCount + 1 : 1;
          this.farAlong = far.along;
          if (!this.joined || (ahead >= 0 && ahead <= SKIP_AHEAD_M) || this.farCount >= OFF_ROUTE_FIXES) {
            distanceToRoute = far.distance;
            this.rejoin(far.along);
          }
        } else {
          this.farCount = 0;
        }
      }
    }
    const offRoute = this.offCount >= OFF_ROUTE_FIXES || (!this.joined && this.offCount > 0);

    const ms = this.route.maneuvers;
    let nextIndex = this.at.findIndex((a) => a > this.along + 1);
    if (nextIndex < 0) nextIndex = ms.length - 1;
    for (let i = 1; i < ms.length - 1; i++) {
      if (this.at[i] > before + 1 && this.at[i] <= this.along + 1) {
        this.turns++;
        if (this.late.has(i)) this.announced++;
      }
    }
    const next = ms[nextIndex];
    const distanceToNext = Math.max(0, this.at[nextIndex] - this.along);
    const remainingM = Math.max(0, this.total - this.along);
    const last = nextIndex === ms.length - 1;
    const now = !offRoute && distanceToNext <= lateAlertM(v);

    let speak = null, cue = null;
    if (!this.opened) {
      this.opened = true;
      cue = 'start';
      if (offRoute) speak = `${this.opening} Head for the start of the route.`;
      else if (now && !last) speak = `${this.opening} ${this.sayTurn(nextIndex, v)}`;
      else if (this.along < 50) speak = `${this.opening} ${ms[0].pre}`;
      else {
        speak = `${this.opening} ${this.describe(nextIndex, distanceToNext, now, v)}`;
        if (distanceToNext <= earlyAlertM(v)) this.early.add(nextIndex);
      }
    } else if (offRoute) {
      if (!this.wasOff && this.joined) { cue = 'off'; speak = 'You are off the route.'; }
    } else if (last && remainingM < 40) {
      if (!this.arrived) { this.arrived = true; cue = 'arrive'; speak = 'You have arrived. Enjoy!'; }
    } else if (now && !last && !this.late.has(nextIndex)) {
      cue = 'turn';
      speak = this.sayTurn(nextIndex, v);
    } else if (this.wasOff) {
      cue = 'back';
      speak = `Back on the route. ${this.describe(nextIndex, distanceToNext, now, v)}`;
      if (distanceToNext <= earlyAlertM(v)) this.early.add(nextIndex);
    } else if (distanceToNext <= earlyAlertM(v) && distanceToNext > lateAlertM(v) * 2 && !this.early.has(nextIndex)) {
      this.early.add(nextIndex);
      cue = 'soon';
      speak = this.describe(nextIndex, distanceToNext, false);
    }
    this.wasOff = offRoute;
    return { idx: this.idx, along: this.along, distanceToRoute, next, nextIndex, distanceToNext, remainingM, offRoute, now, arrived: this.arrived, speak, cue };
  }

  settle(along) {
    this.along = along;
    this.joined = true;
    this.offCount = 0;
    this.farCount = 0;
  }

  /** Back on the route somewhere else. Turns that lie ahead again are announced again. */
  rejoin(along) {
    for (const set of [this.early, this.late]) for (const i of set) if (this.at[i] > along) set.delete(i);
    this.settle(along);
  }

  /** Last of the turns that come so close after turn i (two seconds' riding) that there is no time to announce them apart. */
  groupEnd(i, speed) {
    const gap = Math.max(35, speed * 2);
    let j = i;
    while (j + 1 < this.at.length && this.at[j + 1] - this.at[j] <= gap) j++;
    return j;
  }

  /** What to say at the turn, together with the ones right behind it (a roundabout's exit, leaving a stop just reached). */
  turnText(i, speed) {
    const ms = this.route.maneuvers;
    let text = ms[i].pre;
    for (let j = i + 1; j <= this.groupEnd(i, speed); j++) {
      // "Turn right. Then turn left onto Elm." already includes the next one.
      if (!ms[j - 1].pre.includes(' Then ')) text += ` ${ms[j].pre}`;
    }
    return text;
  }

  sayTurn(i, speed) {
    for (let j = i; j <= this.groupEnd(i, speed); j++) { this.late.add(j); this.early.add(j); }
    return this.turnText(i, speed);
  }

  /** The coming turn in words, at any distance. Also used to catch the rider up after a phone call. */
  describe(i, distance, now, speed = 0) {
    const m = this.route.maneuvers[i];
    if (now && !isArrival(m)) return this.turnText(i, speed);
    return `In ${spokenDistance(distance, this.units)}, ${lowerFirst(m.alert)}`;
  }
}

const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);

/** One decimal, dropped when it is zero, so every platform words it the same. */
const oneDecimal = (x) => {
  const tenths = Math.round(x * 10);
  return tenths % 10 === 0 ? String(tenths / 10) : `${Math.floor(tenths / 10)}.${tenths % 10}`;
};
const counted = (n, unit) => `${n} ${unit}${n === '1' ? '' : 's'}`;

export function spokenDistance(m, units = 'mi') {
  if (units === 'km') return m >= 950 ? counted(oneDecimal(m / 1000), 'kilometer') : `${Math.max(50, Math.round(m / 50) * 50)} meters`;
  const mi = m / 1609.344;
  if (mi >= 0.6) return counted(oneDecimal(mi), 'mile');
  if (mi >= 0.4) return 'half a mile';
  if (mi >= 0.2) return 'a quarter mile';
  return `${Math.max(100, Math.round((m * 3.28084) / 100) * 100)} feet`;
}

/** Arrow glyph for a Valhalla maneuver type. */
export function maneuverIcon(type) {
  const map = {
    1: '⬆', 2: '↗', 3: '↖', 4: '🏁', 5: '🏁', 6: '🏁', 7: '⬆', 8: '⬆', 9: '↗', 10: '➡', 11: '↘',
    12: '↩', 13: '↩', 14: '↙', 15: '⬅', 16: '↖', 17: '⬆', 18: '↗', 19: '↖', 20: '↗', 21: '↖',
    22: '⬆', 23: '↗', 24: '↖', 25: '⤴', 26: '⟳', 27: '⟳', 28: '⛴', 29: '⛴',
  };
  return map[type] || '⬆';
}

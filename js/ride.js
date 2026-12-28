// The ride itself: where position fixes come from and who speaks.
//
// In the installed apps a native "Ride" service does both, so guidance carries on with the phone locked
// (RideService.java on Android, RideSession.swift on iPhone). On the website the browser does, with the screen kept on.
// Either way the page gets each fix through onFix({ lat, lon, speed, heading, accuracy, along? }).

/** What the native guidance needs to know about a route. */
export const nativeRoute = (route) => ({
  coords: route.points.flat(),
  maneuvers: route.maneuvers.map(({ type, idx, instruction, alert, pre }) => ({ type, idx, instruction, alert: alert || instruction, pre: pre || instruction })),
});

export class NativeRide {
  constructor(plugin, { onFix, onStopped, onSignal }) {
    this.plugin = plugin;
    this.speaks = true;
    this.on = { fix: onFix, stopped: onStopped, signal: onSignal };
    this.handles = [];
  }

  async listen() {
    for (const [event, fn] of Object.entries(this.on)) if (fn) this.handles.push(await this.plugin.addListener(event, fn));
  }

  /** Resolves to { warnings: [text] }; rejects when the phone won't share its location. */
  async start(route, { name = '', units = 'mi', muted = false, opening = 'Ride started.', along = 0 } = {}) {
    await this.listen();
    try {
      return await this.plugin.start({ route: nativeRoute(route), name, units, muted, opening, along });
    } catch (e) {
      this.release();
      throw e;
    }
  }

  /** A new route during the ride: the service, its permissions and its log carry on. */
  replace(route, opts) { return this.plugin.start({ route: nativeRoute(route), along: 0, ...opts, replace: true }); }
  /** The page was reloaded while the service kept riding. */
  attach() { return this.listen(); }
  setMuted(muted) { return this.plugin.setMuted({ muted }); }
  say() { /* the service speaks for itself */ }

  /** Resolves to the ride's log: { seconds, metres, turns, announced, spoken, longestGapS, batteryStart, batteryEnd }. */
  async stop() {
    this.release();
    return this.plugin.stop();
  }

  release() {
    for (const h of this.handles) h.remove();
    this.handles = [];
  }
}

const CHIMES = { start: 'turn', soon: null, turn: 'turn', off: 'off', back: 'turn', arrive: 'turn' };

export class WebRide {
  constructor({ onFix, onSignal }) {
    this.speaks = false;
    this.onFix = onFix;
    this.onSignal = onSignal;
    this.sounds = {};
  }

  async start(route, { muted = false } = {}) {
    if (!navigator.geolocation) throw new Error('GPS is not available on this device');
    this.muted = muted;
    this.began = Date.now();
    this.lastFix = 0;
    this.gap = 0;
    this.spoken = 0;
    // Phones only let a page make sound if it starts during a tap, and this runs inside the tap on Ride.
    for (const s of ['turn', 'off']) {
      this.sounds[s] = new Audio(`sounds/${s}.wav`);
      this.sounds[s].preload = 'auto';
    }
    if (!muted) {
      this.sounds.turn.play().catch(() => {});
      if ('speechSynthesis' in window) speechSynthesis.speak(new SpeechSynthesisUtterance(' '));
    }
    this.battery = await batteryLevel();
    this.batteryStart = this.battery;
    this.watch = navigator.geolocation.watchPosition((pos) => {
      const c = pos.coords, t = Date.now();
      if (this.lastFix) this.gap = Math.max(this.gap, (t - this.lastFix) / 1000);
      this.lastFix = t;
      this.onFix({ lat: c.latitude, lon: c.longitude, speed: c.speed, heading: Number.isFinite(c.heading) ? c.heading : null, accuracy: c.accuracy });
    }, (e) => this.onSignal({ lost: true, denied: e.code === 1 }), { enableHighAccuracy: true, maximumAge: 1000, timeout: 20000 });
    return { warnings: [] };
  }

  async replace() { /* same watch, new route: nothing to change */ }

  setMuted(muted) {
    this.muted = muted;
    if (muted) this.hush();
  }

  hush() {
    clearTimeout(this.pending);
    if ('speechSynthesis' in window) speechSynthesis.cancel();
  }

  say(text, cue) {
    if (cue === 'turn') navigator.vibrate?.([180, 90, 180]);
    if (cue === 'off') navigator.vibrate?.([700]);
    if (this.muted || !text) return;
    const speak = () => {
      if (!('speechSynthesis' in window) || this.muted) return;
      speechSynthesis.speak(new SpeechSynthesisUtterance(text));
      this.spoken++;
    };
    if (cue !== 'soon') this.hush();
    const chime = this.sounds[CHIMES[cue]];
    if (!chime) return speak();
    chime.currentTime = 0;
    chime.play().catch(() => {});
    this.pending = setTimeout(speak, 650);
  }

  async stop() {
    navigator.geolocation.clearWatch(this.watch);
    this.hush();
    return { seconds: (Date.now() - this.began) / 1000, spoken: this.spoken, longestGapS: this.gap, batteryStart: this.batteryStart, batteryEnd: await batteryLevel() };
  }
}

/** 0..100, or null where the browser won't say (iPhone). */
async function batteryLevel() {
  try { return Math.round((await navigator.getBattery()).level * 100); } catch { return null; }
}

// ---------- the ride in progress, kept so it can be picked up after a crash, a reload or a flat battery ----------
const KEY = 'zama.ride.v1';
const KEEP_MS = 12 * 3600 * 1000;

export const rideInProgress = {
  save(ride, storage = globalThis.localStorage) {
    try { storage.setItem(KEY, JSON.stringify({ ...ride, at: Date.now() })); } catch { /* storage full or blocked */ }
  },
  /** Position is written on its own, so the whole route isn't rewritten through the ride. */
  progress(along, storage = globalThis.localStorage) {
    try { storage.setItem(`${KEY}.along`, JSON.stringify({ along: Math.round(along), at: Date.now() })); } catch { /* ignore */ }
  },
  load(storage = globalThis.localStorage, now = Date.now()) {
    try {
      const ride = JSON.parse(storage.getItem(KEY));
      if (!ride?.route?.points?.length) return null;
      const p = JSON.parse(storage.getItem(`${KEY}.along`)) || { along: 0, at: ride.at };
      return now - Math.max(p.at, ride.at) < KEEP_MS ? { ...ride, along: p.along } : null;
    } catch { return null; }
  },
  clear(storage = globalThis.localStorage) {
    try { storage.removeItem(KEY); storage.removeItem(`${KEY}.along`); } catch { /* ignore */ }
  },
};

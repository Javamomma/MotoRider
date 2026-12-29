import { planRide, requestRoutes, DEFAULT_ENDPOINT } from './routing.js';
import { twistLabel, nearestIndex, bearing, sunElevation } from './geo.js';
import { Guidance, maneuverIcon } from './nav.js';
import { shareUrl, rideFromHash, toGpx, savedRides } from './share.js';
import { HudPublisher, toNavFrame, iconFor, roundDist } from './hudframe.js';
import { arrowSvg, formatDist, streetOf } from './hudview.js';
import { NativeRide, WebRide, rideInProgress } from './ride.js';
import { findUpdate, skipUpdate, DOWNLOAD } from './update.js';

const L = window.L;
// Inside the installed app (Capacitor) the page is served from the phone itself, so links to share point at the website.
const NATIVE = !!window.Capacitor?.isNativePlatform?.();
const SHARE_BASE = NATIVE ? 'https://javamomma.github.io/MotoRider/' : location.href;
const $ = (s) => document.querySelector(s);

/** The app's own ride service (js/ride.js); null on the website. */
const ridePlugin = () => (NATIVE && window.Capacitor.Plugins?.Ride) || null;

// ---------- settings ----------
const SETTINGS_KEY = 'motorider.settings.v1';
const settings = Object.assign({ units: 'mi', tiles: 'osm', endpoint: '', hudUrl: '', hudKey: '', reroute: 'auto' }, (() => {
  try { return JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}; } catch { return {}; }
})());
const saveSettings = () => { try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); } catch { /* ignore */ } };
const endpoint = () => settings.endpoint.trim() || DEFAULT_ENDPOINT;

// ---------- formatting ----------
const fmtDist = (m) => {
  if (settings.units === 'km') return m >= 1000 ? `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km` : `${Math.round(m / 10) * 10} m`;
  const mi = m / 1609.344;
  return mi >= 0.2 ? `${mi.toFixed(mi < 10 ? 1 : 0)} mi` : `${Math.round((m * 3.28084) / 50) * 50} ft`;
};
const fmtTime = (s) => {
  const h = Math.floor(s / 3600), min = Math.round((s % 3600) / 60);
  return h ? `${h} h ${min} min` : `${min} min`;
};
const kmToUnit = (km) => (settings.units === 'km' ? km : km / 1.609344);
const unitToKm = (v) => (settings.units === 'km' ? v : v * 1.609344);
const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), ms);
}
function status(msg, isError = false) {
  const s = $('#status');
  s.textContent = msg || '';
  s.classList.toggle('error', isError);
}

// ---------- map ----------
const map = L.map('map', { zoomControl: false, attributionControl: true }).setView([39.5, -98.35], 4);
L.control.zoom({ position: 'bottomleft' }).addTo(map);
const tileLayers = {
  osm: L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
  }),
  topo: L.tileLayer('https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17, subdomains: 'abc', attribution: '© OpenStreetMap, SRTM | © <a href="https://opentopomap.org">OpenTopoMap</a>',
  }),
};
let currentTiles = null;
function applyTiles() {
  if (currentTiles) map.removeLayer(currentTiles);
  currentTiles = (tileLayers[settings.tiles] || tileLayers.osm).addTo(map);
}
applyTiles();
map.attributionControl.addAttribution('Routing © <a href="https://valhalla.github.io/valhalla/">Valhalla</a> / FOSSGIS');

const routeLayer = L.layerGroup().addTo(map);
const pinLayer = L.layerGroup().addTo(map);
let meMarker = null;
let myPos = null;

/** A dot, or while riding an arrow pointing the way we are going (north is up). */
function showMe(p, heading = null, speed = 0) {
  myPos = p;
  const riding = document.body.classList.contains('riding');
  if (meMarker && meMarker.riding !== riding) { map.removeLayer(meMarker); meMarker = null; }
  if (!meMarker) {
    const icon = riding
      ? L.divIcon({ className: '', html: '<div class="me-arrow"><svg viewBox="-50 -50 100 100"><path d="M0 -38 L30 34 L0 18 L-30 34 Z" fill="#1c1b19" stroke="#f5ecd7" stroke-width="7" stroke-linejoin="round"/></svg></div>', iconSize: [52, 52] })
      : L.divIcon({ className: '', html: '<div class="me-dot"></div>', iconSize: [18, 18] });
    meMarker = L.marker(p, { icon, interactive: false, zIndexOffset: 1000 }).addTo(map);
    meMarker.riding = riding;
  } else meMarker.setLatLng(p);
  // Standing still, the phone's heading wanders: keep the last one.
  if (riding && heading != null && speed > 1) meMarker.getElement().querySelector('svg').style.transform = `rotate(${heading}deg)`;
}

async function locateOnce() {
  const plugin = ridePlugin();
  if (plugin?.locate) {
    const { lat, lon } = await plugin.locate();
    showMe([lat, lon]);
    return [lat, lon];
  }
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('Location is not available on this device.'));
    navigator.geolocation.getCurrentPosition(
      (pos) => { const p = [pos.coords.latitude, pos.coords.longitude]; showMe(p); resolve(p); },
      () => reject(new Error('Could not get your location. Allow location access for this site.')),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 },
    );
  });
}

// ---------- planner state ----------
const state = {
  mode: 'ab',
  stops: [{ me: true, name: 'My location' }, {}],
  twist: 1,
  routes: [],
  selected: 0,
  rideName: '',
};

const stopLabel = (i, n) => (state.mode === 'loop' ? 'start' : i === 0 ? 'start' : i === n - 1 ? 'end' : 'mid');

function renderStops() {
  const box = $('#stops');
  box.innerHTML = '';
  const list = state.mode === 'loop' ? state.stops.slice(0, 1) : state.stops;
  list.forEach((s, i) => {
    const kind = stopLabel(i, list.length);
    const row = document.createElement('div');
    row.className = 'stop';
    const placeholder = kind === 'start' ? 'Start (or tap ◎ for my location)' : kind === 'end' ? 'Where to?' : 'Stop along the way';
    row.innerHTML = `
      <span class="dot ${kind}">${kind === 'start' ? 'A' : kind === 'end' ? 'B' : i}</span>
      <input type="text" autocomplete="off" enterkeyhint="search" placeholder="${placeholder}" value="${esc(s.name || '')}">
      ${i === 0 ? '<button class="icon me" title="Use my location" aria-label="Use my location">◎</button>' : ''}
      ${kind === 'mid' ? '<button class="icon rm" title="Remove stop" aria-label="Remove stop">✕</button>' : ''}`;
    const input = row.querySelector('input');
    attachSearch(input, row, (place) => { state.stops[i] = place; renderPins(); });
    input.addEventListener('input', () => { state.stops[i] = { name: input.value }; });
    row.querySelector('.me')?.addEventListener('click', () => { state.stops[0] = { me: true, name: 'My location' }; renderStops(); });
    row.querySelector('.rm')?.addEventListener('click', () => { state.stops.splice(i, 1); renderStops(); renderPins(); });
    box.appendChild(row);
  });
  $('#btn-add-stop').hidden = state.mode === 'loop' || state.stops.length >= 7;
}

function renderPins() {
  pinLayer.clearLayers();
  const list = state.mode === 'loop' ? state.stops.slice(0, 1) : state.stops;
  list.forEach((s, i) => {
    if (s.lat == null || s.me) return;
    const kind = stopLabel(i, list.length);
    const label = kind === 'start' ? 'A' : kind === 'end' ? 'B' : i;
    L.marker([s.lat, s.lon], { icon: L.divIcon({ className: '', html: `<div class="pin ${kind}"><span>${label}</span></div>`, iconSize: [28, 28], iconAnchor: [14, 28] }) }).addTo(pinLayer);
  });
}

// ---------- place search (Photon, OSM-based, allows type-ahead) ----------
function attachSearch(input, row, onPick) {
  let timer, ctrl;
  const close = () => row.querySelector('.suggest')?.remove();
  input.addEventListener('input', () => {
    clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 3) return close();
    timer = setTimeout(async () => {
      ctrl?.abort();
      ctrl = new AbortController();
      const c = map.getCenter();
      try {
        const url = `https://photon.komoot.io/api/?limit=5&lang=en&q=${encodeURIComponent(q)}&lat=${c.lat.toFixed(3)}&lon=${c.lng.toFixed(3)}`;
        const data = await (await fetch(url, { signal: ctrl.signal })).json();
        showSuggestions(data.features || []);
      } catch (e) {
        if (e.name !== 'AbortError') close();
      }
    }, 350);
  });
  input.addEventListener('blur', () => setTimeout(close, 200));
  function showSuggestions(features) {
    close();
    if (!features.length) return;
    const ul = document.createElement('ul');
    ul.className = 'suggest';
    for (const f of features) {
      const p = f.properties;
      const title = p.name || [p.housenumber, p.street].filter(Boolean).join(' ') || p.city || 'Unnamed place';
      const sub = [p.city !== title ? p.city : null, p.state, p.country].filter(Boolean).join(', ');
      const li = document.createElement('li');
      li.tabIndex = 0;
      li.innerHTML = `${esc(title)}<small>${esc(sub)}</small>`;
      const pick = () => {
        const [lon, lat] = f.geometry.coordinates;
        input.value = title;
        onPick({ lat, lon, name: title });
        close();
        map.setView([lat, lon], Math.max(map.getZoom(), 11));
      };
      li.addEventListener('mousedown', (e) => { e.preventDefault(); pick(); });
      li.addEventListener('keydown', (e) => e.key === 'Enter' && pick());
      ul.appendChild(li);
    }
    row.appendChild(ul);
  }
}

// ---------- tap map to place stops ----------
map.on('click', (e) => {
  if (navState) return;
  const p = { lat: e.latlng.lat, lon: e.latlng.lng, name: `Dropped pin` };
  const div = document.createElement('div');
  div.className = 'row';
  const add = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = () => { fn(); map.closePopup(); renderStops(); renderPins(); }; div.appendChild(b); };
  if (state.mode === 'loop') {
    add('Start loop here', () => (state.stops[0] = p));
  } else {
    add('Ride here', () => (state.stops[state.stops.length - 1] = p));
    add('Start here', () => (state.stops[0] = p));
    add('Add as stop', () => state.stops.splice(state.stops.length - 1, 0, p));
  }
  L.popup().setLatLng(e.latlng).setContent(div).openOn(map);
});

// ---------- planner controls ----------
function setMode(m) {
  state.mode = m;
  $('#mode-ab').classList.toggle('on', m === 'ab');
  $('#mode-loop').classList.toggle('on', m === 'loop');
  $('#loop-opts').hidden = m !== 'loop';
  $('#detour-wrap').hidden = m === 'loop';
  if (m === 'ab' && state.stops.length < 2) state.stops.push({});
  renderStops();
  renderPins();
}
$('#mode-ab').onclick = () => setMode('ab');
$('#mode-loop').onclick = () => setMode('loop');
$('#btn-add-stop').onclick = () => { state.stops.splice(state.stops.length - 1, 0, {}); renderStops(); };
$('#btn-collapse').onclick = () => {
  const c = $('#planner').classList.toggle('collapsed');
  $('#btn-collapse').textContent = c ? '▾' : '▴';
};
document.querySelectorAll('#twist-seg button').forEach((b) => (b.onclick = (e) => {
  e.preventDefault();
  state.twist = +b.dataset.v;
  document.querySelectorAll('#twist-seg button').forEach((x) => x.classList.toggle('on', x === b));
}));
const loopLen = $('#loop-len');
const updateLoopOut = () => ($('#loop-len-out').textContent = `${loopLen.value} ${settings.units}`);
loopLen.oninput = updateLoopOut;
$('#detour').oninput = () => ($('#detour-out').textContent = `+${$('#detour').value}%`);

const prefs = () => ({
  avoidHighways: $('#pref-hwy').checked,
  pavedOnly: $('#pref-paved').checked,
  avoidTolls: $('#pref-toll').checked,
});

async function resolveStops(list) {
  const out = [];
  for (const s of list) {
    if (s.me) {
      const p = myPos || (await locateOnce());
      out.push({ lat: p[0], lon: p[1], name: 'My location' });
    } else if (s.lat != null) {
      out.push(s);
    } else if (s.name && s.name.trim()) {
      throw new Error(`Pick "${s.name}" from the suggestions, or tap the map to set it.`);
    } else {
      throw new Error(state.mode === 'loop' ? 'Choose where the loop starts.' : 'Choose where you want to ride to.');
    }
  }
  return out;
}

$('#btn-plan').onclick = async () => {
  const btn = $('#btn-plan');
  btn.disabled = true;
  try {
    status('Finding your location…');
    const list = state.mode === 'loop' ? state.stops.slice(0, 1) : state.stops.filter((s, i) => i === 0 || i === state.stops.length - 1 || s.lat != null);
    const stops = await resolveStops(list);
    status('Scouting twisty roads…');
    const routes = await planRide({
      mode: state.mode,
      stops,
      loopKm: unitToKm(+loopLen.value),
      direction: $('#loop-dir').value === '' ? null : +$('#loop-dir').value,
      twistLevel: state.twist,
      maxDetour: 1 + +$('#detour').value / 100,
      prefs: prefs(),
      endpoint: endpoint(),
      onProgress: (i, n) => status(`Scouting twisty roads… ${Math.round((i / n) * 100)}%`),
    });
    status('');
    state.rideName = state.mode === 'loop' ? `${Math.round(+loopLen.value)} ${settings.units} loop from ${stops[0].name}` : `${stops[0].name} → ${stops[stops.length - 1].name}`;
    showRoutes(routes, prefs());
    $('#planner').classList.add('collapsed');
    $('#btn-collapse').textContent = '▾';
  } catch (e) {
    status(e.message, true);
  } finally {
    btn.disabled = false;
  }
};

// ---------- results ----------
let lastPrefs = {};

function twistBadge(t) {
  const label = twistLabel(t);
  const cls = t >= 200 ? 't3' : t >= 110 ? 't2' : 't1';
  return `<span class="badge ${cls}">${label}</span>`;
}

function showRoutes(routes, p) {
  state.routes = routes;
  state.selected = 0;
  lastPrefs = p;
  $('#results').hidden = false;
  $('#turns').hidden = true;
  $('#more').hidden = true;
  drawRoutes(true);
}

function drawRoutes(fit = false) {
  routeLayer.clearLayers();
  const opts = $('#options');
  opts.innerHTML = '';
  state.routes.forEach((r, i) => {
    const on = i === state.selected;
    const line = L.polyline(r.points, { color: on ? '#e3a72f' : '#8a8477', weight: on ? 6 : 4, opacity: on ? 0.95 : 0.6 });
    if (on) L.polyline(r.points, { color: '#000', weight: 9, opacity: 0.35 }).addTo(routeLayer);
    line.on('click', () => { state.selected = i; drawRoutes(); });
    line.addTo(routeLayer);
    if (!on) line.bringToBack();

    const el = document.createElement('div');
    el.className = `opt${on ? ' on' : ''}`;
    const hwy = Math.round(r.highwayShare * 100);
    el.innerHTML = `
      <div class="t"><span>${state.routes.length > 1 ? `Option ${i + 1}` : 'Your ride'} ${twistBadge(r.twist)}</span><span>${fmtDist(r.km * 1000)}</span></div>
      <div class="s"><span>⏱ ${fmtTime(r.seconds)}</span><span>〰 ${Math.round(r.twist)}°/km of curves</span><span>${hwy ? `🛣 ~${hwy}% highway` : '🛣 no highways'}</span>${r.roughShare > 0.01 ? `<span>⚠ some rough road</span>` : ''}${r.overlap > 0.12 ? `<span>⚠ doubles back on ${Math.round(r.overlap * 100)}%</span>` : ''}${r.hasToll ? '<span>💲 tolls</span>' : ''}</div>`;
    el.onclick = () => { state.selected = i; drawRoutes(); };
    opts.appendChild(el);
  });
  const sel = state.routes[state.selected];
  if (fit && sel) map.fitBounds(L.latLngBounds(sel.points), { paddingTopLeft: [20, 90], paddingBottomRight: [20, 260] });
  renderTurns();
}

function renderTurns() {
  const r = state.routes[state.selected];
  const ol = $('#turns');
  ol.innerHTML = '';
  if (!r) return;
  for (const m of r.maneuvers) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="ico">${maneuverIcon(m.type)}</span><span>${esc(m.instruction)}</span><span class="d">${m.km ? fmtDist(m.km * 1000) : ''}</span>`;
    li.onclick = () => map.setView(r.points[Math.min(m.idx, r.points.length - 1)], 15);
    ol.appendChild(li);
  }
}

const currentRide = () => {
  const r = state.routes[state.selected];
  return r && { name: state.rideName, locations: r.locations, prefs: lastPrefs };
};

$('#btn-more').onclick = () => ($('#more').hidden = !$('#more').hidden);
$('#btn-turns').onclick = () => ($('#turns').hidden = !$('#turns').hidden);
$('#btn-clear').onclick = () => {
  state.routes = [];
  routeLayer.clearLayers();
  $('#results').hidden = true;
  $('#planner').classList.remove('collapsed');
  $('#btn-collapse').textContent = '▴';
  history.replaceState(null, '', location.pathname + location.search);
};

$('#btn-share').onclick = async () => {
  const ride = currentRide();
  if (!ride) return;
  const url = shareUrl(ride, SHARE_BASE);
  const r = state.routes[state.selected];
  const text = `${ride.name} — ${fmtDist(r.km * 1000)}, ${twistLabel(r.twist).toLowerCase()}. Ride it with me on ZAMA:`;
  if (await shareOut('ZAMA ride', text, url)) return;
  $('#share-url').value = url;
  $('#dlg-share').showModal();
};
$('#btn-copy').onclick = async () => {
  const input = $('#share-url');
  try { await navigator.clipboard.writeText(input.value); } catch { input.select(); document.execCommand('copy'); }
  toast('Link copied');
};

$('#btn-save').onclick = () => {
  const ride = currentRide();
  if (!ride) return;
  const name = prompt('Name this ride', ride.name);
  if (name === null) return;
  const r = state.routes[state.selected];
  savedRides.save({ id: `${Date.now()}`, ...ride, name: name || ride.name, km: r.km, seconds: r.seconds, twist: r.twist, savedAt: Date.now() });
  state.rideName = name || ride.name;
  toast('Ride saved');
};

$('#btn-gpx').onclick = () => {
  const r = state.routes[state.selected];
  if (!r) return;
  const blob = new Blob([toGpx(state.rideName, r)], { type: 'application/gpx+xml' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(state.rideName || 'ride').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-') || 'ride'}.gpx`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

/** Opens the phone's share sheet. False when there is none, so the caller can show the link to copy. */
async function shareOut(title, text, url) {
  const native = window.Capacitor?.Plugins?.Share;
  try {
    if (NATIVE && native) { await native.share({ title, text, url, dialogTitle: 'Share this ride' }); return true; }
    if (navigator.share) { await navigator.share({ title, text, url }); return true; }
  } catch (e) {
    // Closing the sheet without sharing is not a failure.
    return e.name === 'AbortError' || /cancel/i.test(e.message || '');
  }
  return false;
}

/** Load an exact ride (from a link or saved list) without re-planning. */
async function openRide(ride) {
  status('Loading ride…');
  $('#results').hidden = true;
  try {
    const [route] = await requestRoutes(ride.locations, ride.prefs, endpoint());
    state.rideName = ride.name || 'Shared ride';
    showRoutes([route], ride.prefs);
    status('');
    $('#planner').classList.add('collapsed');
    $('#btn-collapse').textContent = '▾';
  } catch (e) {
    status(e.message, true);
  }
}

// ---------- saved rides ----------
function renderSaved() {
  const ul = $('#saved-list');
  ul.innerHTML = '';
  const all = savedRides.list();
  if (!all.length) ul.innerHTML = '<li>No saved rides yet.</li>';
  for (const r of all) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="name">${esc(r.name)}<small>${fmtDist(r.km * 1000)} · ${twistLabel(r.twist)} · ${new Date(r.savedAt).toLocaleDateString()}</small></span>
      <button class="icon share" aria-label="Share">↗</button><button class="icon rm" aria-label="Delete">🗑</button>`;
    li.querySelector('.name').onclick = () => { $('#dlg-saved').close(); openRide(r); };
    li.querySelector('.share').onclick = async () => {
      const url = shareUrl(r, SHARE_BASE);
      if (await shareOut(r.name, '', url)) return;
      $('#share-url').value = url;
      $('#dlg-share').showModal();
    };
    li.querySelector('.rm').onclick = () => { if (confirm(`Delete "${r.name}"?`)) { savedRides.remove(r.id); renderSaved(); } };
    ul.appendChild(li);
  }
}
$('#btn-saved').onclick = () => { renderSaved(); $('#dlg-saved').showModal(); };

// ---------- settings ----------
$('#btn-settings').onclick = () => {
  $('#set-units').value = settings.units;
  $('#set-tiles').value = settings.tiles;
  $('#set-endpoint').value = settings.endpoint;
  $('#set-reroute').value = settings.reroute;
  $('#set-hud-url').value = settings.hudUrl;
  $('#set-hud-key').value = settings.hudKey;
  $('#dlg-settings').showModal();
};
$('#dlg-settings').addEventListener('close', () => {
  const unitsChanged = settings.units !== $('#set-units').value;
  settings.units = $('#set-units').value;
  settings.tiles = $('#set-tiles').value;
  settings.endpoint = $('#set-endpoint').value;
  settings.reroute = $('#set-reroute').value;
  settings.hudUrl = $('#set-hud-url').value.trim();
  settings.hudKey = $('#set-hud-key').value.trim();
  saveSettings();
  applyTiles();
  if (unitsChanged) {
    loopLen.value = Math.round(settings.units === 'km' ? +loopLen.value * 1.609344 : +loopLen.value / 1.609344);
    loopLen.max = settings.units === 'km' ? 400 : 250;
    updateLoopOut();
    if (state.routes.length) drawRoutes();
  }
});

// ---------- riding ----------
let navState = null;
const ROUTE_COLOR = '#e3a72f';
const REROUTE_AFTER_MS = 12000; // long enough to pull into a fuel stop without being sent elsewhere
const REROUTE_AGAIN_MS = 45000;

/** Starts guidance on `route`. `resume` picks up an earlier ride: { along, attach } (attach: the phone is still guiding it). */
async function startNav(route = state.routes[state.selected], resume = null) {
  if (!route || navState) return;
  const hooks = { onFix, onSignal, onStopped: (log) => finishNav(log) };
  const plugin = ridePlugin();
  const nav = {
    route, follow: true, muted: !!resume?.muted, wakeLock: null, offSince: 0, rerouteAt: 0,
    engine: plugin ? new NativeRide(plugin, hooks) : new WebRide(hooks),
    hud: new HudPublisher({ url: settings.hudUrl, key: settings.hudKey }),
    startAlong: resume?.along || 0, ridden: 0, turns: 0, announced: 0,
  };
  navState = nav;
  const opts = { units: settings.units, opening: resume ? 'Guidance resumed.' : 'Ride started.', along: resume?.along || 0 };
  nav.guide = new Guidance(route, opts);
  showNav();
  try {
    if (resume?.attach) {
      await nav.engine.attach();
      if (resume.fix) onFix(resume.fix);
    } else {
      const { warnings = [] } = (await nav.engine.start(route, { ...opts, name: state.rideName, muted: false })) || {};
      if (warnings.length) toast(warnings.join(' '), 9000);
    }
  } catch (e) {
    hideNav();
    toast(e.message, 7000);
    return;
  }
  if (navState !== nav) return;
  rideInProgress.save({ route, name: state.rideName, prefs: lastPrefs });
  rideInProgress.progress(nav.startAlong);
  try { nav.wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* not supported */ }
}

function showNav() {
  $('#planner').hidden = true;
  $('#results').hidden = true;
  $('#resume').hidden = true;
  $('#nav').hidden = false;
  $('#nav').dataset.state = 'wait';
  $('#nav-arrow').innerHTML = arrowSvg('straight');
  $('#nav-dist').textContent = '';
  $('#nav-street').textContent = 'Waiting for GPS';
  $('#nav-then').hidden = true;
  $('#btn-reroute').hidden = true;
  $('#nav-speed-unit').textContent = settings.units === 'km' ? 'km/h' : 'mph';
  $('#btn-mute').setAttribute('aria-pressed', String(navState.muted));
  askToEnd(false);
  document.body.classList.add('riding');
  document.body.style.setProperty('--nav-foot', `${$('#nav-foot').offsetHeight}px`);
  drawRide();
  map.on('dragstart', pauseFollow);
}

function drawRide() {
  const pts = navState.route.points;
  routeLayer.clearLayers();
  navState.casing = L.polyline(pts, { color: '#1c1b19', weight: 15, opacity: 0.9 }).addTo(routeLayer);
  navState.done = L.polyline([], { color: '#8a8477', weight: 9 }).addTo(routeLayer);
  navState.line = L.polyline(pts, { color: ROUTE_COLOR, weight: 9 }).addTo(routeLayer);
}

const pauseFollow = () => navState && (navState.follow = false);

/** Keeps the rider in the middle of the strip of map between the two panels, a little low so more of the road ahead shows. */
function followRider(p, animate = true) {
  const zoom = Math.max(map.getZoom(), 15), size = map.getSize();
  const wide = size.x > size.y && size.y <= 560;
  const top = wide ? 0 : $('#nav-turn').offsetHeight, bottom = wide ? 0 : $('#nav-foot').offsetHeight;
  const left = wide ? $('#nav-turn').offsetWidth : 0, right = wide ? $('#nav-foot').offsetWidth : 0;
  const at = L.point(left + (size.x - left - right) / 2, top + (size.y - top - bottom) * 0.6);
  map.setView(map.unproject(map.project(p, zoom).add(size.divideBy(2)).subtract(at), zoom), zoom, { animate });
}

function onSignal({ lost, denied }) {
  if (!navState || lost === false) return;
  $('#nav').dataset.state = 'wait';
  $('#nav-dist').textContent = '';
  $('#nav-street').textContent = denied ? 'Allow location to be guided' : 'Looking for GPS';
}

function onFix(fix) {
  const nav = navState;
  if (!nav) return;
  const p = [fix.lat, fix.lon];
  // The phone's own guidance knows best where we are, for instance after this page slept through part of the ride.
  if (Number.isFinite(fix.along) && Math.abs(fix.along - nav.guide.along) > 100) nav.guide.settle(fix.along);
  const u = nav.guide.update(p, fix);
  nav.last = u;
  if (u.speak && !nav.engine.speaks) nav.engine.say(u.speak, u.cue);
  const r = nav.route;
  const secLeft = r.seconds * (u.remainingM / (r.km * 1000));
  const eta = new Date(Date.now() + secLeft * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  nav.hud.publish(toNavFrame(nav.guide, u, { eta, ride: state.rideName }));
  if (Date.now() - (nav.savedAt || 0) > 10000) { nav.savedAt = Date.now(); rideInProgress.progress(u.along); }
  watchOffRoute(u);
  // Some phones don't say which way they point: on the route, the road does.
  const pts = r.points, i = Math.min(u.idx, pts.length - 2);
  showMe(p, fix.heading ?? (u.offRoute ? null : bearing(pts[i], pts[i + 1])), fix.speed);
  // Locked or in a pocket: nothing to draw.
  if (document.hidden) return;
  drawFix(p, fix, u, eta);
}

function drawFix(p, fix, u, eta) {
  const nav = navState, units = settings.units;
  const mode = u.arrived ? 'arrived' : u.offRoute ? 'off' : u.now ? 'now' : 'ride';
  $('#nav').dataset.state = mode;
  const frame = toNavFrame(nav.guide, u);
  $('#nav-arrow').innerHTML = arrowSvg(mode === 'arrived' ? 'arrive' : mode === 'off' ? 'uturn' : iconFor(u.next.type));
  if (mode === 'ride' || mode === 'now') {
    const d = formatDist(roundDist(u.distanceToNext), units);
    $('#nav-dist').innerHTML = `${d.value}<small>${d.unit}</small>`;
    $('#nav-street').textContent = streetOf(u.next.alert || u.next.instruction);
  } else {
    $('#nav-dist').textContent = '';
    $('#nav-street').textContent = mode === 'arrived' ? 'You have arrived' : nav.rerouting ? 'Finding a new way' : 'Off the route';
  }
  $('#nav-then').hidden = !frame.then;
  if (frame.then) $('#nav-then svg').innerHTML = arrowSvg(frame.then.icon);
  $('#btn-reroute').hidden = mode !== 'off' || !!nav.rerouting;
  $('#nav-speed').textContent = Math.round(Math.max(0, fix.speed || 0) * (units === 'km' ? 3.6 : 2.23694));
  const left = formatDist(u.remainingM, units);
  $('#nav-left').textContent = left.value;
  $('#nav-left-unit').textContent = `${left.unit} to go`;
  $('#nav-eta').textContent = eta.replace(/\s?[AP]M$/i, '');
  document.body.classList.toggle('night', sunElevation(p) < -2);
  nav.line.setLatLngs([...(u.offRoute ? [] : [p]), ...nav.route.points.slice(u.idx + 1)]);
  nav.done.setLatLngs(nav.route.points.slice(0, u.idx + 1));
  if (nav.follow) followRider(p);
}

// ---------- leaving the route ----------
function watchOffRoute(u) {
  const nav = navState, now = Date.now();
  if (!u.offRoute || u.arrived) { nav.offSince = 0; return; }
  nav.offSince ||= now;
  // Before reaching the start there is nothing to rejoin: the rider is on the way to it.
  if (settings.reroute === 'auto' && nav.guide.joined && now - nav.offSince > REROUTE_AFTER_MS && now - nav.rerouteAt > REROUTE_AGAIN_MS) reroute(true);
}

async function reroute(quiet = false) {
  const nav = navState;
  if (!nav || !myPos || nav.rerouting) return;
  nav.rerouting = true;
  nav.rerouteAt = Date.now();
  const r = nav.route;
  // Keep the stops and via points we haven't reached yet.
  const ahead = (r.locations || []).slice(1).filter((l, i, arr) => i === arr.length - 1 || nearestIndex(r.points, [l.lat, l.lon]).index > nav.guide.idx);
  const end = r.points[r.points.length - 1];
  if (!ahead.length) ahead.push({ lat: end[0], lon: end[1] });
  if (nav.last && !document.hidden) $('#nav-street').textContent = 'Finding a new way';
  $('#btn-reroute').hidden = true;
  try {
    const [route] = await requestRoutes([{ lat: myPos[0], lon: myPos[1] }, ...ahead], lastPrefs, endpoint());
    if (navState !== nav) return;
    // Found the way back while we were asking: stay on the ride as planned.
    if (quiet && !nav.last?.offRoute) return;
    const opts = { units: settings.units, opening: 'New route.', along: 0 };
    await nav.engine.replace(route, { ...opts, name: state.rideName, muted: nav.muted });
    if (navState !== nav) return;
    countRidden(nav);
    nav.route = route;
    nav.guide = new Guidance(route, opts);
    nav.startAlong = 0;
    nav.offSince = 0;
    state.routes = [route];
    state.selected = 0;
    rideInProgress.save({ route, name: state.rideName, prefs: lastPrefs });
    rideInProgress.progress(0);
    drawRide();
  } catch (e) {
    if (!quiet) toast(e.message);
  } finally {
    nav.rerouting = false;
  }
}

function countRidden(nav) {
  nav.ridden += Math.max(0, nav.guide.along - nav.startAlong);
  nav.turns += nav.guide.turns;
  nav.announced += nav.guide.announced;
}

// ---------- the end of a ride ----------
function hideNav() {
  const nav = navState;
  if (!nav) return;
  navState = null;
  nav.wakeLock?.release?.();
  map.off('dragstart', pauseFollow);
  nav.hud.close();
  document.body.classList.remove('riding', 'night');
  $('#nav').hidden = true;
  $('#planner').hidden = false;
  $('#results').hidden = !state.routes.length;
  if (myPos) showMe(myPos);
  drawRoutes();
}

async function stopNav() {
  const nav = navState;
  if (!nav) return;
  let log = {};
  try { log = (await nav.engine.stop()) || {}; } catch { /* already stopped */ }
  finishNav(log);
}

/** Also called when the ride is ended from the lock screen, or by itself after arriving. */
function finishNav(log = {}) {
  const nav = navState;
  if (!nav) return;
  nav.engine.release?.();
  countRidden(nav);
  rideInProgress.clear();
  hideNav();
  showRideLog({ metres: nav.ridden, turns: nav.turns, announced: nav.announced, ...log });
}

/** The short account of a ride. On test rides it answers: was every turn spoken, did GPS hold, what did it cost in battery? */
function showRideLog(log) {
  if (!(log.metres > 200)) return; // started and stopped again
  const rows = [['Distance', fmtDist(log.metres)], ['Time', fmtTime(log.seconds || 0)]];
  if (log.turns) rows.push(['Turns announced', `${log.announced} of ${log.turns}`]);
  if (log.batteryStart != null && log.batteryEnd != null) rows.push(['Battery', `${log.batteryStart}% to ${log.batteryEnd}%`]);
  if (log.longestGapS > 10) rows.push(['Longest time without GPS', `${Math.round(log.longestGapS)} s`]);
  $('#done-name').textContent = state.rideName;
  $('#done-list').innerHTML = rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
  $('#dlg-done').showModal();
}

let endTimer;
function askToEnd(ask) {
  clearTimeout(endTimer);
  $('#nav-buttons').hidden = ask;
  $('#nav-confirm').hidden = !ask;
  if (ask) endTimer = setTimeout(() => askToEnd(false), 6000);
}

$('#btn-go').onclick = () => startNav();
$('#btn-stop').onclick = () => (navState?.last?.arrived || !navState?.last ? stopNav() : askToEnd(true));
$('#btn-keep').onclick = () => askToEnd(false);
$('#btn-end').onclick = stopNav;
$('#btn-recenter').onclick = () => { if (!navState) return; navState.follow = true; if (myPos) followRider(myPos); };
$('#btn-mute').onclick = () => {
  if (!navState) return;
  navState.muted = !navState.muted;
  $('#btn-mute').setAttribute('aria-pressed', String(navState.muted));
  navState.engine.setMuted(navState.muted);
};
$('#btn-reroute').onclick = () => reroute();
document.addEventListener('visibilitychange', async () => {
  // The OS drops the wake lock when the app is backgrounded; take it back.
  if (navState && document.visibilityState === 'visible' && (!navState.wakeLock || navState.wakeLock.released)) {
    try { navState.wakeLock = await navigator.wakeLock?.request('screen'); } catch { /* ignore */ }
  }
});

/** After a crash, a reload or a flat battery: carry on where the ride was. True when it did, or offered to. */
async function pickUpRide() {
  const saved = rideInProgress.load();
  const status = await ridePlugin()?.status().catch(() => null);
  if (!saved) {
    if (status?.active) ridePlugin().stop(); // guiding a ride this page knows nothing about
    return false;
  }
  const carryOn = (resume) => {
    state.rideName = saved.name || 'Your ride';
    state.routes = [saved.route];
    state.selected = 0;
    lastPrefs = saved.prefs || {};
    return startNav(saved.route, resume);
  };
  if (status?.active) {
    await carryOn({ along: status.fix?.along ?? saved.along, attach: true, fix: status.fix, muted: status.muted });
    return true;
  }
  if (/ride=/.test(location.hash)) return false; // opened from a link: that is the ride wanted now
  const left = saved.route.km * 1000 - saved.along;
  $('#resume-text').textContent = `${saved.name || 'Your ride'}, ${fmtDist(Math.max(0, left))} to go.`;
  $('#planner').classList.add('collapsed');
  $('#btn-collapse').textContent = '▾';
  $('#resume').hidden = false;
  $('#btn-resume').onclick = () => { $('#resume').hidden = true; carryOn({ along: saved.along }); };
  $('#btn-forget').onclick = () => { $('#resume').hidden = true; rideInProgress.clear(); };
  return true;
}

// ---------- a newer Android app ----------
let offered = null;

async function checkForUpdate() {
  const plugin = ridePlugin();
  if (!plugin?.version || navState) return; // Android app only, and never during a ride
  const { version } = await plugin.version();
  $('#app-version').textContent = `ZAMA ${version}`;
  $('#app-version').hidden = false;
  offered = await findUpdate(version);
  $('#update').hidden = !offered;
  if (offered) $('#update-text').textContent = `You have ${version}, the new one is ${offered}. Open the download to install it; your saved rides stay.`;
}
// The app hands links to other sites to the phone's browser, which does the downloading.
$('#btn-update').onclick = () => { location.href = DOWNLOAD; };
$('#btn-update-skip').onclick = () => { skipUpdate(offered); $('#update').hidden = true; };
document.addEventListener('visibilitychange', () => { if (!document.hidden) checkForUpdate().catch(() => {}); });

// ---------- boot ----------
renderStops();
updateLoopOut();
locateOnce().then((p) => map.getZoom() < 6 && map.setView(p, 11)).catch(() => {});

checkForUpdate().catch(() => {});

function loadFromHash() {
  try {
    const ride = !navState && rideFromHash(location.hash);
    if (ride) openRide(ride);
  } catch (e) {
    status('That ride link looks broken. Ask for it to be sent again.', true);
  }
}
pickUpRide().then((busy) => busy || loadFromHash());
window.addEventListener('hashchange', loadFromHash);

// The installed app carries its own files; the offline cache is for the website.
if ('serviceWorker' in navigator && location.protocol === 'https:' && !NATIVE) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

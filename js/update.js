// Tells the Android app when a newer build is out. It is installed from a download, so no store does this for it.
// The website is always current, and the iPhone app updates through TestFlight.

const LATEST = 'https://api.github.com/repos/Javamomma/MotoRider/releases/tags/android-latest';
export const DOWNLOAD = 'https://github.com/Javamomma/MotoRider/releases/download/android-latest/zama.apk';
const KEY = 'zama.update.v1';
const EVERY_MS = 6 * 3600 * 1000;

/** "0.2.14" anywhere in a text, as a string; null when there is none. (.github/workflows/app.yml writes it in the release notes.) */
export const versionIn = (text) => /\b\d+\.\d+\.\d+\b/.exec(text || '')?.[0] || null;

export function isNewer(a, b) {
  const x = a.split('.').map(Number), y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/**
 * The newer version to offer, or null. Asks GitHub at most every six hours and otherwise uses its last answer.
 * No signal, or no answer, is not worth a word to the rider.
 */
export async function findUpdate(installed, { storage = globalThis.localStorage, fetchImpl = (...a) => fetch(...a), now = Date.now() } = {}) {
  const mine = versionIn(installed);
  if (!mine) return null; // a build made by hand
  let memo = {};
  try { memo = JSON.parse(storage.getItem(KEY)) || {}; } catch { /* start afresh */ }
  if (!(now - memo.at < EVERY_MS)) {
    try {
      const res = await fetchImpl(LATEST, { headers: { Accept: 'application/vnd.github+json' } });
      const latest = res.ok ? versionIn((await res.json()).body) : null;
      if (latest) {
        memo = { ...memo, latest, at: now };
        remember(memo, storage);
      }
    } catch { /* offline */ }
  }
  return memo.latest && memo.latest !== memo.skipped && isNewer(memo.latest, mine) ? memo.latest : null;
}

/** "Not now": quiet until the version after this one. */
export function skipUpdate(version, storage = globalThis.localStorage) {
  let memo = {};
  try { memo = JSON.parse(storage.getItem(KEY)) || {}; } catch { /* start afresh */ }
  remember({ ...memo, skipped: version }, storage);
}

function remember(memo, storage) {
  try { storage.setItem(KEY, JSON.stringify(memo)); } catch { /* storage blocked */ }
}

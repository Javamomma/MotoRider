// A ride on a (simulated) Android phone with the screen locked, end to end: the installed app, its page, the background
// service, the phone's own voice. Needs a running emulator with adb on the path:
//   node tests/phone/android.mjs <zama.apk> <folder for results> [minutes]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import { at, total, rideScript, expectedTurns, sleep } from './common.mjs';

const [apk, out, minutes = '30'] = process.argv.slice(2);
const PKG = 'com.javamomma.zama', SPEED = 20;
fs.mkdirSync(out, { recursive: true });
const adb = (...a) => execFileSync('adb', a, { encoding: 'utf8', maxBuffer: 64e6 });
const sh = (c) => adb('shell', c);
const shot = (name) => fs.writeFileSync(`${out}/${name}.png`, execFileSync('adb', ['exec-out', 'screencap', '-p'], { maxBuffer: 64e6 }));
const problems = [];
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };
const fix = (m, v = SPEED) => { const { p } = at(m); adb('emu', 'geo', 'fix', p[1].toFixed(6), p[0].toFixed(6), '1600', '10', (v * 1.94384).toFixed(1)); };

adb('install', '-r', apk);
for (const p of ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'POST_NOTIFICATIONS']) sh(`pm grant ${PKG} android.permission.${p}`);
sh('settings put secure location_mode 3');
sh('svc power stayon false');
sh('locksettings set-pin 1111');
adb('logcat', '-c');
const lines = [];
const log = spawn('adb', ['logcat', '-v', 'epoch', '-s', 'ZAMA-ride:V', 'AndroidRuntime:E']);
let rest = '';
log.stdout.on('data', (d) => { const parts = (rest + d).split('\n'); rest = parts.pop(); for (const l of parts) { lines.push(l); console.log(`   ${l}`); } });

fix(0, 0);
sh(`am start -W -n ${PKG}/.MainActivity`);
await sleep(8000);

// The page, through the web view's debugging port (debug builds only).
async function page(expression) {
  const pid = sh(`pidof ${PKG}`).trim();
  adb('forward', 'tcp:9222', `localabstract:webview_devtools_remote_${pid}`);
  const [target] = (await (await fetch('http://127.0.0.1:9222/json')).json()).filter((t) => t.type === 'page');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = () => j(new Error('no page')); });
  const answer = new Promise((r) => { ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) r(m.result); }; });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  const r = await answer;
  ws.close();
  if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));
  return r.result.value;
}
shot('1-open');
await page(rideScript());

for (let i = 0; i < 60 && !lines.some((l) => l.includes('say [start]')); i++) { fix(0, 0); await sleep(1000); }
check(lines.some((l) => l.includes('say [start]')), 'the ride started');

const end = Math.min(total + 200, minutes * 60 * SPEED);
const wakefulness = () => /mWakefulness=(\w+)/.exec(sh('dumpsys power'))?.[1];
const isLocked = () => /deviceLocked=1/.test(sh('dumpsys trust'));
// A call comes in a minute or so into the ride, answered, over the top of a turn.
const callAt = 2900, callEnds = callAt + 900;
let called = false, hungUp = false, locked = false, awakeWhileLocked = 0;
const began = Date.now();
for (let i = 0, m = 0; m < end; i++, m = i * SPEED) {
  fix(m);
  if (!locked && m >= 400) {
    locked = true;
    shot('2-riding');
    sh('dumpsys battery unplug');
    sh('input keyevent KEYCODE_POWER'); // the button on the side: off and locked at once
    await sleep(2000);
    // A busy machine can take a few seconds to report it.
    for (let t = 0; t < 10 && !isLocked(); t++) await sleep(1000);
    check(isLocked(), 'the phone is locked');
    console.log(`   locked: ${wakefulness()}, deep sleep: ${sh('dumpsys deviceidle force-idle').trim()}`);
  }
  if (!called && m >= callAt) { called = true; adb('emu', 'gsm', 'call', '5551234567'); }
  if (called && !hungUp && m >= callEnds) { hungUp = true; adb('emu', 'gsm', 'cancel', '5551234567'); sh('input keyevent KEYCODE_SLEEP'); }
  if (hungUp && i % 60 === 0 && wakefulness() === 'Awake') awakeWhileLocked++;
  await sleep(Math.max(0, began + (i + 1) * 1000 - Date.now()));
}
await sleep(6000);
console.log(`rode ${Math.round(end)} m in ${Math.round((Date.now() - began) / 1000)} s`);

sh('input keyevent KEYCODE_WAKEUP');
await sleep(1500);
shot('3-lock-screen');
check(isLocked(), 'still locked at the end');
sh('uiautomator dump /sdcard/lock.xml');
const lockScreen = sh('cat /sdcard/lock.xml');
check(/(mi|ft) · /.test(lockScreen), 'the next turn is on the lock screen');
sh('wm dismiss-keyguard');
await sleep(1500);
sh('input text 1111');
sh('input keyevent KEYCODE_ENTER');
await sleep(4000);
fix(end);
await sleep(2500);
shot('4-unlocked');
const screen = await page(`JSON.stringify({ state: document.querySelector('#nav').dataset.state, hidden: document.querySelector('#nav').hidden, left: document.querySelector('#nav-left').textContent })`);
await page(`document.querySelector('#btn-stop').click(), document.querySelector('#btn-end').click(), 'ok'`);
await sleep(2500);
shot('5-finished');
const summary = await page(`document.querySelector('#done-list').innerText`);

// A newer build is out: the app says so, and its button hands the download to the phone's browser.
await page(`(() => {
  document.querySelector('#dlg-done').close();
  localStorage.removeItem('zama.update.v1');
  const real = window.fetch;
  window.fetch = (url, init) => String(url).startsWith('https://api.github.com/') ? Promise.resolve(new Response(JSON.stringify({ body: 'build 0.9.1 from test' }))) : real(url, init);
  document.dispatchEvent(new Event('visibilitychange'));
})()`);
await sleep(2000);
shot('6-new-version');
const notice = await page(`document.querySelector('#update').hidden ? '' : document.querySelector('#update').innerText`);
await page(`setTimeout(() => document.querySelector('#btn-update').click(), 100), 'ok'`);
await sleep(4000);
const opened = adb('logcat', '-d', '-s', 'ActivityTaskManager:I').split('\n').filter((l) => l.includes('START') && l.includes('github.com'));
shot('7-download');
log.kill();
fs.writeFileSync(`${out}/log.txt`, lines.join('\n'));

const said = lines.map((l) => /say \[(\w+)\] (.*)/.exec(l)).filter(Boolean).map(([, cue, text]) => ({ cue, text }));
const held = lines.filter((l) => l.includes('held for a call'));
const heard = lines.filter((l) => l.includes(': heard')).length;
const spokenText = lines.filter((l) => /say \[|held for a call/.test(l)).join('\n');
const expected = expectedTurns(SPEED, end - 200);
const missing = expected.filter((t) => !spokenText.includes(t));
console.log(`screen when unlocked: ${screen}\nride log shown: ${summary.replace(/\n/g, ' ')}\nsaid ${said.length}, heard ${heard}, held ${held.length}`);
check(expected.length >= 5, `the ride has turns to announce (${expected.length})`);
check(missing.length === 0, `every turn was called with the phone locked${missing.length ? `; missing: ${missing.join(' | ')}` : ''}`);
check(heard > 0 && heard >= said.length * 0.8, `the phone's voice finished the prompts (${heard} of ${said.length})`);
check(!said.some((s) => s.cue === 'off'), 'never "off the route"');
check(held.length > 0, 'prompts were held during the phone call');
check(said.some((s) => s.cue === 'back'), 'the rider was caught up after the call');
check(awakeWhileLocked === 0, 'the screen stayed off');
check(!lines.some((l) => l.includes('FATAL')), 'no crash');
check(/0\.9\.1/.test(notice), `a newer version is announced (${notice.replace(/\n/g, ' ')})`);
check(opened.length > 0, 'its button opens the download in the browser');
check(JSON.parse(screen).hidden === false, 'the riding screen was there on unlocking');
fs.writeFileSync(`${out}/result.json`, JSON.stringify({ minutes: end / SPEED / 60, expected: expected.length, missing, said: said.length, heard, held: held.length, screen, summary, problems }, null, 1));
process.exit(problems.length ? 1 : 0);

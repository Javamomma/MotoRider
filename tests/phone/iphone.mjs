// The same ride on a simulated iPhone, with ZAMA in the background behind another app (a simulator cannot be locked):
//   node tests/phone/iphone.mjs <App.app> <folder for results> [minutes]
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { at, total, rideScript, expectedTurns, sleep } from './common.mjs';

const [app, out, minutes = '10'] = process.argv.slice(2);
const ID = 'com.javamomma.zama', SPEED = 20;
fs.mkdirSync(out, { recursive: true });
const sim = (args, opts = {}) => execFileSync('xcrun', ['simctl', ...args], { encoding: 'utf8', ...opts });
const shot = (name) => sim(['io', 'booted', 'screenshot', `${out}/${name}.png`]);
const problems = [];
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) problems.push(what); };

const devices = Object.entries(JSON.parse(sim(['list', 'devices', 'available', '-j'])).devices).filter(([k]) => k.includes('iOS')).flatMap(([, d]) => d);
const phone = devices.filter((d) => d.name.startsWith('iPhone')).at(-1);
console.log(`using ${phone.name}`);
if (phone.state !== 'Booted') sim(['boot', phone.udid]);
sim(['bootstatus', phone.udid, '-b']);
sim(['install', 'booted', app]);
sim(['privacy', 'booted', 'grant', 'location', ID]);

const lines = [];
const log = spawn('xcrun', ['simctl', 'spawn', 'booted', 'log', 'stream', '--level', 'debug', '--style', 'compact', '--predicate', 'subsystem == "com.javamomma.zama"']);
let rest = '';
log.stdout.on('data', (d) => { const parts = (rest + d).split('\n'); rest = parts.pop(); for (const l of parts) { lines.push(l); console.log(`   ${l}`); } });

const script = path.resolve(out, 'script.js');
fs.writeFileSync(script, rideScript());
const start = at(0).p;
sim(['location', 'booted', 'set', `${start[0]},${start[1]}`]);
sim(['launch', 'booted', ID], { env: { ...process.env, SIMCTL_CHILD_ZAMA_TEST_SCRIPT: script } });
for (let i = 0; i < 120 && !lines.some((l) => l.includes('started,')); i++) await sleep(1000);
check(lines.some((l) => l.includes('started,')), 'the ride started');
if (problems.length) { shot('0-did-not-start'); log.kill(); process.exit(1); }

const end = Math.min(total, minutes * 60 * SPEED);
const way = [];
for (let m = 0; m <= end; m += 15) { const { p } = at(m); way.push(`${p[0].toFixed(6)},${p[1].toFixed(6)}`); }
sim(['location', 'booted', 'start', `--speed=${SPEED}`, '--interval=1', '-'], { input: way.join('\n') });
await sleep(15000);
shot('1-riding');
sim(['launch', 'booted', 'com.apple.Preferences']);
await sleep((end / SPEED) * 1000 - 5000);
shot('2-behind-another-app');
sim(['launch', 'booted', ID]);
await sleep(4000);
shot('3-back');
log.kill();
fs.writeFileSync(`${out}/log.txt`, lines.join('\n'));

const said = lines.map((l) => /say \[(\w+)\] (.*)/.exec(l)).filter(Boolean).map(([, cue, text]) => ({ cue, text }));
const heard = lines.filter((l) => /\bheard \d+/.test(l)).length;
const all = said.map((s) => s.text).join('\n');
// The simulator cuts corners between waypoints, so stop looking a little before the end.
const expected = expectedTurns(SPEED, end - 600);
const missing = expected.filter((t) => !all.includes(t));
console.log(`said ${said.length}, heard ${heard}`);
check(expected.length >= 3, `the ride has turns to announce (${expected.length})`);
check(missing.length === 0, `every turn was called from the background${missing.length ? `; missing: ${missing.join(' | ')}` : ''}`);
check(heard > 0 && heard >= said.length * 0.8, `the phone's voice finished the prompts (${heard} of ${said.length})`);
check(!said.some((s) => s.cue === 'off'), 'never "off the route"');
fs.writeFileSync(`${out}/result.json`, JSON.stringify({ minutes: end / SPEED / 60, expected: expected.length, missing, said: said.length, heard, problems }, null, 1));
process.exit(problems.length ? 1 : 0);

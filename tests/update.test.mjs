import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { findUpdate, skipUpdate, isNewer, versionIn } from '../js/update.js';

const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) }; };
const github = (version) => { const f = async () => { f.calls++; return { ok: true, json: async () => ({ body: `ZAMA for Android, build ${version} from abc1234.` }) }; }; f.calls = 0; return f; };

test('versions compare by number, not by spelling', () => {
  assert.ok(isNewer('0.2.100', '0.2.99'));
  assert.ok(isNewer('0.3.1', '0.2.99'));
  assert.ok(!isNewer('0.2.14', '0.2.14'));
  assert.ok(!isNewer('0.2.9', '0.2.14'));
});

test('offers a newer build, asks at most every six hours, and stays quiet about a skipped one', async () => {
  const storage = memory(), hour = 3600e3;
  let fetchImpl = github('0.2.15');
  assert.equal(await findUpdate('0.2.14', { storage, fetchImpl, now: hour }), '0.2.15');
  assert.equal(await findUpdate('0.2.14', { storage, fetchImpl, now: 2 * hour }), '0.2.15');
  assert.equal(fetchImpl.calls, 1);
  assert.equal(await findUpdate('0.2.15', { storage, fetchImpl, now: 2 * hour }), null, 'after updating');
  skipUpdate('0.2.15', storage);
  assert.equal(await findUpdate('0.2.14', { storage, fetchImpl, now: 3 * hour }), null);
  fetchImpl = github('0.2.16');
  assert.equal(await findUpdate('0.2.14', { storage, fetchImpl, now: 9 * hour }), '0.2.16', 'the next one is offered again');
});

test('no signal, a refusal or a hand-made build: no notice and no error', async () => {
  const offline = async () => { throw new TypeError('Failed to fetch'); };
  assert.equal(await findUpdate('0.2.14', { storage: memory(), fetchImpl: offline }), null);
  assert.equal(await findUpdate('0.2.14', { storage: memory(), fetchImpl: async () => ({ ok: false }) }), null);
  assert.equal(await findUpdate('0.2-dev', { storage: memory(), fetchImpl: github('0.2.15') }), null);
});

test('the release notes carry the version the app looks for', () => {
  const yml = fs.readFileSync(new URL('../.github/workflows/app.yml', import.meta.url), 'utf8').replaceAll('${{ github.run_number }}', '15');
  assert.equal(versionIn(/notes="(.*)"/.exec(yml)[1]), '0.2.15');
  assert.equal(/ZAMA_VERSION_NAME: (\S+)/.exec(yml)[1], '0.2.15');
});

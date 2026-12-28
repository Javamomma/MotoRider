import test from 'node:test';
import assert from 'node:assert/strict';
import { Guidance, lateAlertM } from '../js/nav.js';
import { cumulative } from '../js/geo.js';
import { fixtures, drive, scenarios, toFix } from './drives.mjs';

function ride(route, fixes, opts) {
  const g = new Guidance(route, opts);
  const log = [];
  for (const f of fixes) log.push(g.update(...toFix(f)));
  return { g, log, said: log.filter((u) => u.speak), off: log.filter((u) => u.offRoute).length };
}

for (const { name, route } of fixtures) {
  const cum = cumulative(route.points), total = cum[cum.length - 1];
  const all = scenarios(total);

  for (const s of ['steady ride', 'fast, poor signal', 'slow, stops for a minute']) {
    test(`${name}, ${s}: every turn is announced in time, and never "off route"`, () => {
      const { g, log, said, off } = ride(route, drive(route, all[s]));
      assert.equal(off, 0, 'false off-route fixes');
      assert.equal(g.turns, route.maneuvers.length - 2, 'turns ridden through');
      assert.equal(g.announced, g.turns, 'turns announced');
      assert.ok(log.at(-1).arrived);
      assert.equal(said.filter((u) => u.cue === 'arrive').length, 1);
      assert.equal(said.filter((u) => u.cue === 'start').length, 1);
      // Progress never jumps: the loop's shared roads must not skip us ahead.
      for (let i = 1; i < log.length; i++) assert.ok(log[i].along - log[i - 1].along < 250, `jump at fix ${i}`);
    });
  }

  test(`${name}, wrong turn: says so once, then picks the route up again`, () => {
    const { g, log, said } = ride(route, drive(route, all['wrong turn and back']));
    assert.equal(said.filter((u) => u.cue === 'off').length, 1);
    assert.ok(log.at(-1).arrived);
    assert.ok(g.announced >= g.turns - 1);
  });

  test(`${name}, tunnel and joining part-way: carries on to the end`, () => {
    for (const s of ['tunnel', 'joins part-way']) {
      const { log, off } = ride(route, drive(route, all[s]));
      assert.ok(log.at(-1).arrived, s);
      assert.ok(off <= 3, `${s}: ${off} off-route fixes`);
    }
  });
}

test('resuming part-way starts from the saved place, not the start', () => {
  const { route } = fixtures.find((f) => f.name.startsWith('loop'));
  const cum = cumulative(route.points), total = cum.at(-1);
  const { log } = ride(route, drive(route, { from: total * 0.6 }), { along: total * 0.6 - 100, opening: 'Guidance resumed.' });
  assert.ok(Math.abs(log[0].along - total * 0.6) < 60);
  assert.match(log[0].speak, /^Guidance resumed\. In /);
});

test('warnings come earlier at speed', () => {
  assert.equal(lateAlertM(10), 120);
  assert.equal(lateAlertM(30), 240);
  assert.equal(lateAlertM(null), 120);
});

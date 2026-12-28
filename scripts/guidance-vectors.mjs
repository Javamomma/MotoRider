// Records what js/nav.js does on the simulated drives, so the Android and iPhone copies can be checked against it:
//   node scripts/guidance-vectors.mjs guidance-vectors.json
import fs from 'node:fs';
import { Guidance } from '../js/nav.js';
import { fixtures, drive, scenarios, toFix } from '../tests/drives.mjs';
import { nativeRoute } from '../js/ride.js';

const cases = [];
for (const { name, route } of fixtures) {
  const total = new Guidance(route).total;
  for (const [scenario, opts] of Object.entries(scenarios(total))) {
    const units = scenario === 'steady ride' ? 'km' : 'mi';
    const fixes = drive(route, opts);
    const g = new Guidance(route, { units });
    const expected = fixes.map((f) => {
      const u = g.update(...toFix(f));
      return [+u.along.toFixed(2), u.nextIndex, u.offRoute ? 1 : 0, u.now ? 1 : 0, u.arrived ? 1 : 0, u.cue || '', u.speak || '', g.turns, g.announced];
    });
    cases.push({ name: `${name}, ${scenario}`, units, route: nativeRoute(route), fixes, expected });
  }
}
fs.writeFileSync(process.argv[2] || 'guidance-vectors.json', JSON.stringify(cases));
console.log(`${cases.length} drives, ${cases.reduce((n, c) => n + c.fixes.length, 0)} fixes`);

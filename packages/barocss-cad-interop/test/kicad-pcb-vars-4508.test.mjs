import assert from 'node:assert/strict';
import test from 'node:test';
import { expandKicadTextVariables, parseKicadPcbRaw } from '../dist/kicad-pcb-parse.js';

test('#4508: expandKicadTextVariables and parseKicadPcbRaw block cyclic and exponential variable expansion bombs', () => {
  // Self-referencing cycle terminates immediately without expanding into OOM
  const val = '${A}'.repeat(20);
  const pcb = `(kicad_pcb (version 20240108) (generator pcbnew)\n  (property "A" "${val}")\n  (gr_text "\${A}" (at 0 0) (layer "F.SilkS"))\n)`;
  const t0 = performance.now();
  const parsed = parseKicadPcbRaw(pcb);
  assert.ok(performance.now() - t0 < 500);
  assert.ok(parsed);

  // Acyclic 7-level exponential DAG bomb throws RangeError via budget guard
  const dagVars = {
    V0: 'XXXXXXXXXX',
    V1: '${V0}'.repeat(10),
    V2: '${V1}'.repeat(10),
    V3: '${V2}'.repeat(10),
    V4: '${V3}'.repeat(10),
    V5: '${V4}'.repeat(10),
  };
  assert.throws(() => expandKicadTextVariables('${V5}', dagVars), RangeError);

  // Legitimate nested variables still expand accurately
  assert.equal(
    expandKicadTextVariables('Rev ${REV} (${BOARD})', { BOARD: 'Main_${SUB}', SUB: 'v2', REV: '1.0' }),
    'Rev 1.0 (Main_v2)',
  );
});

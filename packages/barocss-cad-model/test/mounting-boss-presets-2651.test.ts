import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { commandById } from '../src/app/commands';
import { HEAT_SET_BOSS_PRESETS } from '../src/app/enclosureCommands';
import { withNode } from '../src/doc/graph';
import { emptyDoc } from '../src/engine/doc';
import { evaluateDoc } from '../src/engine/evaluate';

describe('Plastic -> Enclosure -> Mounting Boss Heat-Set Insert Presets (#2651)', () => {
  it('derives M2–M5 heat-set insert dimensions cleanly, resets preset on manual edit, and evaluates watertight boss', () => {
    const cmd = commandById('mounting-boss');
    assert.ok(cmd && cmd.build && cmd.derive, 'mounting-boss command must expose derive()');

    let doc = withNode(emptyDoc(), { kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [80, 60] });
    doc = withNode(doc, { kind: 'extrude', sketch: 0, height: 4 });
    const ev1 = evaluateDoc(doc, 0);
    assert.equal(ev1.ok, true);
    const topIdx = ev1.bodies[0].mesh.faces.findIndex(f => f.normal[2] > 0.99);
    const ctx = {
      doc,
      bodies: ev1.bodies,
      selection: { bodies: [], faces: [{ body: 0, face: topIdx }], edges: [], sketches: [], planes: [], direct: [] },
      activeSketch: null,
      sketchPlane: null,
    };

    const defs = cmd.defaults!(ctx);
    assert.equal(defs.preset, 'custom');

    // Selecting M3 preset populates exact Ruthex / CNC Kitchen M3 heat-set insert dimensions
    const m3Vals = cmd.derive(ctx, { ...defs, preset: 'm3' }, ['preset']);
    assert.equal(m3Vals.outerDiameter, HEAT_SET_BOSS_PRESETS.m3.outerDiameter);
    assert.equal(m3Vals.holeDiameter, HEAT_SET_BOSS_PRESETS.m3.holeDiameter);
    assert.equal(m3Vals.holeDepth, HEAT_SET_BOSS_PRESETS.m3.holeDepth);
    assert.equal(m3Vals.height, HEAT_SET_BOSS_PRESETS.m3.height);
    assert.equal(m3Vals.x, defs.x);
    assert.equal(m3Vals.y, defs.y);

    // Build and evaluate M3 heat-set boss
    const docM3 = cmd.build(ctx, m3Vals);
    const evM3 = evaluateDoc(docM3, 0);
    assert.equal(evM3.ok, true, evM3.ok ? '' : JSON.stringify(evM3.error));
    assert.equal(evM3.bodies.length, 1);

    // Manually tweaking height flips preset back to 'custom'
    const tweaked = cmd.derive(ctx, { ...m3Vals, height: 11 }, ['height']);
    assert.equal(tweaked.preset, 'custom');
    assert.equal(tweaked.height, 11);

    // Verify all 5 presets (M2, M2.5, M3, M4, M5) evaluate cleanly
    for (const key of ['m2', 'm2.5', 'm3', 'm4', 'm5'] as const) {
      const vals = cmd.derive(ctx, { ...defs, preset: key }, ['preset']);
      const built = cmd.build(ctx, vals);
      const ev = evaluateDoc(built, 0);
      assert.equal(ev.ok, true, `preset ${key} failed: ${ev.ok ? '' : JSON.stringify(ev.error)}`);
    }
  });
});

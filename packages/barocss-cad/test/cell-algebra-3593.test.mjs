import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CELL_ALGEBRA_SCHEMA,
  createDefaultCellAlgebra,
  createMixedCell,
  getCellPolicy,
} from '../src/brep/cell-algebra.ts';

describe('cell-algebra (#3593)', () => {
  it('promotes point -> wire -> sheet -> solid while preserving lineage and enforcing upward dimension rules', () => {
    const algebra = createDefaultCellAlgebra();
    const p0 = createMixedCell('p0', 'point');

    const w0 = algebra.promote({ sources: [p0], targetKind: 'wire', targetId: 'w0', method: 'connect' });
    assert.equal(w0.ok, true);
    if (!w0.ok) return;
    assert.equal(w0.schema, CELL_ALGEBRA_SCHEMA);
    assert.equal(w0.output.dimension, 1);
    assert.ok(w0.output.lineage.includes('p0'));

    const sh0 = algebra.promote({ sources: [w0.output], targetKind: 'sheet', targetId: 'sh0', method: 'fill' });
    assert.equal(sh0.ok, true);
    if (!sh0.ok) return;
    assert.equal(sh0.output.dimension, 2);

    const b0 = algebra.promote({ sources: [sh0.output], targetKind: 'solid', targetId: 'b0', method: 'thicken' });
    assert.equal(b0.ok, true);
    if (!b0.ok) return;
    assert.equal(b0.output.dimension, 3);
    assert.ok(b0.output.lineage.includes('p0'));
    assert.ok(b0.output.lineage.includes('w0'));

    const bad = algebra.promote({ sources: [b0.output], targetKind: 'sheet', targetId: 'bad', method: 'noop' });
    assert.equal(bad.ok, false);
    if (bad.ok) return;
    assert.equal(bad.code, 'INVALID_DIMENSION_TRANSITION');
  });

  it('extracts lower-dimension cells, reverses edits, heals with tolerance guards, and exposes round-trip policies', () => {
    const algebra = createDefaultCellAlgebra();
    const solid = createMixedCell('body-1', 'solid');

    const face = algebra.extract({ sources: [solid], targetKind: 'sheet', targetId: 'face-1', selector: 'top' });
    assert.equal(face.ok, true);
    if (!face.ok) return;
    assert.equal(face.output.dimension, 2);

    const badExtract = algebra.extract({ sources: [face.output], targetKind: 'solid', targetId: 'x', selector: 'up' });
    assert.equal(badExtract.ok, false);
    if (badExtract.ok) return;
    assert.equal(badExtract.code, 'INVALID_DIMENSION_TRANSITION');

    const reversed = algebra.reverseEdit({ target: face.output, editKind: 'delete-face', targetId: 'face-1-restored' });
    assert.equal(reversed.ok, true);
    if (!reversed.ok) return;
    assert.equal(reversed.output.metadata?.reversedEdit, 'delete-face');

    const healed = algebra.heal({ target: reversed.output, targetId: 'face-1-healed', toleranceMM: 0.01 });
    assert.equal(healed.ok, true);
    if (!healed.ok) return;
    assert.equal(healed.output.metadata?.healed, true);

    const badHeal = algebra.heal({ target: solid, targetId: 'bad-heal', toleranceMM: Number.NaN });
    assert.equal(badHeal.ok, false);
    if (badHeal.ok) return;
    assert.equal(badHeal.code, 'INVALID_TOLERANCE');

    assert.equal(getCellPolicy('wire').requireWatertight, false);
    assert.equal(getCellPolicy('sheet').stepEntity, 'SHELL_BASED_SURFACE_MODEL');
    assert.equal(getCellPolicy('solid').requireWatertight, true);
  });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { refusal } from '@barocss/cad-model/engine';
import { commandBuildFailure } from '../src/state/commandBuildFailure';

test('Path cut pattern and Surface/Finish HUD refusals format cleanly without raw BarocssError prefixes', () => {
  const pathErr = commandBuildFailure(
    'curve-feature-pattern',
    refusal('VALUE', 'Path cut pattern: draw or select an open polyline or planar quadratic curve first.'),
  );
  assert.equal(pathErr.title, 'Select a path curve first');
  assert.doesNotMatch(pathErr.hint, /BarocssError|\[VALUE\]/);

  const embossErr = commandBuildFailure(
    'surface-emboss',
    refusal('VALUE', 'Surface emboss: emboss and deboss require a positive depth in mm.'),
  );
  assert.equal(embossErr.title, 'Invalid input');
  assert.equal(embossErr.hint, 'Surface emboss: emboss and deboss require a positive depth in mm.');
  assert.doesNotMatch(embossErr.hint, /BarocssError|\[VALUE\]/);

  const filletSheetErr = commandBuildFailure(
    'fillet',
    refusal('VALUE', 'Select edges on a solid body: open surfaces cannot be filleted (use Thicken first).'),
  );
  assert.equal(filletSheetErr.hint, 'Select edges on a solid body: open surfaces cannot be filleted (use Thicken first).');
  assert.doesNotMatch(filletSheetErr.hint, /BarocssError|\[VALUE\]/);

  // PRIMITIVE_SIZE refusals (Tube, Torus, SubD primitives) format cleanly without BarocssError prefix
  const subdTubeErr = commandBuildFailure(
    'subd-tube',
    refusal('PRIMITIVE_SIZE', 'Inner radius must be smaller than Outer radius.'),
  );
  assert.equal(subdTubeErr.title, 'Invalid dimensions');
  assert.equal(subdTubeErr.hint, 'Inner radius must be smaller than Outer radius.');
  assert.equal(subdTubeErr.code, 'PRIMITIVE_SIZE');
  assert.doesNotMatch(subdTubeErr.hint, /BarocssError|\[PRIMITIVE_SIZE\]/);

  // Split Bed and Weldment HUD refusals format cleanly without raw BarocssError prefixes
  const splitErr = commandBuildFailure(
    'split-bed',
    refusal('NOT_NEEDED', 'the part (60 × 40 × 30 mm) fits Generic FDM 256³ as it is'),
  );
  assert.equal(splitErr.title, 'Part already fits the printer bed');
  assert.equal(splitErr.hint, 'The part (60 × 40 × 30 mm) fits Generic FDM 256³ as it is');
  assert.equal(splitErr.code, 'NOT_NEEDED');
  assert.doesNotMatch(splitErr.hint, /BarocssError|\[NOT_NEEDED\]/);

  const weldErr = commandBuildFailure(
    'weld-bead',
    refusal('VALUE', 'Weld bead leg size must be a positive number.'),
  );
  assert.equal(weldErr.title, 'Invalid input');
  assert.equal(weldErr.hint, 'Weld bead leg size must be a positive number.');
  assert.doesNotMatch(weldErr.hint, /BarocssError|\[VALUE\]/);

  // Extrude region and Transform face HUD refusals format cleanly without raw BarocssError prefixes
  const extrudeRegionErr = commandBuildFailure(
    'extrude',
    refusal('BAD_REFERENCE', 'Extrude region: the selected region needs four tagged straight sides.'),
  );
  assert.equal(extrudeRegionErr.title, 'Cannot extrude this region');
  assert.equal(extrudeRegionErr.hint, 'The selected region needs four tagged straight sides.');
  assert.equal(extrudeRegionErr.code, 'BAD_REFERENCE');
  assert.doesNotMatch(extrudeRegionErr.hint, /BarocssError|\[BAD_REFERENCE\]/);

  const transformFaceErr = commandBuildFailure(
    'transform-face',
    refusal('BAD_REFERENCE', 'Select two individually named planar faces on one solid.'),
  );
  assert.equal(transformFaceErr.title, 'Invalid face selection');
  assert.equal(transformFaceErr.hint, 'Select two individually named planar faces on one solid.');
  assert.equal(transformFaceErr.code, 'BAD_REFERENCE');
  assert.doesNotMatch(transformFaceErr.hint, /BarocssError|\[BAD_REFERENCE\]/);

  // Legacy unowned commands keep existing behavior
  const legacyErr = refusal('DRAFT_PICK', 'Pick side faces.');
  assert.deepEqual(commandBuildFailure('draft', legacyErr), { title: 'Invalid input', hint: String(legacyErr), detail: '' });
});

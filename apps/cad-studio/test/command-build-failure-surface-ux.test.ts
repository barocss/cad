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

  // Legacy unowned commands keep existing behavior
  const legacyErr = refusal('DRAFT_PICK', 'Pick side faces.');
  assert.deepEqual(commandBuildFailure('draft', legacyErr), { title: 'Invalid input', hint: String(legacyErr), detail: '' });
});

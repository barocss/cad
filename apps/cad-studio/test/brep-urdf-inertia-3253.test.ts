import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyDoc } from '@barocss/cad-model/doc';
import {
  BREP_INERTIA_DEFAULTS,
  evaluateBrepUrdfInertia,
  LINK_ALLOY_DENSITY_OPTIONS,
} from '../src/ui/brepUrdfInertiaPanelModel.ts';

test('Live B-Rep SI inertia tensor & URDF/MJCF round-trip parity (#3253)', () => {
  assert.equal(LINK_ALLOY_DENSITY_OPTIONS.length, 4);
  const res = evaluateBrepUrdfInertia(emptyDoc(), BREP_INERTIA_DEFAULTS);
  assert.equal(res.valid, true, res.error ?? 'unexpected failure');
  assert.ok(res.inertial);
  assert.ok(res.inertial.massKg > 0);
  assert.equal(res.urdfLinkCount, 2);
  assert.equal(res.mjcfBodyCount, 1);
  assert.ok(res.massDriftPct < 0.01);
  assert.match(res.inertiaSvg, /B-REP SI INERTIA/);
  assert.equal(/>[^<]*#\d+/.test(res.inertiaSvg), false);
});

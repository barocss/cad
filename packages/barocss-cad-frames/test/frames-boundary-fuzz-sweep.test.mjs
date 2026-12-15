import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EN_IPE_SECTIONS,
  frameSection,
  isFrameSectionError,
  listStandardSectionCodes,
  lookupSection,
  lookupStandardSection,
  sectionTableProblem,
} from '../src/index.ts';
import { computeFrameSpliceBoltCenters, buildFrameSplicePlate } from '../src/frame-splice.ts';
import { buildFrameBasePlate } from '../src/frame-base-plate.ts';
import { buildFrameClampSolid } from '../src/frame-clamp.ts';
import { buildFrameCornerBracket } from '../src/frame-corner-bracket.ts';
import { buildFrameLugSolids } from '../src/frame-lug.ts';

const makeFail = () => (code, msg) => {
  const err = new Error(`[${code}] ${msg}`);
  err.code = code;
  throw err;
};

const xyFrame = {
  origin: [0, 0, 0],
  uAxis: [1, 0, 0],
  vAxis: [0, 1, 0],
  normal: [0, 0, 1],
  vSign: 1,
  cardinalAxis: 'z',
  cardinalSign: 1,
};

test('Sweep #6 sectionTableProblem & lookupSection guard prototype keys and non-string sizes', () => {
  for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf']) {
    const problem = sectionTableProblem({
      id: 'bad-proto',
      kind: protoKey,
      source: 'test',
      rows: [{ size: 'X' }],
    });
    assert.equal(typeof problem, 'string');
    assert.match(problem, /kind must be/);

    const miss = lookupSection({ id: 'bad-proto', kind: protoKey, rows: [] }, 'X');
    assert.ok('miss' in miss);
  }
  const nonStringMiss = lookupSection(EN_IPE_SECTIONS, 42);
  assert.ok('miss' in nonStringMiss);

  assert.deepEqual(listStandardSectionCodes('toString'), []);
  assert.equal(lookupStandardSection(null), null);
});

test('Sweep #6 frameSection refuses NaN, Infinity, negative, zero, and unknown section kinds', () => {
  const badNumbers = [Number.NaN, Infinity, -Infinity, -1, 0];
  for (const bad of badNumbers) {
    assert.throws(
      () => frameSection({ kind: 'rect-tube', width: bad, height: 40, wall: 3, outerRadius: 6 }),
      isFrameSectionError,
    );
    assert.throws(
      () => frameSection({ kind: 'round-tube', diameter: bad, wall: 3 }),
      isFrameSectionError,
    );
    assert.throws(
      () => frameSection({ kind: 'angle', legX: bad, legY: 40, thickness: 4, rootRadius: 4, toeRadius: 2 }),
      isFrameSectionError,
    );
    assert.throws(
      () => frameSection({ kind: 'channel', height: bad, width: 50, web: 5, flange: 7, rootRadius: 6 }),
      isFrameSectionError,
    );
    assert.throws(
      () => frameSection({ kind: 'i-beam', height: bad, width: 80, web: 5, flange: 8, rootRadius: 8, toeRadius: 0, flangeSlope: 0 }),
      isFrameSectionError,
    );
    assert.throws(
      () => frameSection({ kind: 'tslot', size: bad, cells: 1, openSlots: 4, opening: 8, lip: 2, undercut: 14, depth: 10, bore: 6 }),
      isFrameSectionError,
    );
  }
  assert.throws(() => frameSection({ kind: 'toString' }), isFrameSectionError);
  assert.throws(() => frameSection(null), isFrameSectionError);
});

test('Sweep #6 computeFrameSpliceBoltCenters avoids 0*Infinity=NaN for boltsPerSide=1 and frame hardware rejects non-finite params', () => {
  const fail = makeFail();
  const spliceBase = {
    length: 80,
    width: 40,
    chamfer: 4,
    boltDiameter: 8,
    boltsPerSide: 1,
    boltRows: 1,
    seamSpan: 24,
    boltPitch: Infinity,
    rowGauge: 16,
  };

  // boltsPerSide === 1 with non-finite boltPitch must produce finite coordinates
  for (const pitch of [Infinity, -Infinity, Number.NaN]) {
    const centers = computeFrameSpliceBoltCenters({ ...spliceBase, boltPitch: pitch }, fail);
    assert.equal(centers.length, 2);
    for (const [u, v] of centers) {
      assert.equal(Number.isFinite(u) && Number.isFinite(v), true, `expected finite bolt center, got [${u}, ${v}]`);
    }
  }

  // boltsPerSide > 1 with non-finite boltPitch must fail
  assert.throws(() => computeFrameSpliceBoltCenters({ ...spliceBase, boltsPerSide: 2, boltPitch: Infinity }, fail), /PARAMETER/);
  assert.throws(() => buildFrameSplicePlate(xyFrame, {
    ...spliceBase, center: [Number.NaN, 0], thickness: 6, angleDeg: 0, embed: 0,
  }, 'sp', fail), /PARAMETER/);

  // Base plate, clamp, corner bracket, lug boundary fuzz
  assert.throws(() => buildFrameBasePlate(xyFrame, {
    center: [0, 0], width: Infinity, length: 60, thickness: 8, cornerRadius: 4,
    boltPattern: '4-bolt', boltHoleDiameter: 8, boltMargin: 10, angleDeg: 0, embed: 0,
  }, 'bp', fail), /PARAMETER/);
  assert.throws(() => buildFrameClampSolid(xyFrame, {
    center: [0, 0], style: 'bogus', tubeDiameter: 20, bandWidth: 16, thickness: 3,
    earLength: 14, boltHoleDiameter: 6, standoff: 2, angleDeg: 0, embed: 0,
  }, 'cl', fail), /PARAMETER/);
  assert.throws(() => buildFrameCornerBracket({
    gussetStyle: 'twin-side', legLength: Number.NaN, legHeight: 40, width: 30,
    wallThickness: 4, gussetThickness: 3, boltDiameter: 6, slotLength: 0, holesPerLeg: 1,
  }, 'cb', fail), /PARAMETER/);
  assert.throws(() => buildFrameLugSolids(xyFrame, {
    center: [0, 0], style: 'clevis', width: 24, height: 20, thickness: 6,
    holeDiameter: 8, clevisGap: Number.NaN, angleDeg: 0, embed: 0,
  }, 'lg', fail), /PARAMETER/);
});

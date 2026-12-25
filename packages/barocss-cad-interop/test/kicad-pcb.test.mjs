import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeKicadPcbGlb, importKicadPcb, kicadPcbToPreviewPackets, parseVrmlModel } from '../src/kicad-pcb-entry.ts';

const SAMPLE_PCB = `(kicad_pcb (version 20240108) (generator "pcbnew")
  (general (thickness 1.6))
  (title_block (title "Interop Board") (rev "1.0"))
  (layers
    (0 "F.Cu" signal)
    (1 "In1.Cu" power)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user)
  )
  (net 1 "GND")
  (gr_rect (start 0 0) (end 40 30) (layer "Edge.Cuts") (width 0.12))
  (footprint "MountingHole:M3" (layer "F.Cu") (at 4 4)
    (property "Reference" "MH1" (at 0 0))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu"))
  )
  (footprint "Package_SO:SOIC-8" (layer "F.Cu") (at 20 15)
    (property "Reference" "U1" (at 0 -3))
    (fp_rect (start -2 -2.5) (end 2 2.5) (layer "F.Fab") (width 0.1))
    (pad "1" smd rect (at -2.5 0 0) (size 1.2 0.6) (layers "F.Cu" "F.Mask") (net 1 "GND"))
  )
  (segment (start 17.5 15) (end 10 15) (width 0.4) (layer "F.Cu") (net 1))
  (segment (start 10 15) (end 10 22) (width 0.5) (layer "In1.Cu") (net 1))
  (via (at 10 15) (size 0.9) (drill 0.4) (layers "F.Cu" "B.Cu") (net 1))
)`;

test('kicadPcbToPreviewPackets & encodeKicadPcbGlb export valid glTF GLB for KiCad PCB', () => {
  const pcb = importKicadPcb(SAMPLE_PCB);
  const packets = kicadPcbToPreviewPackets(pcb);
  assert.ok(packets.some(p => p.surfaceId.startsWith('pcb_board')));
  assert.ok(packets.some(p => p.surfaceId.includes('F_Cu')));
  assert.ok(packets.some(p => p.surfaceId.includes('In1_Cu')));
  assert.ok(packets.some(p => p.surfaceId.includes('U1')));

  const glb = encodeKicadPcbGlb(pcb);
  assert.ok(glb.byteLength > 256);
  const magic = new TextDecoder().decode(new Uint8Array(glb, 0, 4));
  assert.equal(magic, 'glTF');
});

test('#4503: parseVrmlModel rejects exponential DEF/USE DAG bombs and excessive nesting depth without OOM or stack overflow', () => {
  const lines = ['#VRML V2.0 utf8', 'DEF G0 Shape { geometry Box {} }'];
  for (let i = 1; i <= 22; i++) {
    lines.push(`DEF G${i} Group { children [ USE G${i - 1} USE G${i - 1} ] }`);
  }
  assert.throws(() => parseVrmlModel(lines.join('\n')), RangeError);

  assert.throws(
    () => parseVrmlModel('Group { children ' + '['.repeat(12000) + ']'.repeat(12000) + ' }'),
    RangeError,
  );
});

test('#5182: parseVrmlModel scales Transform.translation coherently, implements Sphere/Cone, ear-clips concave polygons, and pairs dominant Shape material', () => {
  // 1) KiCad 2-pin 0.1 in (2.54 mm) DIP: Pin 2 at translation 1 0 0 must center at x = 2.54 mm (max X = 2.794 mm)
  const dip = parseVrmlModel(`#VRML V2.0 utf8
# Exported by KiCad
Transform { translation 0 0 0 children [ Shape { geometry Box { size 0.2 0.2 0.2 } } ] }
Transform { translation 1 0 0 children [ Shape { geometry Box { size 0.2 0.2 0.2 } } ] }
`);
  assert.ok(dip);
  const xs = [];
  for (let i = 0; i < dip.positions.length; i += 3) xs.push(dip.positions[i]);
  assert.ok(Math.abs(Math.max(...xs) - 2.794) < 1e-5, `expected max X = 2.794 mm, got ${Math.max(...xs)}`);
  assert.ok(Math.abs(Math.min(...xs) - (-0.254)) < 1e-5, `expected min X = -0.254 mm, got ${Math.min(...xs)}`);

  // 2) Sphere and Cone primitives parse with exact bounds and positive area
  const sphere = parseVrmlModel('#VRML V2.0 utf8\nShape { geometry Sphere { radius 5 } }');
  assert.ok(sphere && sphere.indices.length > 0);
  let maxR = 0;
  for (let i = 0; i < sphere.positions.length; i += 3) {
    maxR = Math.max(maxR, Math.hypot(sphere.positions[i], sphere.positions[i + 1], sphere.positions[i + 2]));
  }
  assert.ok(Math.abs(maxR - 5) < 1e-5, `sphere radius=${maxR}`);

  const cone = parseVrmlModel('#VRML V2.0 utf8\nShape { geometry Cone { bottomRadius 3 height 8 } }');
  assert.ok(cone && cone.indices.length > 0);
  const ys = [];
  for (let i = 1; i < cone.positions.length; i += 3) ys.push(cone.positions[i]);
  assert.ok(Math.abs(Math.max(...ys) - 4) < 1e-5 && Math.abs(Math.min(...ys) - (-4)) < 1e-5);

  // 3) Concave 6-vertex L-shape IndexedFaceSet (10x10 minus 6x6 cutout -> exact area 64 mm^2, all +Z normals)
  const lShape = parseVrmlModel(`#VRML V2.0 utf8
Shape {
  geometry IndexedFaceSet {
    coord Coordinate {
      point [
        0 0 0, 10 0 0, 10 4 0, 4 4 0, 4 10 0, 0 10 0
      ]
    }
    coordIndex [ 0 1 2 3 4 5 -1 ]
  }
}`);
  assert.ok(lShape);
  assert.equal(lShape.indices.length / 3, 4);
  let totalArea = 0;
  for (let i = 0; i < lShape.indices.length; i += 3) {
    const i0 = lShape.indices[i] * 3, i1 = lShape.indices[i + 1] * 3, i2 = lShape.indices[i + 2] * 3;
    const ax = lShape.positions[i1] - lShape.positions[i0], ay = lShape.positions[i1 + 1] - lShape.positions[i0 + 1];
    const bx = lShape.positions[i2] - lShape.positions[i0], by = lShape.positions[i2 + 1] - lShape.positions[i0 + 1];
    const signedArea = 0.5 * (ax * by - ay * bx);
    assert.ok(signedArea > 0, `expected +Z triangle orientation, got signedArea=${signedArea}`);
    totalArea += signedArea;
    assert.ok(lShape.normals[i0 + 2] > 1 - 1e-6, 'expected +Z outward normal');
  }
  assert.ok(Math.abs(totalArea - 64) < 1e-5, `expected L-shape area 64 mm^2, got ${totalArea}`);

  // 4) Multi-Shape material pairing: dominant (largest-area) Shape supplies BOTH color and opacity
  const multiMat = parseVrmlModel(`#VRML V2.0 utf8
Shape {
  appearance Appearance { material Material { diffuseColor 1 0 0 transparency 0.0 } }
  geometry Box { size 10 10 10 }
}
Shape {
  appearance Appearance { material Material { diffuseColor 0 0 1 transparency 0.7 } }
  geometry Box { size 1 1 1 }
}`);
  assert.ok(multiMat);
  assert.deepEqual(multiMat.color, [1, 0, 0]);
  assert.equal(multiMat.opacity, 1);

  // 5) Invalid unitScaleMM rejected
  assert.throws(() => parseVrmlModel('#VRML V2.0 utf8\nShape { geometry Box {} }', { unitScaleMM: 0 }), RangeError);
  assert.throws(() => parseVrmlModel('#VRML V2.0 utf8\nShape { geometry Box {} }', { unitScaleMM: Number.NaN }), RangeError);
});

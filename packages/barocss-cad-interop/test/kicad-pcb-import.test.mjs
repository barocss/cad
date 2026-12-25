import test from 'node:test';
import assert from 'node:assert/strict';
import {
  brepFromPrismatic,
  brepMassProperties,
  exportStep,
  prismaticFromProfile,
} from '@barocss/cad';
import {
  importKicadPcb,
  importKicadPcbAsync,
  parseKicadSexpr,
  parseVrmlModel,
} from '../src/kicad-pcb-entry.ts';

function makeRealisticMultiLayerBoard({
  width = 60,
  height = 40,
  thickness = 1.6,
  revision = '2.1',
  shiftMountX = 0,
  extraEmbeddedStep = '',
} = {}) {
  const x0 = 100, y0 = 100;
  const x1 = x0 + width, y1 = y0 + height;
  const stepBase64 = extraEmbeddedStep
    ? Buffer.from(extraEmbeddedStep, 'utf8').toString('base64')
    : '';

  return `(kicad_pcb (version 20240108) (generator "pcbnew") (generator_version "8.0")
  (general
    (thickness ${thickness})
  )
  (title_block
    (title "SolidCraft Sensor Carrier")
    (date "2026-12-02")
    (rev "${revision}")
    (company "BaroCSS Labs")
    (comment 1 "Four-layer controller carrier")
  )
  (property "HW_VARIANT" "PRO")
  (text_var "BANNER" "REV-\${REVISION}-\${HW_VARIANT}")
  (layers
    (0 "F.Cu" signal)
    (1 "In1.Cu" power)
    (2 "In2.Cu" signal)
    (31 "B.Cu" signal)
    (36 "B.Silkscreen" user "B.SilkS")
    (37 "F.Silkscreen" user "F.SilkS")
    (38 "B.Mask" user)
    (39 "F.Mask" user)
    (44 "Edge.Cuts" user)
    (46 "B.CrtYd" user)
    (47 "F.CrtYd" user)
    (48 "B.Fab" user)
    (49 "F.Fab" user)
  )
  (setup
    (stackup
      (layer "F.SilkS" (type "Top Silk Screen"))
      (layer "F.Mask" (type "Top Solder Mask") (thickness 0.01))
      (layer "F.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 1" (type "prepreg") (thickness 0.21))
      (layer "In1.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 2" (type "core") (thickness 1.0))
      (layer "In2.Cu" (type "copper") (thickness 0.035))
      (layer "dielectric 3" (type "prepreg") (thickness 0.21))
      (layer "B.Cu" (type "copper") (thickness 0.035))
      (layer "B.Mask" (type "Bottom Solder Mask") (thickness 0.01))
      (layer "B.SilkS" (type "Bottom Silk Screen"))
    )
  )
  (net 0 "")
  (net 1 "GND")
  (net 2 "+3V3")
  (net 3 "SPI_CLK")

  ; Board outer profile with rounded bottom-right corner arc on Edge.Cuts
  (gr_line (start ${x0} ${y0}) (end ${x1} ${y0}) (layer "Edge.Cuts") (width 0.12))
  (gr_line (start ${x1} ${y0}) (end ${x1} ${y1 - 4}) (layer "Edge.Cuts") (width 0.12))
  (gr_arc (start ${x1} ${y1 - 4}) (mid ${x1 - 1.171573} ${y1 - 1.171573}) (end ${x1 - 4} ${y1}) (layer "Edge.Cuts") (width 0.12))
  (gr_line (start ${x1 - 4} ${y1}) (end ${x0} ${y1}) (layer "Edge.Cuts") (width 0.12))
  (gr_line (start ${x0} ${y1}) (end ${x0} ${y0}) (layer "Edge.Cuts") (width 0.12))

  ; Internal rectangular slot cutout in Edge.Cuts
  (gr_rect (start ${x0 + 46} ${y0 + 16}) (end ${x0 + 52} ${y0 + 24}) (layer "Edge.Cuts") (width 0.12))

  ; Board silkscreen text using variable expansion
  (gr_text "\${BANNER} \${TITLE}" (at ${x0 + 30} ${y0 + 5} 0) (layer "F.Silkscreen")
    (effects (font (size 1.4 1.4) (thickness 0.18)))
  )

  ; Mounting holes (np_thru_hole) near corners
  (footprint "MountingHole:MountingHole_3.2mm_M3" (layer "F.Cu") (at ${x0 + 4 + shiftMountX} ${y0 + 4})
    (property "Reference" "MH1" (at 0 0))
    (property "Value" "M3" (at 0 0))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )
  (footprint "MountingHole:MountingHole_3.2mm_M3" (layer "F.Cu") (at ${x1 - 4} ${y0 + 4})
    (property "Reference" "MH2" (at 0 0))
    (property "Value" "M3" (at 0 0))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )
  (footprint "MountingHole:MountingHole_3.2mm_M3" (layer "F.Cu") (at ${x0 + 4} ${y1 - 4})
    (property "Reference" "MH3" (at 0 0))
    (property "Value" "M3" (at 0 0))
    (pad "1" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )

  ; Castellated edge half-hole header on left vertical edge (x = x0)
  (footprint "Connector_PinHeader:Castellated_1x03" (layer "F.Cu") (at ${x0} ${y0 + 15})
    (property "Reference" "J_CAST" (at 2 0))
    (property "Value" "CAST_3P" (at 2 2))
    (property "castellated" "yes")
    (pad "1" thru_hole oval (at 0 0) (size 1.6 1.8) (drill 1.0) (layers "*.Cu" "*.Mask") (net 1 "GND"))
    (pad "2" thru_hole oval (at 0 2.54) (size 1.6 1.8) (drill 1.0) (layers "*.Cu" "*.Mask") (net 2 "+3V3"))
    (pad "3" thru_hole oval (at 0 5.08) (size 1.6 1.8) (drill 1.0) (layers "*.Cu" "*.Mask") (net 3 "SPI_CLK"))
  )

  ; USB-C / slotted drill component with embedded/external 3D model reference
  (footprint "Connector_USB:USB_C_Receptacle" (layer "F.Cu") (at ${x0 + 20} ${y0 + 6} 0)
    (property "Reference" "J1" (at 0 -4))
    (property "Value" "USB_C" (at 0 4))
    (fp_rect (start -4.5 -3.5) (end 4.5 3.5) (layer "F.Fab") (width 0.1))
    (fp_rect (start -5.0 -4.0) (end 5.0 4.0) (layer "F.CrtYd") (width 0.05))
    (pad "S1" thru_hole oval (at -4.3 0) (size 1.6 2.6) (drill oval 0.8 1.8) (layers "*.Cu" "*.Mask"))
    (pad "S2" thru_hole oval (at 4.3 0) (size 1.6 2.6) (drill oval 0.8 1.8) (layers "*.Cu" "*.Mask"))
    (model "kicad-embed://model/usbc_body.step"
      (offset (xyz 0 0 0))
      (scale (xyz 1 1 1))
      (rotate (xyz 0 0 0))
    )
  )

  ; Primary MCU IC on top (U1) with parametric body fallback + SMD pads
  (footprint "Package_QFP:LQFP-32_7x7mm" (layer "F.Cu") (at ${x0 + 28} ${y0 + 20} 0)
    (property "Reference" "U1" (at 0 -5))
    (property "Value" "STM32F4" (at 0 5))
    (fp_text user "\${REFERENCE} \${VALUE}" (at 0 0) (layer "F.SilkS") (effects (font (size 0.9 0.9))))
    (fp_rect (start -3.5 -3.5) (end 3.5 3.5) (layer "F.Fab") (width 0.12))
    (fp_rect (start -4.2 -4.2) (end 4.2 4.2) (layer "F.CrtYd") (width 0.05))
    (pad "1" smd roundrect (at -4.0 -2.0 0) (size 1.2 0.45) (layers "F.Cu" "F.Paste" "F.Mask") (roundrect_rratio 0.25) (net 3 "SPI_CLK"))
    (pad "2" smd roundrect (at 4.0 2.0 0) (size 1.2 0.45) (layers "F.Cu" "F.Paste" "F.Mask") (roundrect_rratio 0.25) (net 2 "+3V3"))
  )

  ; Back-side resistor R1 using VRML external model
  (footprint "Resistor_SMD:R_0805" (layer "B.Cu") (at ${x0 + 28} ${y0 + 30} 90)
    (property "Reference" "R1" (at 0 1.5))
    (property "Value" "10k" (at 0 -1.5))
    (fp_rect (start -1.0 -0.6) (end 1.0 0.6) (layer "B.Fab") (width 0.1))
    (pad "1" smd rect (at -0.95 0 90) (size 0.9 1.3) (layers "B.Cu" "B.Mask"))
    (pad "2" smd rect (at 0.95 0 90) (size 0.9 1.3) (layers "B.Cu" "B.Mask"))
    (model "models/res_0805.wrl"
      (offset (xyz 0 0 0))
      (scale (xyz 1 1 1))
      (rotate (xyz 0 0 0))
    )
  )

  ; Copper traces on F.Cu, In1.Cu, In2.Cu, B.Cu
  (segment (start ${x0 + 24} ${y0 + 18}) (end ${x0 + 18} ${y0 + 18}) (width 0.35) (layer "F.Cu") (net 3))
  (arc (start ${x0 + 18} ${y0 + 18}) (mid ${x0 + 15} ${y0 + 17}) (end ${x0 + 13} ${y0 + 14}) (width 0.35) (layer "F.Cu") (net 3))
  (segment (start ${x0 + 22} ${y0 + 12}) (end ${x0 + 38} ${y0 + 12}) (width 0.6) (layer "In1.Cu") (net 2))
  (segment (start ${x0 + 22} ${y0 + 24}) (end ${x0 + 40} ${y0 + 24}) (width 0.45) (layer "In2.Cu") (net 1))
  (segment (start ${x0 + 28} ${y0 + 30}) (end ${x0 + 14} ${y0 + 30}) (width 0.4) (layer "B.Cu") (net 1))

  ; Via stitching through all 4 layers
  (via (at ${x0 + 22} ${y0 + 12}) (size 0.9) (drill 0.4) (layers "F.Cu" "B.Cu") (net 2))
  (via (at ${x0 + 22} ${y0 + 24}) (size 0.9) (drill 0.4) (layers "F.Cu" "B.Cu") (net 1))

  ; Filled copper zone on inner power plane In1.Cu
  (zone (net 2) (net_name "+3V3") (layer "In1.Cu")
    (polygon (pts (xy ${x0 + 8} ${y0 + 8}) (xy ${x0 + 42} ${y0 + 8}) (xy ${x0 + 42} ${y0 + 32}) (xy ${x0 + 8} ${y0 + 32})))
    (filled_polygon (layer "In1.Cu")
      (pts (xy ${x0 + 8} ${y0 + 8}) (xy ${x0 + 42} ${y0 + 8}) (xy ${x0 + 42} ${y0 + 32}) (xy ${x0 + 8} ${y0 + 32}))
    )
  )
${extraEmbeddedStep ? `
  (embedded_files
    (file
      (name "kicad-embed://model/usbc_body.step")
      (type model)
      (data "${stepBase64}")
    )
  )` : ''}
)`;
}

function makeStepBox(w = 8, d = 6, h = 2.8) {
  const prim = prismaticFromProfile({
    outer: [
      { kind: 'line', start: [-w / 2, -d / 2] },
      { kind: 'line', start: [w / 2, -d / 2] },
      { kind: 'line', start: [w / 2, d / 2] },
      { kind: 'line', start: [-w / 2, d / 2] },
    ],
    height: h,
    from: 0,
    tag: 'usbc',
  });
  return exportStep(brepFromPrismatic(prim, { id: 'usbc' }), { name: 'USB_C_Body' });
}

const SAMPLE_WRL = `#VRML V2.0 utf8
Transform {
  translation 0 0 0.2
  children [
    Shape {
      appearance Appearance {
        material Material {
          diffuseColor 0.2 0.25 0.35
        }
      }
      geometry Box { size 0.8 0.48 0.28 }
    }
  ]
}
`;

test('parseKicadSexpr handles nested lists, escaped quotes, comments, and atoms', () => {
  const ast = parseKicadSexpr(`
    ; Semicolon S-expression comment
    (kicad_pcb (version 20240108) (net 1 #PWR01) (property "NOTE" "Line1 \\"quoted\\"\\\\ok"))
  `);
  assert.equal(ast.length, 1);
  const top = ast[0];
  assert.ok(Array.isArray(top));
  assert.equal(top[0], 'kicad_pcb');
  assert.equal(top[2][2], '#PWR01');
  assert.equal(top[3][2].quoted, 'Line1 "quoted"\\ok');
});

test('importKicadPcb parses Edge.Cuts, cutouts, castellations, selective drills, inner copper, text vars, embedded STEP & VRML', async () => {
  const embeddedStep = makeStepBox(8.6, 6.2, 3.0);
  const pcbText = makeRealisticMultiLayerBoard({ extraEmbeddedStep: embeddedStep });

  const res = await importKicadPcbAsync(pcbText, {
    fileName: 'sensor_carrier.kicad_pcb',
    externalModels: { 'models/res_0805.wrl': SAMPLE_WRL },
    vrmlUnitScaleMM: 2.54,
  });

  // 1. Strict B-rep validity on board solid with cutouts + castellations + ovals + mounting drills
  assert.equal(res.boardCheck.valid, true, `Expected valid strict B-rep, got: ${JSON.stringify(res.boardCheck.issues)}`);
  assert.equal(res.thicknessMM, 1.6);

  // Dimensions: 60x40x1.6 board
  const sizeX = res.boundsMM.max[0] - res.boundsMM.min[0];
  const sizeY = res.boundsMM.max[1] - res.boundsMM.min[1];
  const sizeZ = res.boundsMM.max[2] - res.boundsMM.min[2];
  assert.ok(Math.abs(sizeX - 60) < 0.05, `Expected width 60, got ${sizeX}`);
  assert.ok(Math.abs(sizeY - 40) < 0.05, `Expected height 40, got ${sizeY}`);
  assert.ok(Math.abs(sizeZ - 1.6) < 1e-4);

  // Castellated holes detected accurately (3 on J_CAST, not MH1..3 or J1)
  const castellations = res.holes.filter(h => h.castellated);
  assert.equal(castellations.length, 3, `Expected 3 castellated edge holes, found ${castellations.length}`);
  assert.ok(res.holes.some(h => h.kind === 'cutout'));
  assert.ok(res.holes.some(h => h.kind === 'np_thru_hole' && h.refdes === 'MH1'));
  assert.ok(res.holes.some(h => h.kind === 'thru_hole' && h.shape === 'oval' && h.refdes === 'J1'));

  // Physical volume check: full rectangle (60*40*1.6 = 3840) minus corner arc, cutout, 3x M3, 3 castellations, 2 oval slots
  const mass = brepMassProperties(res.boardBrep, 1.0);
  assert.ok(mass.volume > 3400 && mass.volume < 3800, `Unexpected board volume ${mass.volume}`);

  // 2. Text variable expansion (`${BANNER} ${TITLE}` -> `REV-2.1-PRO SolidCraft Sensor Carrier`)
  assert.equal(res.raw.textVariables.REVISION, '2.1');
  const silk = res.layers.find(l => l.name === 'F.SilkS');
  assert.ok(silk, 'Expected F.SilkS layer');
  assert.ok(silk.linePositions.length > 0, 'Expected silkscreen vector stroke text geometry');

  // 3. Outer & Inner copper stackup layers (`F.Cu`, `In1.Cu`, `In2.Cu`, `B.Cu`)
  const fCu = res.layers.find(l => l.name === 'F.Cu');
  const in1 = res.layers.find(l => l.name === 'In1.Cu');
  const in2 = res.layers.find(l => l.name === 'In2.Cu');
  const bCu = res.layers.find(l => l.name === 'B.Cu');
  assert.ok(fCu && in1 && in2 && bCu, 'Expected all 4 copper layers');
  assert.ok(fCu.indices.length > 0 && in1.indices.length > 0 && in2.indices.length > 0 && bCu.indices.length > 0);
  assert.ok(fCu.zMM > in1.zMM && in1.zMM > in2.zMM && in2.zMM > bCu.zMM, 'Stackup Z ordering invalid');

  // 4. 3D Component resolution (embedded STEP + external VRML + B.Cu side + parametric fallback + MountingHole skipped)
  const usbc = res.components.find(c => c.refdes === 'J1');
  const mcu = res.components.find(c => c.refdes === 'U1');
  const resR1 = res.components.find(c => c.refdes === 'R1');
  const mh = res.components.find(c => c.refdes === 'MH1');
  assert.ok(usbc && usbc.sourceKind === 'embedded-step' && usbc.breps.length === 1);
  assert.ok(mcu && mcu.sourceKind === 'parametric' && mcu.breps.length === 1);
  assert.ok(resR1 && resR1.sourceKind === 'vrml' && resR1.side === 'B.Cu');
  assert.equal(mh, undefined, 'MountingHole footprint should not generate spurious 3D block');
});

test('importKicadPcb supports selective drill inclusion/exclusion (np_thru_hole, vias, deselected ids)', () => {
  const pcbText = makeRealisticMultiLayerBoard();
  const base = importKicadPcb(pcbText);
  const baseVol = brepMassProperties(base.boardBrep, 1.0).volume;

  const noDrills = importKicadPcb(pcbText, {
    drills: {
      includeNpThruHoles: false,
      includeThruHoles: false,
      includeCastellations: false,
      includeVias: false,
    },
  });
  const noDrillsVol = brepMassProperties(noDrills.boardBrep, 1.0).volume;
  assert.ok(noDrillsVol > baseVol + 30, 'Excluding drills should increase board solid volume');

  const withVias = importKicadPcb(pcbText, {
    drills: { includeVias: true },
  });
  assert.equal(withVias.boardCheck.valid, true);
  const withViasVol = brepMassProperties(withVias.boardBrep, 1.0).volume;
  assert.ok(withViasVol < baseVol, 'Including via drills should slightly reduce solid volume');
});

test('parseVrmlModel parses KiCad WRL meshes with transforms & colors', () => {
  const parsed = parseVrmlModel(SAMPLE_WRL, { unitScaleMM: 2.54 });
  assert.ok(parsed);
  assert.ok(parsed.indices.length === 36); // box = 12 triangles = 36 indices
  assert.ok(Math.abs(parsed.color[2] - 0.35) < 1e-4);
});

test('#5440 importKicadPcb rejects negative, zero, and non-finite board thickness instead of silently clamping to 0.1 mm', () => {
  for (const badThickness of [-2.5, 0, 'NaN', 'Infinity', '-Infinity']) {
    const pcbText = makeRealisticMultiLayerBoard({ thickness: badThickness });
    assert.throws(
      () => importKicadPcb(pcbText),
      RangeError,
      `thickness=${badThickness} must throw RangeError`,
    );
  }
  // Sub-minimum positive thickness (< 0.1 mm) clamps with an explicit diagnostic warning.
  const thin = importKicadPcb(makeRealisticMultiLayerBoard({ thickness: 0.05 }));
  assert.equal(thin.thicknessMM, 0.1);
  assert.ok(
    thin.diagnostics.some(d => /below minimum 0\.1 mm/i.test(d)),
    `expected diagnostic warning, got: ${JSON.stringify(thin.diagnostics)}`,
  );
  // Omitted (general (thickness ...)) defaults cleanly to 1.6 mm without warnings.
  const omitted = makeRealisticMultiLayerBoard().replace(/\(thickness\s+[^)]+\)/, '');
  const defRes = importKicadPcb(omitted);
  assert.equal(defRes.thicknessMM, 1.6);
  assert.equal(defRes.diagnostics.filter(d => /thickness/i.test(d)).length, 0);
});

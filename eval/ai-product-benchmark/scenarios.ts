import { boundsOf } from '../../packages/barocss-cad-model/src/engine/bounds';
import { checkSpec } from '../../packages/barocss-cad-model/src/chat/spec';
import { assemblyBodies, checkAssembly } from '../../packages/barocss-cad-model/src/team/assembly';
import { treeOfDoc } from '../../packages/barocss-cad-model/src/chat/robot';
import { forwardKinematics } from '../../packages/barocss-cad-model/src/robot/fk';
import { jointSettingsOut } from '../../packages/barocss-cad-model/src/robot/units';
import { printability } from '../../packages/barocss-cad-model/src/print/rules';
import { massProperties, wallThickness } from '../../packages/barocss-cad-model/src/analysis/analysis';
import { cylindersOf, distinctCylinders, parallel, axisDistance } from '../../packages/barocss-cad-model/bench/rb9/measure';
import { brepsFor, type BodyResult } from '../../packages/barocss-cad-model/src/engine/evaluate';
import { faceTableFrom } from '../../packages/barocss-cad-model/src/assembly/faces';
import {
  validate3mfExport,
  validateAssemblyStability,
  validateBomExport,
  validateStepExport,
  validateSvgDrawingExport,
  validateUrdfExport,
} from './exports';
import type { BenchmarkScenario, CheckOutcome, ReplayStep } from './types';

const featCmd = (command: string, values: Record<string, unknown>, extra: Record<string, unknown> = {}, note?: string): ReplayStep => ({
  tool: 'features',
  args: { action: 'command', command, values, ...extra },
  ...(note ? { note } : {}),
});

const partCmd = (part: string, command: string, values: Record<string, unknown>, extra: Record<string, unknown> = {}): ReplayStep => ({
  tool: 'features',
  args: { action: 'command', part, command, values, ...extra },
});

const addMate = (kind: string, a: [string, string], b: [string, string], extra: Record<string, unknown> = {}): ReplayStep => ({
  tool: 'assembly',
  args: { action: 'add_mate', kind, a: { part: a[0], face: a[1] }, b: { part: b[0], face: b[1] }, ...extra },
});

function bboxDims(bodies: readonly BodyResult[]): [number, number, number] | null {
  if (!bodies.length) return null;
  const b = boundsOf(bodies);
  return [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
}

function near(a: number, b: number, tol = 1e-2): boolean {
  return Number.isFinite(a) && Math.abs(a - b) <= tol;
}

function check(id: string, pass: boolean, detail: string): CheckOutcome {
  return { id, pass, detail };
}

function totalVolume(bodies: readonly BodyResult[]): number {
  return bodies.reduce((sum, b) => sum + (b.volume ?? 0), 0);
}

// ═══════════════════════════════════════════════════════════════════════════════
// 10 CORE MECHANICAL SCENARIOS (M01–M10, aligned with B01–B10)
// ═══════════════════════════════════════════════════════════════════════════════

const M01: BenchmarkScenario = {
  id: 'M01',
  alignedWith: 'B01',
  category: 'mechanical',
  title: 'Mounting bracket with holes, fillet & requirements',
  summary: 'Aluminum 6061 mounting bracket plate (80 × 50 × 8 mm) with two Ø6 mm through holes, R2 edge fillet, and executable Hard Spec requirements.',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Build an aluminum 6061 mounting bracket 80 mm wide, 50 mm deep, 8 mm thick with two Ø6 mm through holes at (20, 25) and (60, 25), and an R2 mm fillet along the front top edge. Set hard requirements verifying the 80 mm width and single solid body and run check_spec.',
      steps: [
        { tool: 'describe', args: { command: 'fillet' }, note: 'inspect fillet schema' },
        {
          tool: 'requirements',
          args: {
            action: 'set',
            requirements: [
              { id: 'width-80', source: '80 mm wide', hard: true, check: { op: '==', query: { fn: 'bbox', axis: 'x' }, value: 80, tol: 0.1, unit: 'mm' } },
              { id: 'single-solid', source: 'single solid body', hard: true, check: { op: '==', query: { fn: 'count_solids' }, value: 1 } },
            ],
          },
        },
        featCmd('box', { w: 80, d: 50, h: 8, x: 0, y: 0, z: 0 }),
        featCmd('hole', { type: 'through', d: 6, x: 20, y: 25 }, { faces: ['n1.top'] }),
        featCmd('hole', { type: 'through', d: 6, x: 60, y: 25 }, { faces: ['n1.top'] }),
        featCmd('fillet', { radius: 2 }, { edges: [{ between: ['n1.top', 'n1.side0'] }] }),
        { tool: 'features', args: { action: 'material', material: 'al6061' } },
        { tool: 'requirements', args: { action: 'check' } },
      ],
    },
  ],
  async verify({ doc, bodies, evaluate }) {
    const dims = bboxDims(bodies);
    const cyls = distinctCylinders(cylindersOf(bodies));
    const bores = cyls.filter(c => near(c.r, 3, 0.05) && parallel(c.a, [0, 0, 1]));
    const hasCurvedFillet = bodies.some(b => b.mesh.faces.some(f => f.kind === 'curved' && !bores.some(h => f.exact?.kind === 'cylinder' && near(f.exact.r, h.r, 0.05))));
    const spec = doc.requirements?.length ? await checkSpec(doc, bodies, evaluate) : null;
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('bbox', !!dims && near(dims[0], 80) && near(dims[1], 50) && near(dims[2], 8), `dims=${dims?.map(v => v.toFixed(2)).join('x')}`),
      check('two-bores', bores.length === 2, `Ø6 bores=${bores.length}`),
      check('fillet-present', hasCurvedFillet, `filletCurvedFaces=${hasCurvedFillet}`),
      check('spec-pass', !!spec && spec.summary.hard_failing === 0 && spec.summary.pass >= 2, spec ? `pass=${spec.summary.pass}, hard_failing=${spec.summary.hard_failing}` : 'no requirements'),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

const M02: BenchmarkScenario = {
  id: 'M02',
  alignedWith: 'B02',
  category: 'mechanical',
  title: 'Electronics enclosure (box + shell + wall check)',
  summary: 'Open-top ABS electronics enclosure (100 × 70 × 35 mm) with 2.5 mm uniform shell walls, side cable entry hole, and wall-thickness verification.',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Design an open-top electronics enclosure 100 mm wide, 70 mm deep, 35 mm tall in ABS with 2.5 mm shell walls and a Ø10 mm cable hole centered on the front wall 15 mm above the bottom. Verify minimum wall thickness is at least 2.0 mm.',
      steps: [
        {
          tool: 'requirements',
          args: {
            action: 'set',
            requirements: [
              { id: 'min-wall', source: 'minimum wall thickness is at least 2.0 mm', hard: true, check: { op: '>=', query: { fn: 'min_wall' }, value: 2.0, unit: 'mm' } },
              { id: 'outer-x', source: '100 mm wide', hard: true, check: { op: '==', query: { fn: 'bbox', axis: 'x' }, value: 100, tol: 0.1, unit: 'mm' } },
            ],
          },
        },
        featCmd('box', { w: 100, d: 70, h: 35, x: 0, y: 0, z: 0 }),
        featCmd('shell', { t: 2.5 }, { faces: ['n1.top'] }),
        featCmd('hole', { type: 'blind', d: 10, depth: 2.5, x: 50, y: 15 }, { faces: [{ normal: [0, -1, 0], pick: 'max' }] }),
        { tool: 'features', args: { action: 'material', material: 'abs' } },
        { tool: 'query', args: { action: 'wall', below: 2.0 } },
        { tool: 'requirements', args: { action: 'check' } },
      ],
    },
  ],
  async verify({ doc, bodies, evaluate }) {
    const dims = bboxDims(bodies);
    const vol = totalVolume(bodies);
    const fullBoxVol = 100 * 70 * 35;
    const wall = bodies[0] ? wallThickness(bodies[0]) : null;
    const minWall = typeof wall?.thinnest === 'number' ? wall.thinnest : 0;
    const spec = doc.requirements?.length ? await checkSpec(doc, bodies, evaluate) : null;
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('bbox', !!dims && near(dims[0], 100) && near(dims[1], 70) && near(dims[2], 35), `dims=${dims?.map(v => v.toFixed(2)).join('x')}`),
      check('shelled-cavity', vol > 0 && vol < fullBoxVol * 0.45, `volume=${vol.toFixed(1)} mm3 (< 45% of solid ${fullBoxVol})`),
      check('wall-thickness', minWall >= 2.0, `minWall=${minWall.toFixed(3)} mm`),
      check('spec-pass', !!spec && spec.summary.hard_failing === 0 && spec.summary.pass >= 2, spec ? `pass=${spec.summary.pass}, hard_failing=${spec.summary.hard_failing}` : 'no requirements'),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

const M03: BenchmarkScenario = {
  id: 'M03',
  alignedWith: 'B03',
  category: 'mechanical',
  title: 'Stepped shaft / flange (revolve + chamfer + mass check)',
  summary: 'Revolved steel stepped flange shaft (Ø40 × 8 mm flange + Ø20 × 32 mm shaft) with end chamfer and mass property verification.',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Model a steel stepped shaft with flange by revolving a 2D profile 360° around the Y axis: flange radius 20 mm for 8 mm length, shaft radius 10 mm for 32 mm length (40 mm overall). Add a 1 mm chamfer on the shaft end and verify steel mass properties.',
      steps: [
        {
          tool: 'features',
          args: {
            action: 'add',
            features: [
              {
                kind: 'sketch',
                profile: 'polygon',
                points: [[0, 0], [20, 0], [20, 8], [10, 8], [10, 40], [0, 40]],
              },
              {
                kind: 'revolve',
                sketch: 0,
                axis: 'y',
                origin: [0, 0],
                angle: 360,
              },
            ],
          },
        },
        featCmd('chamfer', { distance: 1 }, { edges: [{ between: [{ normal: [0, 1, 0], pick: 'max' }, 'n1.side3'] }] }),
        { tool: 'features', args: { action: 'material', material: 'steel' } },
        { tool: 'query', args: { action: 'mass' } },
      ],
    },
  ],
  async verify({ doc, bodies }) {
    const dims = bboxDims(bodies);
    const vol = totalVolume(bodies);
    // Theoretical stepped shaft volume before 1 mm chamfer: pi*(20^2*8 + 10^2*32) = pi*6400 ≈ 20106.19 mm^3
    const expectedNoChamfer = Math.PI * (20 * 20 * 8 + 10 * 10 * 32);
    const mp = massProperties(doc, bodies)[0];
    const massG = typeof mp?.mass === 'number' ? mp.mass : 0;
    const matName = String(mp?.material ?? '');
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('bbox', !!dims && near(dims[0], 40, 0.2) && near(dims[1], 40, 0.2) && near(dims[2], 40, 0.2), `dims=${dims?.map(v => v.toFixed(2)).join('x')}`),
      check('revolve-chamfer-vol', vol > expectedNoChamfer - 150 && vol < expectedNoChamfer - 5, `volume=${vol.toFixed(1)} mm3 (un-chamfered=${expectedNoChamfer.toFixed(1)})`),
      check('steel-mass', matName.toLowerCase().includes('steel') && massG > 140 && massG < 170, `material=${matName}, mass=${massG.toFixed(2)} g`),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

const M04: BenchmarkScenario = {
  id: 'M04',
  alignedWith: 'B04',
  category: 'mechanical',
  title: 'Swept conduit elbow',
  summary: 'Circular Ø16 mm conduit swept along a straight-bend-straight path (30 mm straight, R20 90° bend toward +X, 25 mm straight).',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Create a swept conduit solid from a Ø16 mm circular sketch on XY along a path: 30 mm straight up +Z, a 90° bend of radius 20 mm toward +X, and a 25 mm straight outlet.',
      steps: [
        { tool: 'describe', args: { feature: 'sweep' }, note: 'inspect sweep node schema' },
        {
          tool: 'features',
          args: {
            action: 'add',
            features: [
              { kind: 'sketch', profile: 'circle', center: [0, 0], radius: 8 },
              {
                kind: 'sweep',
                sketch: 0,
                path: [
                  { kind: 'straight', length: 30 },
                  { kind: 'bend', radius: 20, angle: 90, toward: 'x' },
                  { kind: 'straight', length: 25 },
                ],
              },
            ],
          },
        },
        { tool: 'query', args: { action: 'summary' } },
      ],
    },
  ],
  async verify({ bodies }) {
    const dims = bboxDims(bodies);
    const vol = totalVolume(bodies);
    // Centerline length = 30 + (pi/2)*20 + 25 = 86.4159 mm; area = pi*8^2 = 201.0619 mm^2 -> V ≈ 17374.9 mm^3
    const expectedVol = Math.PI * 64 * (30 + (Math.PI / 2) * 20 + 25);
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('bbox-sweep', !!dims && near(dims[0], 53, 0.5) && near(dims[1], 16, 0.5) && near(dims[2], 58, 0.5), `dims=${dims?.map(v => v.toFixed(2)).join('x')}`),
      check('sweep-volume', Math.abs(vol - expectedVol) / expectedVol < 0.03, `volume=${vol.toFixed(1)} vs expected ${expectedVol.toFixed(1)} mm3`),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

const M05: BenchmarkScenario = {
  id: 'M05',
  alignedWith: 'B05',
  category: 'mechanical',
  title: 'Static 2-part assembly with face mate & clearance check',
  summary: 'Two-part assembly with grounded base plate (80 × 50 × 8 mm) and mated top block (40 × 30 × 15 mm) verified interference-free.',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Build a 2-part static assembly: Base plate 80 × 50 × 8 mm grounded at origin, and TopBlock 40 × 30 × 15 mm mated flush on the Base top face centered at x=20, y=10. Run a clearance check to confirm zero interference.',
      steps: [
        { tool: 'assembly', args: { action: 'add_part', name: 'Base', grounded: true } },
        partCmd('p1', 'box', { w: 80, d: 50, h: 8, x: 0, y: 0, z: 0 }),
        { tool: 'assembly', args: { action: 'add_part', name: 'TopBlock' } },
        partCmd('p2', 'box', { w: 40, d: 30, h: 15, x: 0, y: 0, z: 0 }),
        addMate('coincident', ['p1', 'n1.top'], ['p2', 'n1.bottom']),
        addMate('distance', ['p1', 'origin:yz'], ['p2', 'origin:yz'], { distance: 20 }),
        addMate('distance', ['p1', 'origin:xz'], ['p2', 'origin:xz'], { distance: 10 }),
        { tool: 'query', args: { action: 'clearance' } },
      ],
    },
  ],
  async verify({ doc, evaluate }) {
    const placed = await assemblyBodies(doc, evaluate);
    const gate = await checkAssembly(doc, evaluate);
    const p2Bodies = placed.get('p2') ?? [];
    const p2Bounds = p2Bodies.length ? boundsOf(p2Bodies) : null;
    const checks: CheckOutcome[] = [
      check('two-parts', (doc.instances?.length ?? 0) === 2, `instances=${doc.instances?.length ?? 0}`),
      check('topblock-pose', !!p2Bounds && near(p2Bounds.min[0], 20) && near(p2Bounds.min[1], 10) && near(p2Bounds.min[2], 8), `p2.min=${p2Bounds?.min.map(v => v.toFixed(2)).join(',')}`),
      check('assembly-clearance', gate.verdict === 'pass', `verdict=${gate.verdict}`),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

const M06: BenchmarkScenario = {
  id: 'M06',
  alignedWith: 'B06',
  category: 'mechanical',
  title: '2D drawing generation + auto-dimension + SVG export check',
  summary: 'Machined mounting plate with two through holes projected onto an A4 2D drawing sheet with auto-dimensioning and verified SVG output.',
  expectedArtifacts: ['svg'],
  turns: [
    {
      prompt: 'Create a 90 × 50 × 10 mm plate with two Ø8 mm through holes at (20, 25) and (70, 25). Generate an A4 third-angle 2D engineering drawing with front, top, and right views, run auto-dimension, and verify inline SVG dimensions.',
      steps: [
        featCmd('box', { w: 90, d: 50, h: 10, x: 0, y: 0, z: 0 }),
        featCmd('hole', { type: 'through', d: 8, x: 20, y: 25 }, { faces: ['n1.top'] }),
        featCmd('hole', { type: 'through', d: 8, x: 70, y: 25 }, { faces: ['n1.top'] }),
        { tool: 'drawing', args: { action: 'set', sheet: 'A4', projection: 'third', views: ['front', 'top', 'right'], title: 'M06 Mounting Plate' } },
        { tool: 'drawing', args: { action: 'auto' } },
        { tool: 'drawing', args: { action: 'dimensions', include_diameters: true, include_svg: true } },
      ],
    },
  ],
  async verify({ doc, bodies, toolTrace }) {
    const svgArtifact = validateSvgDrawingExport(doc, 'M06 Mounting Plate', { minDimensions: 3 });
    const dimCall = [...toolTrace].reverse().find(t => t.tool === 'drawing' && t.action === 'dimensions' && !t.isError);
    let inlineSvgOk = false;
    if (dimCall) {
      const parsed = JSON.parse(dimCall.content) as { image?: { text?: string } };
      inlineSvgOk = typeof parsed.image?.text === 'string' && parsed.image.text.includes('<svg');
    }
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('svg-export', svgArtifact.valid, svgArtifact.detail),
      check('tool-inline-svg', inlineSvgOk, `inlineSvgReturned=${inlineSvgOk}`),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [svgArtifact] };
  },
};

const M07: BenchmarkScenario = {
  id: 'M07',
  alignedWith: 'B07',
  category: 'mechanical',
  title: 'Neutral exchange round-trip (STEP + 3MF export validation)',
  summary: 'Flanged housing block with bore and edge fillet validated through real ISO-10303-21 STEP export/re-import round-trip and manifold 3MF export.',
  expectedArtifacts: ['step', '3mf'],
  turns: [
    {
      prompt: 'Model an aluminum 6061 flanged block 60 × 60 × 20 mm with a centered Ø24 mm through bore and R2 mm fillets on two top edges, ready for neutral STEP and 3MF export.',
      steps: [
        featCmd('box', { w: 60, d: 60, h: 20, x: 0, y: 0, z: 0 }),
        featCmd('hole', { type: 'through', d: 24, x: 30, y: 30 }, { faces: ['n1.top'] }),
        featCmd('fillet', { radius: 2 }, { edges: [{ between: ['n1.top', 'n1.side0'] }] }),
        { tool: 'features', args: { action: 'material', material: 'al6061' } },
        { tool: 'query', args: { action: 'summary' } },
      ],
    },
  ],
  async verify({ doc, bodies }) {
    const stepArtifact = validateStepExport(doc, 'M07_Flanged_Block', { roundTrip: true });
    const threeMfArtifact = await validate3mfExport(doc, bodies, 'M07 Flanged Block');
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('step-roundtrip', stepArtifact.valid, stepArtifact.detail),
      check('3mf-manifold', threeMfArtifact.valid, threeMfArtifact.detail),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [stepArtifact, threeMfArtifact] };
  },
};

const M08: BenchmarkScenario = {
  id: 'M08',
  alignedWith: 'B08',
  category: 'mechanical',
  title: 'Upstream parameter edit preserving downstream fillet',
  summary: 'Multi-turn parametric block (width=80 -> 100 mm) with hole and downstream top-edge fillet surviving upstream resize intact.',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Create a parametric block using named parameters width=80, depth=40, height=15 mm bound to the box dimensions, add a Ø8 mm through hole at (20, 20), and add an R2 mm fillet on the front top edge.',
      steps: [
        featCmd('box', { w: 80, d: 40, h: 15, x: 0, y: 0, z: 0 }),
        {
          tool: 'features',
          args: {
            action: 'parameters',
            add: { width: 80, depth: 40, height: 15 },
            bind: [
              { feature: 1, value: 'w', parameter: 'width' },
              { feature: 1, value: 'd', parameter: 'depth' },
              { feature: 1, value: 'h', parameter: 'height' },
            ],
          },
        },
        featCmd('hole', { type: 'through', d: 8, x: 20, y: 20 }, { faces: ['n1.top'] }),
        featCmd('fillet', { radius: 2 }, { edges: [{ between: ['n1.top', 'n1.side0'] }] }),
      ],
    },
    {
      prompt: 'Update parameter width from 80 mm to 100 mm and confirm the downstream R2 fillet remains healthy.',
      steps: [
        { tool: 'features', args: { action: 'parameters', set: { width: 100 } } },
        { tool: 'query', args: { action: 'summary' } },
      ],
    },
  ],
  async verify({ doc, bodies }) {
    const dims = bboxDims(bodies);
    const filletNode = doc.nodes.find(n => n.kind === 'fillet');
    const filletHeld = filletNode && 'held' in filletNode ? Boolean((filletNode as { held?: unknown }).held) : false;
    const curvedFaces = bodies.flatMap(b => b.mesh.faces).filter(f => f.kind === 'curved');
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('resized-bbox', !!dims && near(dims[0], 100) && near(dims[1], 40) && near(dims[2], 15), `dims=${dims?.map(v => v.toFixed(2)).join('x')}`),
      check('parameter-updated', doc.parameters?.width === 100, `width=${doc.parameters?.width}`),
      check('fillet-survived', !!filletNode && !filletHeld && curvedFaces.length >= 2, `filletHeld=${filletHeld}, curvedFaces=${curvedFaces.length}`),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

const M09: BenchmarkScenario = {
  id: 'M09',
  alignedWith: 'B09',
  category: 'mechanical',
  title: 'Refusal & self-repair (oversized shell triggers kernel refusal)',
  summary: 'Oversized 25 mm shell on a 40 × 30 × 10 mm block triggers a real kernel refusal; agent inspects refusal and self-repairs with 2 mm wall thickness on the next turn.',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Build a 40 × 30 × 10 mm box and shell it open from the top face with wall thickness 25 mm (if the kernel refuses because the wall is too thick, recover with a safe 2 mm wall thickness).',
      steps: [
        featCmd('box', { w: 40, d: 30, h: 10, x: 0, y: 0, z: 0 }),
        {
          tool: 'features',
          args: { action: 'command', command: 'shell', faces: ['n1.top'], values: { t: 25 } },
          expectRefusal: true,
          note: 'deliberately oversized shell wall triggers kernel refusal',
        },
      ],
    },
    {
      prompt: 'The previous shell of 25 mm was refused because it exceeds the 10 mm box height. Repair the shell using a valid 2 mm wall thickness and check wall thickness.',
      steps: [
        featCmd('shell', { t: 2 }, { faces: ['n1.top'] }, 'self-repair with safe 2 mm wall'),
        { tool: 'query', args: { action: 'wall', below: 1.5 } },
      ],
    },
  ],
  async verify({ bodies, toolTrace }) {
    const dims = bboxDims(bodies);
    const vol = totalVolume(bodies);
    const wall = bodies[0] ? wallThickness(bodies[0]) : null;
    const minWall = typeof wall?.thinnest === 'number' ? wall.thinnest : 0;
    const hadRefusal = toolTrace.some(t => t.isError);
    const checks: CheckOutcome[] = [
      check('refusal-observed', hadRefusal, `refusals=${toolTrace.filter(t => t.isError).length}`),
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('bbox', !!dims && near(dims[0], 40) && near(dims[1], 30) && near(dims[2], 10), `dims=${dims?.map(v => v.toFixed(2)).join('x')}`),
      check('repaired-shell', vol > 0 && vol < 40 * 30 * 10 * 0.65 && minWall >= 1.9, `vol=${vol.toFixed(1)}, minWall=${minWall.toFixed(2)}`),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

const M10: BenchmarkScenario = {
  id: 'M10',
  alignedWith: 'B10',
  category: 'mechanical',
  title: 'Multi-hole patterned mounting plate + BOM check',
  summary: 'Aluminum 6061 mounting plate (120 × 80 × 8 mm) with 8 patterned Ø6 mm through holes (two linear rows of 4) and verified BOM & purchase CSV export.',
  expectedArtifacts: ['bom'],
  turns: [
    {
      prompt: 'Create a 120 × 80 × 8 mm aluminum 6061 mounting plate with two linear rows of four Ø6 mm through holes (8 holes total, 30 mm pitch along X, at y=20 and y=60). Generate the BOM output.',
      steps: [
        featCmd('box', { w: 120, d: 80, h: 8, x: 0, y: 0, z: 0 }),
        featCmd('hole', { type: 'through', d: 6, pat: 'row', pn: 4, pa: 30, pb: 0, x: 15, y: 20 }, { faces: ['n1.top'] }),
        featCmd('hole', { type: 'through', d: 6, pat: 'row', pn: 4, pa: 30, pb: 0, x: 15, y: 60 }, { faces: ['n1.top'] }),
        { tool: 'features', args: { action: 'material', material: 'al6061' } },
        { tool: 'query', args: { action: 'bom' } },
        { tool: 'query', args: { action: 'purchase_csv', withMade: true } },
      ],
    },
  ],
  async verify({ doc, bodies, evaluate }) {
    const dims = bboxDims(bodies);
    const bores = distinctCylinders(cylindersOf(bodies)).filter(c => near(c.r, 3, 0.05) && parallel(c.a, [0, 0, 1]));
    const bomArtifact = await validateBomExport(doc, evaluate, { minRows: 1 });
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('bbox', !!dims && near(dims[0], 120) && near(dims[1], 80) && near(dims[2], 8), `dims=${dims?.map(v => v.toFixed(2)).join('x')}`),
      check('eight-patterned-holes', bores.length === 8, `Ø6 bores=${bores.length}`),
      check('bom-export', bomArtifact.valid, bomArtifact.detail),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [bomArtifact] };
  },
};

// ═══════════════════════════════════════════════════════════════════════════════
// 10 ROBOTICS & HARDWARE STARTUP SCENARIOS (R01–R10)
// ═══════════════════════════════════════════════════════════════════════════════

const R01: BenchmarkScenario = {
  id: 'R01',
  alignedWith: 'Robotics-01',
  category: 'robotics',
  title: 'NEMA-17 stepper motor L-bracket mount + STEP export',
  summary: 'Aluminum 6061 NEMA-17 L-bracket with exact Ø22 mm pilot bore, 4× Ø3.4 mm M3 mounting holes on 31 mm square pattern, and verified STEP export.',
  expectedArtifacts: ['step'],
  turns: [
    {
      prompt: 'Design an aluminum 6061 NEMA-17 stepper motor L-bracket: 46 mm wide faceplate 5 mm thick and 48 mm tall at y=0..5, united with a 46 × 40 × 5 mm base flange at y=5..45. Cut a Ø22 mm central pilot bore at (x=23, z=26) and four Ø3.4 mm M3 mounting holes on the exact 31 mm × 31 mm NEMA-17 bolt pattern (±15.5 mm from pilot center) through the 5 mm faceplate.',
      steps: [
        featCmd('box', { w: 46, d: 5, h: 48, x: 0, y: 0, z: 0 }),
        featCmd('box', { w: 46, d: 40, h: 5, x: 0, y: 5, z: 0 }),
        featCmd('union', {}, { bodies: ['b1', 'b3'] }),
        featCmd('hole', { type: 'blind', d: 22, depth: 5, x: 23, y: 26 }, { faces: [{ normal: [0, -1, 0], pick: 'max' }] }),
        featCmd('hole', { type: 'blind', d: 3.4, depth: 5, x: 7.5, y: 10.5 }, { faces: [{ normal: [0, -1, 0], pick: 'max' }] }),
        featCmd('hole', { type: 'blind', d: 3.4, depth: 5, x: 38.5, y: 10.5 }, { faces: [{ normal: [0, -1, 0], pick: 'max' }] }),
        featCmd('hole', { type: 'blind', d: 3.4, depth: 5, x: 7.5, y: 41.5 }, { faces: [{ normal: [0, -1, 0], pick: 'max' }] }),
        featCmd('hole', { type: 'blind', d: 3.4, depth: 5, x: 38.5, y: 41.5 }, { faces: [{ normal: [0, -1, 0], pick: 'max' }] }),
        { tool: 'features', args: { action: 'material', material: 'al6061' } },
      ],
    },
  ],
  async verify({ doc, bodies }) {
    const cyls = distinctCylinders(cylindersOf(bodies)).filter(c => parallel(c.a, [0, 1, 0]));
    const pilot = cyls.find(c => near(c.r, 11, 0.05) && axisDistance(c, [23, 0, 26]) <= 0.1);
    const m3Targets: [number, number][] = [[7.5, 10.5], [38.5, 10.5], [7.5, 41.5], [38.5, 41.5]];
    const m3Found = m3Targets.every(([tx, tz]) => cyls.some(c => near(c.r, 1.7, 0.05) && axisDistance(c, [tx, 0, tz]) <= 0.1));
    const stepArtifact = validateStepExport(doc, 'R01_NEMA17_Bracket');
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('nema17-pilot-22mm', !!pilot, pilot ? `Ø${(pilot.r * 2).toFixed(2)} at (23,26)` : 'missing Ø22 pilot bore'),
      check('nema17-31mm-bolt-pattern', m3Found, `all 4 M3 holes on 31x31 mm pattern=${m3Found}`),
      check('step-export', stepArtifact.valid, stepArtifact.detail),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [stepArtifact] };
  },
};

const R02: BenchmarkScenario = {
  id: 'R02',
  alignedWith: 'Robotics-02',
  category: 'robotics',
  title: 'ESP32 enclosure parametric width resize preserving port clearance',
  summary: 'Parametric ESP32 sensor enclosure with bound width parameter, USB-C port hole, and board keep-out zone resized from 70 mm to 84 mm while preserving keep-out clearance.',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Build an open-top ESP32 enclosure with named parameter enc_width=70 mm (bound to box width), depth 45 mm, height 22 mm, 2.5 mm shell walls, and a Ø8 mm USB-C port hole at (14, 11) through the front wall. Add a keep-out box for the ESP32 board (origin [6, 8, 5], size [55, 28, 10], clearance 1 mm) and check keep-outs.',
      steps: [
        featCmd('box', { w: 70, d: 45, h: 22, x: 0, y: 0, z: 0 }),
        {
          tool: 'features',
          args: {
            action: 'parameters',
            add: { enc_width: 70 },
            bind: [{ feature: 1, value: 'w', parameter: 'enc_width' }],
          },
        },
        featCmd('shell', { t: 2.5 }, { faces: ['n1.top'] }),
        featCmd('hole', { type: 'blind', d: 8, depth: 2.5, x: 14, y: 11 }, { faces: [{ normal: [0, -1, 0], pick: 'max' }] }),
        {
          tool: 'requirements',
          args: {
            action: 'keepout',
            name: 'esp32-board',
            box: { frame: { origin: [6, 8, 5], normal: [0, 0, 1], xAxis: [1, 0, 0] }, size: [55, 28, 10] },
            clearance: 1,
          },
        },
        { tool: 'requirements', args: { action: 'keepouts' } },
      ],
    },
    {
      prompt: 'Widen enc_width from 70 mm to 84 mm for an extra LoRa module and re-verify that the ESP32 board keep-out remains clear and the front port hole survives.',
      steps: [
        { tool: 'features', args: { action: 'parameters', set: { enc_width: 84 } } },
        { tool: 'requirements', args: { action: 'keepouts' } },
      ],
    },
  ],
  async verify({ doc, bodies, toolTrace }) {
    const dims = bboxDims(bodies);
    const port = distinctCylinders(cylindersOf(bodies)).find(c => near(c.r, 4, 0.05) && parallel(c.a, [0, 1, 0]));
    const lastKeepout = [...toolTrace].reverse().find(t => t.tool === 'requirements' && t.action === 'keepouts' && !t.isError);
    let keepoutClear = false;
    if (lastKeepout) {
      const parsed = JSON.parse(lastKeepout.content) as { results?: { verdict?: string }[] };
      keepoutClear = !!parsed.results?.length && parsed.results.every(r => r.verdict === 'clear');
    }
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('resized-width-84', !!dims && near(dims[0], 84) && near(dims[1], 45) && near(dims[2], 22), `dims=${dims?.map(v => v.toFixed(2)).join('x')}`),
      check('param-enc-width', doc.parameters?.enc_width === 84, `enc_width=${doc.parameters?.enc_width}`),
      check('port-preserved', !!port, port ? `Ø${(port.r * 2).toFixed(1)} port preserved` : 'port lost'),
      check('keepout-clear', keepoutClear, `keepoutClear=${keepoutClear}`),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

const R03: BenchmarkScenario = {
  id: 'R03',
  alignedWith: 'Robotics-03',
  category: 'robotics',
  title: '2-link robot arm assembly with revolute joints & FK pose check',
  summary: 'Planar 2-DOF robot arm (L1=120 mm, L2=100 mm) assembled via concentric + coincident mates, joint limits configured, and forward kinematics verified at (45°, -30°).',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Build a 2-link planar robot arm assembly: Base 60 × 60 × 10 mm centered at origin with Ø10 mm center bore; UpperArm (p1) 140 × 20 × 6 mm with Ø10 mm bores at x=0 and x=120; Forearm (p2) 120 × 20 × 6 mm with Ø10 mm bores at x=0 and x=100. Mate them as two vertical-axis revolute joints, set limits ±150°, and evaluate forward kinematics at base~p1=45°, p1~p2=-30°.',
      steps: [
        featCmd('box', { w: 60, d: 60, h: 10, x: -30, y: -30, z: 0 }),
        featCmd('hole', { type: 'through', d: 10, x: 0, y: 0 }, { faces: ['n1.top'] }),
        { tool: 'assembly', args: { action: 'add_part', name: 'UpperArm' } },
        partCmd('p1', 'box', { w: 140, d: 20, h: 6, x: -10, y: -10, z: 0 }),
        partCmd('p1', 'hole', { type: 'through', d: 10, x: 0, y: 0 }, { faces: ['n1.top'] }),
        partCmd('p1', 'hole', { type: 'through', d: 10, x: 120, y: 0 }, { faces: ['n1.top'] }),
        { tool: 'assembly', args: { action: 'add_part', name: 'Forearm' } },
        partCmd('p2', 'box', { w: 120, d: 20, h: 6, x: -10, y: -10, z: 0 }),
        partCmd('p2', 'hole', { type: 'through', d: 10, x: 0, y: 0 }, { faces: ['n1.top'] }),
        partCmd('p2', 'hole', { type: 'through', d: 10, x: 100, y: 0 }, { faces: ['n1.top'] }),
        addMate('concentric', ['base', 'n2.side0'], ['p1', 'n2.side0']),
        addMate('coincident', ['base', 'n1.top'], ['p1', 'n1.bottom']),
        addMate('concentric', ['p1', 'n3.side0'], ['p2', 'n2.side0']),
        addMate('coincident', ['p1', 'n1.top'], ['p2', 'n1.bottom']),
        {
          tool: 'assembly',
          args: {
            action: 'set_joints',
            joints: {
              'base~p1': jointSettingsOut('revolute', { lower: -2.61799387799, upper: 2.61799387799, effort: 20, velocity: 4 }),
              'p1~p2': jointSettingsOut('revolute', { lower: -2.61799387799, upper: 2.61799387799, effort: 15, velocity: 4 }),
            },
          },
        },
        { tool: 'assembly', args: { action: 'joints' } },
        { tool: 'assembly', args: { action: 'pose', values: { 'base~p1': 45, 'p1~p2': -30 } } },
      ],
    },
  ],
  async verify({ doc, bodies, evaluate }) {
    const tree = await treeOfDoc(doc, bodies, evaluate);
    const revolutes = tree.joints.filter(j => j.type === 'revolute');
    const q1 = (45 * Math.PI) / 180;
    const q2 = (-30 * Math.PI) / 180;
    const fk = forwardKinematics(tree, { 'base~p1': q1, 'p1~p2': q2 });
    const m2 = fk.motions.get('p2');
    // At zero pose, p2's origin is at (120, 0, 16) in world frame.
    // Under q1 = +45 deg around Z at (0,0,0), the elbow (120, 0, 16) rotates to (120*cos45, 120*sin45, 16).
    // Forearm tip at local (100, 0, 0) in p2 frame (world zero (220, 0, 16)) moves to:
    const tipZero = [220, 0, 16];
    const tipFk = m2
      ? [
          m2.R[0] * tipZero[0] + m2.R[1] * tipZero[1] + m2.R[2] * tipZero[2] + m2.t[0],
          m2.R[3] * tipZero[0] + m2.R[4] * tipZero[1] + m2.R[5] * tipZero[2] + m2.t[1],
          m2.R[6] * tipZero[0] + m2.R[7] * tipZero[1] + m2.R[8] * tipZero[2] + m2.t[2],
        ]
      : null;
    const expX = 120 * Math.cos(q1) + 100 * Math.cos(q1 + q2);
    const expY = 120 * Math.sin(q1) + 100 * Math.sin(q1 + q2);
    const checks: CheckOutcome[] = [
      check('two-revolute-joints', revolutes.length === 2 && tree.problems.length === 0, `revolutes=${revolutes.length}, problems=${tree.problems.length}`),
      check('fk-tip-position', !!tipFk && near(tipFk[0], expX, 0.2) && near(tipFk[1], expY, 0.2), tipFk ? `tip=[${tipFk[0].toFixed(2)}, ${tipFk[1].toFixed(2)}] vs exp=[${expX.toFixed(2)}, ${expY.toFixed(2)}]` : 'no fk motion'),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

// R04 requests three rectangular prisms. Use the named, trimmed horizontal
// faces from placed native B-reps; a display bound or a clearance pass cannot prove seating.
type R04Brep = Extract<ReturnType<typeof brepsFor>, { breps: unknown }>['breps'][number];
const R04_POSITION_TOL_MM = 0.01;
function r04MountFace(brep: R04Brep | undefined, sign: 1 | -1) {
  if (!brep || brep.bodies.length !== 1 || brep.bodies[0].kind !== 'solid'
    || brep.shells.length !== 1 || !brep.shells[0].closed) return null;
  const planes = faceTableFrom([{ brep }]);
  const candidates = brep.faces.filter(face => {
    const plane = planes[face.name ?? face.id];
    return plane?.kind === 'plane' && near(plane.normal[2], sign, 1e-9);
  });
  if (candidates.length !== 1) return null;
  const face = candidates[0];
  const loop = brep.loops.find(loop => loop.id === face.loops[0]);
  if (face.loops.length !== 1 || loop?.kind !== 'outer' || loop.coedges.length !== 4) return null;
  const corners = loop.coedges.map(id => {
    const use = brep.coedges.find(use => use.id === id);
    if (!use) return undefined;
    const edge = brep.edges.find(edge => edge.id === use.edge);
    if (!edge || edge.curve.degree !== 1) return undefined;
    return brep.vertices.find(vertex => vertex.id === edge.vertices[use.sense === 'forward' ? 0 : 1])?.point;
  });
  const points = corners.filter(point => point !== undefined);
  if (points.length !== 4 || !points.every(point => near(point[2], points[0][2], R04_POSITION_TOL_MM))) return null;
  return { name: face.name ?? face.id, points, z: points.reduce((sum, point) => sum + point[2], 0) / 4 };
}
function r04Rectangle(face: ReturnType<typeof r04MountFace>, x: number, y: number, w: number, d: number): boolean {
  return !!face && [x, x + w].every(cx => [y, y + d].every(cy => face.points.some(point =>
    near(point[0], cx, R04_POSITION_TOL_MM) && near(point[1], cy, R04_POSITION_TOL_MM),
  )));
}

const R04: BenchmarkScenario = {
  id: 'R04',
  alignedWith: 'Robotics-04',
  category: 'robotics',
  title: 'Parallel gripper finger pair with clearance check',
  summary: 'Parallel gripper assembly (palm + left/right fingers mated symmetrically with 30 mm jaw opening) verified interference-free with exact finger separation.',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Assemble a parallel gripper: grounded Palm 80 × 30 × 12 mm at origin, LeftFinger 10 × 20 × 50 mm mated flush on the Palm top at x=15, y=5, and RightFinger 10 × 20 × 50 mm mated flush on the Palm top at x=55, y=5 (leaving a 30 mm jaw gap). Run a clearance check.',
      steps: [
        { tool: 'assembly', args: { action: 'add_part', name: 'Palm', grounded: true } },
        partCmd('p1', 'box', { w: 80, d: 30, h: 12, x: 0, y: 0, z: 0 }),
        { tool: 'assembly', args: { action: 'add_part', name: 'LeftFinger' } },
        partCmd('p2', 'box', { w: 10, d: 20, h: 50, x: 0, y: 0, z: 0 }),
        addMate('coincident', ['p1', 'n1.top'], ['p2', 'n1.bottom']),
        addMate('distance', ['p1', 'origin:yz'], ['p2', 'origin:yz'], { distance: 15 }),
        addMate('distance', ['p1', 'origin:xz'], ['p2', 'origin:xz'], { distance: 5 }),
        { tool: 'assembly', args: { action: 'add_part', name: 'RightFinger', copy_of: 'p2' } },
        addMate('coincident', ['p1', 'n1.top'], ['p3', 'n1.bottom']),
        addMate('distance', ['p1', 'origin:yz'], ['p3', 'origin:yz'], { distance: 55 }),
        addMate('distance', ['p1', 'origin:xz'], ['p3', 'origin:xz'], { distance: 5 }),
        { tool: 'query', args: { action: 'clearance' } },
      ],
    },
  ],
  async verify({ doc, evaluate }) {
    const placed = await assemblyBodies(doc, evaluate);
    const gate = await checkAssembly(doc, evaluate);
    const left = placed.get('p2') ?? [];
    const right = placed.get('p3') ?? [];
    const bL = left.length ? boundsOf(left) : null;
    const bR = right.length ? boundsOf(right) : null;
    const jawGap = bL && bR ? bR.min[0] - bL.max[0] : -1;
    const native = brepsFor(doc);
    const occurrence = (id: string) => {
      if ('error' in native) return undefined;
      const breps = native.breps.filter((_, i) => native.prefixes[i] === id + '/');
      return breps.length === 1 ? breps[0] : undefined;
    };
    const palm = r04MountFace(occurrence('p1'), 1);
    const mountChecks = (side: 'left' | 'right', id: string, x: number) => {
      const brep = occurrence(id);
      const finger = r04MountFace(brep, -1);
      const top = r04MountFace(brep, 1);
      const gaps = palm && finger ? finger.points.map(point => point[2] - palm.z) : [];
      const heightMm = top && finger ? top.z - finger.z : NaN;
      const refIs = (ref: { part: string; face: string }, part: string, face: string) =>
        ref.part === part && ref.face === face;
      const mate = palm && finger && doc.mates?.find(({ kind, a, b }) => kind === 'coincident'
        && ((refIs(a, 'p1', palm.name) && refIs(b, id, finger.name))
          || (refIs(b, 'p1', palm.name) && refIs(a, id, finger.name))));
      return [
        check(side + '-seat', gaps.length === 4 && gaps.every(gap => near(gap, 0, R04_POSITION_TOL_MM)),
          gaps.length ? `signed gap ${Math.min(...gaps).toFixed(4)}…${Math.max(...gaps).toFixed(4)} mm` : 'native mount face unavailable'),
        check(side + '-footprint', r04Rectangle(finger, x, 5, 10, 20), `expected 10 × 20 mm sole at (${x}, 5)`),
        check(side + '-height', Number.isFinite(heightMm) && near(heightMm, 50, R04_POSITION_TOL_MM),
          Number.isFinite(heightMm) ? `sole Z=${finger!.z.toFixed(2)}, top Z=${top!.z.toFixed(2)}, height=${heightMm.toFixed(2)} mm` : 'native top/sole face unavailable'),
        check(side + '-mate', !!mate, mate ? `coincident mate ${mate.id}` : 'missing coincident mate between the native mount faces'),
      ];
    };
    const grounded = doc.instances?.some(inst => inst.id === 'p1' && inst.grounded) ?? false;
    const checks: CheckOutcome[] = [
      check('three-parts', (doc.instances?.length ?? 0) === 3, `instances=${doc.instances?.length ?? 0}`),
      check('palm-datum', grounded && !!palm && near(palm.z, 12, R04_POSITION_TOL_MM) && r04Rectangle(palm, 0, 0, 80, 30),
        'expected grounded Palm top at Z12 with an 80 × 30 mm footprint at the origin'),
      ...mountChecks('left', 'p2', 15),
      ...mountChecks('right', 'p3', 55),
      check('jaw-gap-30mm', near(jawGap, 30, 0.1), `jawGap=${jawGap.toFixed(2)} mm`),
      check('no-interference', gate.verdict === 'pass', `verdict=${gate.verdict}`),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

const R05: BenchmarkScenario = {
  id: 'R05',
  alignedWith: 'Robotics-05',
  category: 'robotics',
  title: 'Actuator housing with counterbored mounting holes & wall check',
  summary: 'Machined aluminum actuator housing (70 × 70 × 30 mm) with Ø36 mm actuator bore, 4× M4 counterbored mounting holes, and minimum wall thickness verification (>= 3.0 mm).',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Design an aluminum 6061 actuator housing 70 × 70 × 30 mm with a central Ø36 mm through bore at (35, 35) and four counterbored mounting holes (through Ø4.5 mm, counterbore Ø8 mm × 4 mm deep) at corners (10, 10), (60, 10), (60, 60), (10, 60). Verify minimum wall thickness is at least 3.0 mm.',
      steps: [
        {
          tool: 'requirements',
          args: {
            action: 'set',
            requirements: [
              { id: 'housing-wall', source: 'minimum wall thickness is at least 3.0 mm', hard: true, check: { op: '>=', query: { fn: 'min_wall' }, value: 3.0, unit: 'mm' } },
            ],
          },
        },
        featCmd('box', { w: 70, d: 70, h: 30, x: 0, y: 0, z: 0 }),
        featCmd('hole', { type: 'through', d: 36, x: 35, y: 35 }, { faces: ['n1.top'] }),
        featCmd('hole', { type: 'counterbore', d: 4.5, cd: 8, ch: 4, x: 10, y: 10 }, { faces: ['n1.top'] }),
        featCmd('hole', { type: 'counterbore', d: 4.5, cd: 8, ch: 4, x: 60, y: 10 }, { faces: ['n1.top'] }),
        featCmd('hole', { type: 'counterbore', d: 4.5, cd: 8, ch: 4, x: 60, y: 60 }, { faces: ['n1.top'] }),
        featCmd('hole', { type: 'counterbore', d: 4.5, cd: 8, ch: 4, x: 10, y: 60 }, { faces: ['n1.top'] }),
        { tool: 'features', args: { action: 'material', material: 'al6061' } },
        { tool: 'query', args: { action: 'wall', below: 3.0 } },
        { tool: 'requirements', args: { action: 'check' } },
      ],
    },
  ],
  async verify({ doc, bodies, evaluate }) {
    const cyls = distinctCylinders(cylindersOf(bodies)).filter(c => parallel(c.a, [0, 0, 1]));
    const mainBore = cyls.find(c => near(c.r, 18, 0.05));
    const throughBores = cyls.filter(c => near(c.r, 2.25, 0.05));
    const cboreBores = cyls.filter(c => near(c.r, 4.0, 0.05));
    const spec = doc.requirements?.length ? await checkSpec(doc, bodies, evaluate) : null;
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('main-bore-36mm', !!mainBore, mainBore ? `Ø${(mainBore.r * 2).toFixed(1)}` : 'missing Ø36 bore'),
      check('four-counterbores', throughBores.length === 4 && cboreBores.length === 4, `through=${throughBores.length}, cbore=${cboreBores.length}`),
      check('wall-spec-pass', !!spec && spec.summary.hard_failing === 0 && spec.summary.pass >= 1, spec ? `pass=${spec.summary.pass}, hard_failing=${spec.summary.hard_failing}` : 'no requirements'),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

const R06: BenchmarkScenario = {
  id: 'R06',
  alignedWith: 'Robotics-06',
  category: 'robotics',
  title: 'LiDAR/camera turret mount with URDF export validation',
  summary: 'Pan turret assembly with revolute joint, sensor frame `lidar_frame`, joint limits/ratings, and validated URDF XML + mesh export.',
  expectedArtifacts: ['urdf'],
  turns: [
    {
      prompt: 'Build a pan turret assembly for a LiDAR sensor: Base 80 × 80 × 12 mm centered at origin with Ø12 mm bore; Turret (p1) 60 × 60 × 25 mm centered at origin with Ø12 mm bore, mated concentrically on top of the base to rotate about Z. Configure base~p1 revolute limits ±180°, attach a sensor frame named lidar_frame on p1 at [0, 0, 25], and export URDF.',
      steps: [
        featCmd('box', { w: 80, d: 80, h: 12, x: -40, y: -40, z: 0 }),
        featCmd('hole', { type: 'through', d: 12, x: 0, y: 0 }, { faces: ['n1.top'] }),
        { tool: 'features', args: { action: 'material', material: 'al6061' } },
        { tool: 'assembly', args: { action: 'add_part', name: 'Turret' } },
        partCmd('p1', 'box', { w: 60, d: 60, h: 25, x: -30, y: -30, z: 0 }),
        partCmd('p1', 'hole', { type: 'through', d: 12, x: 0, y: 0 }, { faces: ['n1.top'] }),
        { tool: 'features', args: { action: 'material', part: 'p1', material: 'al6061' } },
        addMate('concentric', ['base', 'n2.side0'], ['p1', 'n2.side0']),
        addMate('coincident', ['base', 'n1.top'], ['p1', 'n1.bottom']),
        {
          tool: 'assembly',
          args: {
            action: 'set_joints',
            joints: {
              'base~p1': jointSettingsOut('revolute', { lower: -Math.PI, upper: Math.PI, effort: 12, velocity: 6 }),
            },
          },
        },
        {
          tool: 'assembly',
          args: {
            action: 'frames',
            frames: { lidar_frame: { link: 'p1', position: [0, 0, 25], kind: 'sensor' } },
          },
        },
        { tool: 'assembly', args: { action: 'urdf', name: 'lidar_turret' } },
      ],
    },
  ],
  async verify({ doc, bodies, evaluate }) {
    const urdfArtifact = await validateUrdfExport(doc, bodies, evaluate, 'lidar_turret', {
      expectedFrame: 'lidar_frame',
      minLinks: 3, // base + p1 + lidar_frame fixed sensor link
      minJoints: 2,
    });
    const checks: CheckOutcome[] = [
      check('urdf-export', urdfArtifact.valid, urdfArtifact.detail),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [urdfArtifact] };
  },
};

const R07: BenchmarkScenario = {
  id: 'R07',
  alignedWith: 'Robotics-07',
  category: 'robotics',
  title: '3D-printable servo horn with FDM printability check & orientation',
  summary: 'PLA FDM-printable servo horn (Ø14 mm hub + 28 mm arm, Ø5 mm spline bore, 2× Ø2.5 mm linkage holes) passing printability rules and optimal build orientation.',
  expectedArtifacts: [],
  turns: [
    {
      prompt: 'Design an FDM 3D-printable PLA servo horn: central hub Ø14 mm × 6 mm tall at origin, united with an arm 28 × 9 × 4 mm extending along +X (x=0..28, y=-4.5..4.5, z=0..4), with a Ø5 mm through spline bore at (0,0) and two Ø2.5 mm linkage holes at (16, 0) and (23, 0). Set the brief for FDM PLA, run printability check, and apply optimal print orientation.',
      steps: [
        {
          tool: 'requirements',
          args: {
            action: 'brief',
            fields: {
              purpose: { value: 'servo horn', basis: 'stated', source: 'servo horn' },
              process: { value: 'fdm', basis: 'stated', source: 'FDM' },
              material: { value: 'pla', basis: 'stated', source: 'PLA' },
            },
          },
        },
        featCmd('cylinder', { r: 7, h: 6, x: 0, y: 0, z: 0 }),
        featCmd('box', { w: 28, d: 9, h: 4, x: 0, y: -4.5, z: 0 }),
        featCmd('union', {}, { bodies: ['b1', 'b3'] }),
        featCmd('hole', { type: 'through', d: 5, x: 0, y: 0 }, { faces: [{ normal: [0, 0, 1], pick: 'max' }] }),
        featCmd('hole', { type: 'through', d: 2.5, x: 16, y: 0 }, { faces: [{ normal: [0, 0, -1], pick: 'max' }] }),
        featCmd('hole', { type: 'through', d: 2.5, x: 23, y: 0 }, { faces: [{ normal: [0, 0, -1], pick: 'max' }] }),
        { tool: 'print', args: { action: 'check' } },
        { tool: 'print', args: { action: 'orient', apply: true } },
      ],
    },
  ],
  async verify({ doc, bodies, evaluate }) {
    const report = await printability(doc, bodies, evaluate, {});
    const failedRules = report.rules.filter(r => r.status === 'fail');
    const oriented = Array.isArray(doc.print?.direction) && doc.print.direction.length === 3;
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('fdm-brief', doc.process === 'fdm' || doc.brief?.process?.value === 'fdm', `process=${doc.process ?? doc.brief?.process?.value}`),
      check('printability-no-fail', failedRules.length === 0, `rules=${report.rules.length}, fails=${failedRules.map(r => r.id).join(',') || 'none'}`),
      check('orientation-applied', oriented, `direction=${JSON.stringify(doc.print?.direction ?? null)}`),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

const R08: BenchmarkScenario = {
  id: 'R08',
  alignedWith: 'Robotics-08',
  category: 'robotics',
  title: 'Cable-guide clamp with Hard Spec regression gate (proposal workflow)',
  summary: 'PETG cable-guide clamp protected by Hard Spec requirements under L2 autonomy: a regressing width-shrink proposal is flagged by the regression gate, while a compliant mounting-hole proposal passes and is accepted.',
  expectedArtifacts: [],
  useAutonomyGate: true,
  acceptCompliantProposalInLive: true,
  turns: [
    {
      prompt: 'Build a PETG cable-guide clamp 50 mm wide, 24 mm deep, 16 mm tall with a Ø10 mm cable bore centered at (25, 8) along Y. Set hard requirements that overall width is at least 50 mm and minimum wall thickness is at least 2.0 mm, and run check_spec.',
      steps: [
        {
          tool: 'requirements',
          args: {
            action: 'set',
            requirements: [
              { id: 'clamp-width', source: 'overall width is at least 50 mm', hard: true, check: { op: '>=', query: { fn: 'bbox', axis: 'x' }, value: 50, unit: 'mm' } },
              { id: 'clamp-wall', source: 'minimum wall thickness is at least 2.0 mm', hard: true, check: { op: '>=', query: { fn: 'min_wall' }, value: 2.0, unit: 'mm' } },
            ],
          },
        },
        featCmd('box', { w: 50, d: 24, h: 16, x: 0, y: 0, z: 0 }),
        featCmd('hole', { type: 'through', d: 10, x: 25, y: 8 }, { faces: [{ normal: [0, -1, 0], pick: 'max' }] }),
        { tool: 'features', args: { action: 'material', material: 'petg' } },
        { tool: 'requirements', args: { action: 'check' } },
      ],
    },
    {
      prompt: 'First propose shrinking the clamp width to 36 mm to test the Hard Spec regression gate (it should flag clamp-width as newly failing without changing the part). Then propose a compliant edit adding two Ø4.5 mm mounting holes at (8, 12) and (42, 12) on top.',
      steps: [
        {
          tool: 'proposals',
          args: {
            action: 'propose',
            title: 'Test shrink clamp width to 36 mm',
            plan: 'Verify Hard Spec regression gate flags width < 50 mm.',
            ops: [{ tool: 'edit_feature', args: { index: 1, values: { w: 36 } } }],
          },
          note: 'regression probe proposal should flag newly_failing',
        },
        {
          tool: 'proposals',
          args: {
            action: 'propose',
            title: 'Add two M4 mounting holes',
            plan: 'Add Ø4.5 mm mounting holes on both flanges while preserving 50 mm width and wall thickness.',
            requirements: ['clamp-width', 'clamp-wall'],
            ops: [
              { tool: 'run_command', args: { command: 'hole', values: { type: 'through', d: 4.5, x: 8, y: 12 }, faces: ['n1.top'] } },
              { tool: 'run_command', args: { command: 'hole', values: { type: 'through', d: 4.5, x: 42, y: 12 }, faces: ['n1.top'] } },
            ],
          },
          userAcceptLatestProposal: true,
          note: 'compliant proposal passes gate and is accepted by user',
        },
        { tool: 'requirements', args: { action: 'check' } },
      ],
    },
  ],
  async verify({ doc, bodies, evaluate, toolTrace }) {
    const dims = bboxDims(bodies);
    const spec = doc.requirements?.length ? await checkSpec(doc, bodies, evaluate) : null;
    const proposeCalls = toolTrace.filter(t => t.tool === 'proposals' && t.action === 'propose' && !t.isError);
    let regressionFlagged = false;
    for (const c of proposeCalls) {
      const parsed = JSON.parse(c.content) as { checks?: { newly_failing?: string[] } };
      if (parsed.checks?.newly_failing?.includes('clamp-width')) regressionFlagged = true;
    }
    const zBores = distinctCylinders(cylindersOf(bodies)).filter(c => near(c.r, 2.25, 0.05) && parallel(c.a, [0, 0, 1]));
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('width-preserved', !!dims && dims[0] >= 49.9, `width=${dims?.[0].toFixed(2)} mm`),
      check('regression-gate-caught', regressionFlagged, `regressionFlagged=${regressionFlagged}`),
      check('compliant-holes-accepted', zBores.length === 2, `M4 holes=${zBores.length}`),
      check('hard-spec-pass', !!spec && spec.summary.hard_failing === 0 && spec.summary.pass >= 2, spec ? `pass=${spec.summary.pass}, hard_failing=${spec.summary.hard_failing}` : 'no requirements'),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [] };
  },
};

/**
 * Order-independent 1-to-1 bolt-hole center-set comparison (#792):
 * passes symmetric whole-pitch relabels while rejecting phase rotations by exact displacement.
 */
export function compareBoltCenterSet(
  actual: readonly (readonly [number, number])[],
  expected: readonly (readonly [number, number])[],
  tolMm = 0.05,
): { readonly pass: boolean; readonly maxNearestDisplacementMm: number } {
  if (actual.length !== expected.length || actual.length === 0) {
    return { pass: false, maxNearestDisplacementMm: Infinity };
  }
  const used = new Set<number>();
  let maxDisp = 0;
  for (const exp of expected) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 0; i < actual.length; i++) {
      if (used.has(i)) continue;
      const d = Math.hypot(actual[i][0] - exp[0], actual[i][1] - exp[1]);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx < 0) return { pass: false, maxNearestDisplacementMm: Infinity };
    used.add(bestIdx);
    if (bestDist > maxDisp) maxDisp = bestDist;
  }
  return { pass: maxDisp <= tolMm, maxNearestDisplacementMm: maxDisp };
}

const R09_EXPECTED_BOLT_CENTERS: readonly (readonly [number, number])[] = [45, 135, 225, 315].map(deg => {
  const rad = (deg * Math.PI) / 180;
  return [45 + 30 * Math.cos(rad), 45 + 30 * Math.sin(rad)] as const;
});

const R09: BenchmarkScenario = {
  id: 'R09',
  alignedWith: 'Robotics-09',
  category: 'robotics',
  title: 'Gearbox end-plate with 2D drawing SVG & dimension verification',
  summary: 'Machined 90 × 90 × 10 mm gearbox end-plate with Ø32 mm bearing bore and 4× Ø6.5 mm bolt-circle holes exported to a dimensioned 2D SVG drawing.',
  expectedArtifacts: ['svg'],
  turns: [
    {
      prompt: 'Model an aluminum 6061 gearbox end-plate 90 × 90 × 10 mm with a centered Ø32 mm bearing bore and four Ø6.5 mm through mounting holes on a 60 mm diameter bolt circle (at 45°, 135°, 225°, 315°). Generate an A4 2D drawing with auto-dimension and inspect dimensions with diameters and SVG.',
      steps: [
        featCmd('box', { w: 90, d: 90, h: 10, x: 0, y: 0, z: 0 }),
        featCmd('hole', { type: 'through', d: 32, x: 45, y: 45 }, { faces: ['n1.top'] }),
        featCmd('hole', { type: 'through', d: 6.5, pat: 'circle', pn: 4, qa: 45, qb: 45, x: 66.2132, y: 66.2132 }, { faces: ['n1.top'] }),
        { tool: 'features', args: { action: 'material', material: 'al6061' } },
        { tool: 'drawing', args: { action: 'set', sheet: 'A4', projection: 'third', views: ['front', 'top', 'right'], title: 'R09 Gearbox End-Plate' } },
        { tool: 'drawing', args: { action: 'auto' } },
        { tool: 'drawing', args: { action: 'dimensions', include_diameters: true, include_svg: true } },
      ],
    },
  ],
  async verify({ doc, bodies, toolTrace }) {
    const cyls = distinctCylinders(cylindersOf(bodies)).filter(c => parallel(c.a, [0, 0, 1]));
    const bearingBore = cyls.find(c => near(c.r, 16, 0.05));
    const boltHoles = cyls.filter(c => near(c.r, 3.25, 0.05));
    const boltCenters = boltHoles.map(c => [c.c[0], c.c[1]] as const);
    const centerCheck = compareBoltCenterSet(boltCenters, R09_EXPECTED_BOLT_CENTERS, 0.05);
    const svgArtifact = validateSvgDrawingExport(doc, 'R09 Gearbox End-Plate', { minDimensions: 3 });
    const dimCall = [...toolTrace].reverse().find(t => t.tool === 'drawing' && t.action === 'dimensions' && !t.isError);
    let hasBearingDim = false;
    if (dimCall) {
      const parsed = JSON.parse(dimCall.content) as { dimensions?: { kind?: string; value?: number }[] };
      hasBearingDim = !!parsed.dimensions?.some(d => d.kind === 'diameter' && typeof d.value === 'number' && near(d.value, 32, 0.2));
    }
    const checks: CheckOutcome[] = [
      check('single-solid', bodies.length === 1, `bodies=${bodies.length}`),
      check('bearing-bore-32mm', !!bearingBore, bearingBore ? `Ø${(bearingBore.r * 2).toFixed(1)}` : 'missing Ø32 bore'),
      check('bolt-circle-4x', boltHoles.length === 4, `boltHoles=${boltHoles.length}`),
      check(
        'bolt-circle-centers',
        centerCheck.pass,
        Number.isFinite(centerCheck.maxNearestDisplacementMm)
          ? `maxCenterDisp=${centerCheck.maxNearestDisplacementMm.toFixed(4)} mm`
          : `boltCenters=${boltCenters.length}`,
      ),
      check('svg-export', svgArtifact.valid, svgArtifact.detail),
      check('diameter-verified', hasBearingDim, `hasØ32Dimension=${hasBearingDim}`),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [svgArtifact] };
  },
};

const R10: BenchmarkScenario = {
  id: 'R10',
  alignedWith: 'Robotics-10',
  category: 'robotics',
  title: 'Multi-part rover chassis with mass properties & stability check',
  summary: '3-part rover chassis assembly (aluminum deck + steel-mass battery pack + sensor mast) verified for mass properties and tipping stability margin (>= 40 mm) via @barocss/physics/engineering.',
  expectedArtifacts: ['stability'],
  turns: [
    {
      prompt: 'Assemble a rover chassis: grounded aluminum 6061 Deck (p1) 240 × 160 × 8 mm at origin; steel BatteryPack (p2) 100 × 70 × 35 mm mated on top of the deck at x=70, y=45; aluminum 6061 SensorMast (p3) 30 × 30 × 80 mm mated on top of the deck at x=180, y=65 (leaving a 10 mm clearance gap from the battery pack). Verify mass properties and zero interference for 4-wheel stability across support points (20,20), (220,20), (220,140), (20,140).',
      steps: [
        { tool: 'assembly', args: { action: 'add_part', name: 'Deck', grounded: true } },
        partCmd('p1', 'box', { w: 240, d: 160, h: 8, x: 0, y: 0, z: 0 }),
        { tool: 'features', args: { action: 'material', part: 'p1', material: 'al6061' } },
        { tool: 'assembly', args: { action: 'add_part', name: 'BatteryPack' } },
        partCmd('p2', 'box', { w: 100, d: 70, h: 35, x: 0, y: 0, z: 0 }),
        { tool: 'features', args: { action: 'material', part: 'p2', material: 'steel' } },
        addMate('coincident', ['p1', 'n1.top'], ['p2', 'n1.bottom']),
        addMate('distance', ['p1', 'origin:yz'], ['p2', 'origin:yz'], { distance: 70 }),
        addMate('distance', ['p1', 'origin:xz'], ['p2', 'origin:xz'], { distance: 45 }),
        { tool: 'assembly', args: { action: 'add_part', name: 'SensorMast' } },
        partCmd('p3', 'box', { w: 30, d: 30, h: 80, x: 0, y: 0, z: 0 }),
        { tool: 'features', args: { action: 'material', part: 'p3', material: 'al6061' } },
        addMate('coincident', ['p1', 'n1.top'], ['p3', 'n1.bottom']),
        addMate('distance', ['p1', 'origin:yz'], ['p3', 'origin:yz'], { distance: 180 }),
        addMate('distance', ['p1', 'origin:xz'], ['p3', 'origin:xz'], { distance: 65 }),
        { tool: 'query', args: { action: 'clearance' } },
      ],
    },
  ],
  async verify({ doc, evaluate }) {
    const placed = await assemblyBodies(doc, evaluate);
    const gate = await checkAssembly(doc, evaluate);
    const batBodies = placed.get('p2') ?? [];
    const mastBodies = placed.get('p3') ?? [];
    const bBat = batBodies.length ? boundsOf(batBodies) : null;
    const bMast = mastBodies.length ? boundsOf(mastBodies) : null;
    const batPlaced = !!bBat && near(bBat.min[0], 70, 0.1) && near(bBat.max[0], 170, 0.1)
      && near(bBat.min[1], 45, 0.1) && near(bBat.max[1], 115, 0.1) && near(bBat.min[2], 8, 0.1);
    const mastPlaced = !!bMast && near(bMast.min[0], 180, 0.1) && near(bMast.max[0], 210, 0.1)
      && near(bMast.min[1], 65, 0.1) && near(bMast.max[1], 95, 0.1) && near(bMast.min[2], 8, 0.1);
    const batMastGapMm = bBat && bMast ? bMast.min[0] - bBat.max[0] : -Infinity;
    const supportPoints: readonly (readonly [number, number, number])[] = [
      [20, 20, 0],
      [220, 20, 0],
      [220, 140, 0],
      [20, 140, 0],
    ];
    const stab = await validateAssemblyStability(doc, evaluate, supportPoints, 40);
    const checks: CheckOutcome[] = [
      check('three-parts', (doc.instances?.length ?? 0) === 3, `instances=${doc.instances?.length ?? 0}`),
      check('battery-placement', batPlaced, bBat ? `X=[${bBat.min[0].toFixed(1)},${bBat.max[0].toFixed(1)}]` : 'missing p2'),
      check('mast-placement', mastPlaced, bMast ? `X=[${bMast.min[0].toFixed(1)},${bMast.max[0].toFixed(1)}]` : 'missing p3'),
      check('battery-mast-clearance', near(batMastGapMm, 10, 0.1), `gap=${batMastGapMm.toFixed(2)} mm`),
      check('no-interference', gate.verdict === 'pass', `verdict=${gate.verdict}`),
      check('physics-stability', stab.artifact.valid, stab.artifact.detail),
    ];
    return { specPass: checks.every(c => c.pass), checks, artifacts: [stab.artifact] };
  },
};

export const SCENARIOS: readonly BenchmarkScenario[] = [
  M01, M02, M03, M04, M05, M06, M07, M08, M09, M10,
  R01, R02, R03, R04, R05, R06, R07, R08, R09, R10,
];

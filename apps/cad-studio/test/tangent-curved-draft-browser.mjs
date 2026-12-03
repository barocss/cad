import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createFlow } from './flow-helper.mjs';

const pins = [
  'apps/cad-studio/test/tangent-curved-draft-browser.mjs',
  'apps/cad-studio/src/App.tsx',
  'apps/cad-studio/src/ui/NodeEditor.tsx',
  'packages/barocss-cad-model/src/app/commands.ts',
  'packages/barocss-cad-model/src/app/draftInputs.ts',
  'packages/barocss-cad-model/src/engine/errors.ts',
  'packages/barocss-cad/src/features/nurbs-draft.ts',
  'packages/barocss-cad/src/features/tangent-curved-draft.ts',
  'packages/barocss-cad/src/part/part-face-finish.ts',
];

const port = Number(process.env.CAD_STUDIO_PORT ?? 5304);

const f = await createFlow({
  name: 'tangent-curved-draft',
  output: process.argv[2],
  envFrozen: 'D803_SOURCE_FROZEN',
  port,
  chromeArgs: ['--use-angle=metal'],
  studioOriginOnly: true,
  initialFiles: pins,
  requiredFrozen: pins,
  qualification: 'Desktop Studio verification of extruded NURBS tangent-chain Draft and face-finish curved/tangent-chain Draft with native #19/#6 error bounds, refusals & recovery, and fresh Open under Metal WebGPU.',
  limits: [
    'Desktop 1440x1000 Studio with Metal WebGPU enabled (--enable-unsafe-webgpu --use-angle=metal) on Vite port 5304.',
    'Covers both accepted #803 families: (1) tilted mixed NURBS+arc+line drafted Extrude with hole; (2) closed obround tangent-chain Draft and open D-profile curved arch Draft.',
  ],
  snapshotExtra: () => ({
    renderer: document.querySelector('.viewport')?.getAttribute('data-renderer') ?? null,
    vitePort: Number(window.location.port || 0),
  }),
  oracleSource: String.raw`import json, math, sys

def deboor_homog_1d(deg, knots, poles4, u):
    n = len(poles4) - 1
    u0, u1 = knots[deg], knots[n + 1]
    t = min(max(u, u0), u1)
    span = deg
    if t >= u1:
        span = n
    else:
        while span < n and not (knots[span] <= t < knots[span + 1]):
            span += 1
    hx = [list(poles4[span - deg + j]) for j in range(deg + 1)]
    for r in range(1, deg + 1):
        for j in range(deg, r - 1, -1):
            i = span - deg + j
            den = knots[i + deg + 1 - r] - knots[i]
            a = (t - knots[i]) / den if den > 1e-15 else 0.0
            hx[j] = [(1.0 - a) * hx[j - 1][k] + a * hx[j][k] for k in range(4)]
    return hx[deg]

def eval_surf(s, u, v):
    u_hom = []
    for i, row in enumerate(s['controlPoints']):
        rw = s['weights'][i]
        p4 = [[p[0]*rw[j], p[1]*rw[j], p[2]*rw[j], rw[j]] for j, p in enumerate(row)]
        u_hom.append(deboor_homog_1d(s['degreeV'], s['knotsV'], p4, v))
    h = deboor_homog_1d(s['degreeU'], s['knotsU'], u_hom, u)
    return [h[0]/h[3], h[1]/h[3], h[2]/h[3]]

def norm(v):
    m = math.sqrt(sum(c*c for c in v))
    return [c / m for c in v] if m > 1e-15 else [0.0, 0.0, 0.0]

def cross(a, b):
    return [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]]

payload = json.loads(sys.stdin.read())
pull = norm(payload['pull'])
angle_deg = abs(payload['angleDeg'])
expected_sin = math.sin(math.radians(angle_deg))
max_err_deg = 0.0
max_poles_u = 0
max_poles_v = 0
max_deg = 0
checked_faces = 0

for face in payload['surfaces']:
    s = face['surface']
    pU = len(s['controlPoints'])
    pV = len(s['controlPoints'][0])
    max_poles_u = max(max_poles_u, pU)
    max_poles_v = max(max_poles_v, pV)
    max_deg = max(max_deg, s['degreeU'], s['degreeV'])
    assert pU <= 16 and pV <= 16 and pU * pV <= 256 and 1 <= s['degreeU'] <= 5 and 1 <= s['degreeV'] <= 5
    u0, u1 = s['knotsU'][s['degreeU']], s['knotsU'][pU]
    v0, v1 = s['knotsV'][s['degreeV']], s['knotsV'][pV]
    du = (u1 - u0) * 1e-5
    dv = (v1 - v0) * 1e-5
    sign = -1.0 if face['sense'] == 'reversed' else 1.0
    checked_faces += 1
    for uf in (0.13, 0.37, 0.63, 0.87):
        for vf in (0.2, 0.5, 0.8):
            u = min(max(u0 + uf * (u1 - u0), u0 + du), u1 - du)
            v = min(max(v0 + vf * (v1 - v0), v0 + dv), v1 - dv)
            pu_p, pu_m = eval_surf(s, u + du, v), eval_surf(s, u - du, v)
            pv_p, pv_m = eval_surf(s, u, v + dv), eval_surf(s, u, v - dv)
            su = [(pu_p[k] - pu_m[k]) / (2.0 * du) for k in range(3)]
            sv = [(pv_p[k] - pv_m[k]) / (2.0 * dv) for k in range(3)]
            n = [sign * c for c in norm(cross(su, sv))]
            s_meas = min(1.0, abs(sum(n[k] * pull[k] for k in range(3))))
            err_deg = abs(math.degrees(math.asin(s_meas)) - angle_deg)
            max_err_deg = max(max_err_deg, err_deg)

assert checked_faces > 0
assert max_err_deg <= 0.15, f"max_err_deg={max_err_deg}"
print(json.dumps({
    "status": "PASS",
    "checkedFaces": checked_faces,
    "maxAngleErrorDeg": max_err_deg,
    "maxPolesU": max_poles_u,
    "maxPolesV": max_poles_v,
    "maxDegree": max_deg,
}))
`,
  inspectorSource: `
import { readFileSync } from 'node:fs';
import { checkBrep, massPropertiesOf, measureDraftNativeErrorBounds } from '@barocss/cad';
import { emptyDoc, withNode } from '@barocss/cad-model/doc';
import { encodeStudioFile } from '@barocss/cad-model/engine/container';
import { partSnapshot } from '@barocss/cad-model/engine/part';

const arg = JSON.parse(readFileSync(process.argv[2], 'utf8'));
if (arg.encodeSeed) {
  let doc = emptyDoc();
  for (const n of arg.doc.nodes) doc = withNode(doc, n);
  const bytes = encodeStudioFile(doc);
  console.log(JSON.stringify({ base64: Buffer.from(bytes).toString('base64') }));
  process.exit(0);
}
const { outputs } = partSnapshot(arg);
const body = outputs[0], brep = body.brep;
const pull = JSON.parse(process.argv[3]);
const expectedAngle = JSON.parse(process.argv[4]);
const draftedPrefixes = JSON.parse(process.argv[5]);
const targetFaces = brep.faces.filter(f => draftedPrefixes.some(p => (f.name ?? '').startsWith(p)));
const metrics = measureDraftNativeErrorBounds(brep, pull, expectedAngle, targetFaces.map(f => f.name));
const check = checkBrep(brep, { strict: true, pcurveSamples: 7 });
console.log(JSON.stringify({
  volume: massPropertiesOf(body).volume,
  check,
  metrics,
  surfaces: targetFaces.map(f => ({ name: f.name, sense: f.sense, surface: f.surface })),
  allFaceNames: brep.faces.map(f => f.name),
}));
`,
});

const button = (name, scope = f.page) => scope.getByRole('button', { name, exact: true });
const hud = (name) => f.page.getByRole('dialog', { name, exact: true });
const status = (panel, state) => panel.locator('.status').filter({ hasText: new RegExp(`^${state}$`) }).waitFor();

const norm3 = (v) => {
  const m = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / m, v[1] / m, v[2] / m];
};

async function makeSeedFile(name, doc) {
  const res = await f.inspect(`seed-${name}`, { encodeSeed: true, doc });
  const filePath = join(f.output, `${name}.bcad`);
  await writeFile(filePath, Buffer.from(res.base64, 'base64'));
  return filePath;
}

async function pickFace(view, point, expectedCount) {
  if (view === 'Back' || view === 'Left') {
    await button('View cube directions').click();
    await f.page.getByRole('menuitem', { name: view, exact: true }).click();
    await f.page.locator('.vc-label').getByText(view.toUpperCase(), { exact: true }).waitFor();
  } else {
    await button(view, f.page.locator('.views')).click();
  }
  await f.page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const pixel = await f.page.evaluate((pt) => window.__studioScreenOf(pt), point);
  assert.ok(pixel && await f.page.evaluate((px) => document.elementFromPoint(...px)?.matches('canvas.vp-canvas'), pixel), `bad canvas hit for ${view} at ${point}`);
  if (expectedCount > 1) await f.page.keyboard.down('Shift');
  try { await f.page.mouse.click(...pixel); }
  finally { if (expectedCount > 1) await f.page.keyboard.up('Shift'); }
  await f.page.waitForFunction((n) => window.__studioSelection.selection.faces.length === n, expectedCount);
}

async function verifyNativeAndOracle(label, doc, pull, angleDeg, draftedPrefixes) {
  const read = await f.inspect(label, doc, pull, angleDeg, draftedPrefixes);
  assert.equal(read.check.valid, true, `${label} checkBrep: ${read.check.issues.join('\n')}`);
  assert.ok(read.metrics.maxEdgeSurfaceGapMM <= 5e-5, `${label} edge gap=${read.metrics.maxEdgeSurfaceGapMM}`);
  assert.ok(read.metrics.maxDraftAngleErrorDeg <= 0.15, `${label} angle err=${read.metrics.maxDraftAngleErrorDeg}`);
  assert.ok(read.metrics.maxPoleCountU <= 16 && read.metrics.maxPoleCountV <= 16, `${label} #19 pole limit exceeded`);
  const oracle = await f.runOracle({ pull, angleDeg, surfaces: read.surfaces }, `${label}-oracle`, { expectedStatus: 'PASS' });
  f.report.observations.push({ label, volume: read.volume, metrics: read.metrics, oracle, faceCount: read.allFaceNames.length });
  return read;
}

await f.run(async () => {
  await f.newPage();

  // Verify real Chrome Metal WebGPU adapter!
  const gpuInfo = await f.page.evaluate(async () => {
    const renderer = document.querySelector('.viewport')?.getAttribute('data-renderer');
    const adapter = await navigator.gpu?.requestAdapter();
    const info = adapter?.info ? {
      vendor: adapter.info.vendor,
      architecture: adapter.info.architecture,
      device: adapter.info.device,
      description: adapter.info.description,
    } : null;
    return { renderer, hasGpu: Boolean(adapter), info, port: Number(window.location.port) };
  });
  assert.equal(gpuInfo.renderer, 'webgpu', 'Viewport must run WebGPU');
  assert.equal(gpuInfo.hasGpu, true, 'WebGPU GPUAdapter must be active');
  assert.equal(gpuInfo.port, port, `Vite must serve on dedicated port ${port}`);
  f.report.observations.push({ label: 'metal-webgpu-adapter', gpuInfo });

  // =========================================================================
  // FAMILY 1: Extruded tilted mixed NURBS + arc + line tangent chain with hole
  // =========================================================================
  f.phase = 'Family 1: Extruded NURBS + tangent chain Draft in desktop Studio';
  const tiltN = norm3([0.2, -0.35, 1]);
  const tiltX = norm3([1, 0, -0.2]);
  const g1TopNurbs = {
    kind: 'nurbs',
    start: [10, 8],
    degree: 3,
    knots: [0, 0, 0, 0, 0.5, 1, 1, 1, 1],
    controlPoints: [[10, 8], [4, 8], [0, 13], [-4, 8], [-10, 8]],
    weights: [1, 1.2, 0.9, 1.2, 1],
  };
  const extrudedSeed = {
    format: 'barocss-cad-model',
    schema: 4,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'sketch',
        profile: 'loop',
        plane: { origin: [4, -2, 3], normal: tiltN, xAxis: tiltX },
        segments: [
          { kind: 'line', start: [-10, -8] },
          { kind: 'arc', start: [10, -8], center: [10, 0], direction: 'ccw' },
          g1TopNurbs,
          { kind: 'arc', start: [-10, 8], center: [-10, 0], direction: 'ccw' },
        ],
        holes: [[
          { kind: 'arc', start: [-3, 0], center: [0, 0], direction: 'ccw' },
          { kind: 'arc', start: [3, 0], center: [0, 0], direction: 'ccw' },
        ]],
        sideTags: { outer: ['bot', 'rArc', 'topSpline', 'lArc'], holes: [['bore1', 'bore2']] },
      },
      { kind: 'extrude', sketch: 0, height: 12, draft: 6 },
    ],
  };

  const extFile = await makeSeedFile('extruded-nurbs-tangent', extrudedSeed);
  await f.openFile(extFile, 2);
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  await f.snapshot('01-extruded-nurbs-desktop');
  const readExtIn = await verifyNativeAndOracle('extruded-inward-6', await f.doc(), tiltN, 6, ['n1.side[topSpline]']);

  // Edit Extrude Draft in History (+6° -> -6°), test invalid 89° refusal first
  const docIn = await f.doc();
  await f.openFeatureEditor(1, 'Extrude Draft angle');
  const draftInput = f.editor().getByLabel('Draft', { exact: true });
  await draftInput.fill('89');
  await button('Apply', f.editor()).click();
  await f.editor().locator('.hud-error').first().waitFor();
  await f.same(docIn);
  await draftInput.fill('-6');
  const editedSnap = await f.applyEditor(docIn, '02-extruded-nurbs-outward-edited');
  const readExtOut = await verifyNativeAndOracle('extruded-outward-6', editedSnap.doc, tiltN, -6, ['n1.side[topSpline]']);
  assert.ok(readExtOut.volume > readExtIn.volume);

  await f.undo();
  await f.same(docIn);
  await f.redo();
  await f.same(editedSnap.doc);

  const savedExt = await f.save('extruded-nurbs-draft');
  await f.freshOpen(savedExt.file, editedSnap.doc, '03-extruded-nurbs-fresh-open');
  await verifyNativeAndOracle('extruded-fresh-open', await f.doc(), tiltN, -6, ['n1.side[topSpline]']);

  // =========================================================================
  // FAMILY 2A: Closed Obround Tangent Chain Draft (partial refusal + recovery)
  // =========================================================================
  f.phase = 'Family 2A: Obround tangent-chain Draft with partial-chain refusal and recovery';
  const obroundSeed = {
    format: 'barocss-cad-model',
    schema: 4,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [-12, -8] },
          { kind: 'arc', start: [12, -8], center: [12, 0], direction: 'ccw' },
          { kind: 'line', start: [12, 8] },
          { kind: 'arc', start: [-12, 8], center: [-12, 0], direction: 'ccw' },
        ],
        sideTags: { outer: ['front', 'rightArc', 'back', 'leftArc'] },
      },
      { kind: 'extrude', sketch: 0, height: 14 },
    ],
  };
  const obFile = await makeSeedFile('obround-stock', obroundSeed);
  await f.openFile(obFile, 2);
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  if (await button('Ortho').getAttribute('aria-pressed') !== 'true') await button('Ortho').click();
  const filter = button('Selection filter');
  for (let i = 0; i < 5 && !(await filter.innerText()).includes('Faces'); i++) await filter.click();
  assert.match(await filter.innerText(), /Faces/);

  const obSource = await f.doc();

  // Select ONLY one curved end (rightArc) -> triggers DRAFT_INVALID_CHAIN_TRANSITION
  await pickFace('Right', [20, 0, 7], 1);
  await f.page.evaluate(() => document.activeElement?.blur());
  await f.command('Draft');
  const partialHud = hud('Draft');
  await partialHud.getByLabel('Angle', { exact: true }).fill('8');
  await status(partialHud, 'refused');
  assert.match(await partialHud.innerText(), /tangent chain is incomplete/i);
  assert.equal(await button('Apply', partialHud).isEnabled(), false);
  await f.same(obSource);
  await f.snapshot('04-obround-partial-chain-refusal');
  await button('Cancel', partialHud).click();
  await partialHud.waitFor({ state: 'hidden' });

  // Clear selection (Escape), then select all 4 tangent-chain walls on the canvas
  await f.page.keyboard.press('Escape');
  await f.page.waitForFunction(() => window.__studioSelection.selection.faces.length === 0);
  await pickFace('Front', [0, -8, 7], 1);
  await pickFace('Right', [20, 0, 7], 2);
  await pickFace('Back', [0, 8, 7], 3);
  await pickFace('Left', [-20, 0, 7], 4);
  await f.page.evaluate(() => document.activeElement?.blur());
  await f.command('Draft');
  const obHud = hud('Draft');
  await obHud.getByLabel('Angle', { exact: true }).fill('8');
  await status(obHud, 'preview');
  await button('Apply', obHud).click();
  await f.changed(obSource);
  await button('Iso', f.page.locator('.views')).click();
  const obIn = (await f.snapshot('05-obround-tangent-chain-applied')).doc;
  await verifyNativeAndOracle('obround-inward-8', obIn, [0, 0, 1], 8, ['n1.side[rightArc]', 'n1.side[leftArc]']);

  // =========================================================================
  // FAMILY 2B: Open Curved Wall ONLY (D-profile arch) + Vertex-Conflict Recovery + Fresh Open
  // =========================================================================
  f.phase = 'Family 2B: Open curved arch Draft, steep vertex-conflict refusal, retry recovery, Save & fresh Open';
  const dProfileSeed = {
    format: 'barocss-cad-model',
    schema: 4,
    units: 'mm',
    parameters: {},
    nodes: [
      {
        kind: 'sketch',
        profile: 'loop',
        segments: [
          { kind: 'line', start: [0, 8] },
          { kind: 'arc', start: [0, -8], center: [0, 0], direction: 'ccw' },
        ],
        sideTags: { outer: ['chord', 'arch'] },
      },
      { kind: 'extrude', sketch: 0, height: 16 },
    ],
  };
  const dFile = await makeSeedFile('d-profile-stock', dProfileSeed);
  await f.openFile(dFile, 2);
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  if (await button('Ortho').getAttribute('aria-pressed') !== 'true') await button('Ortho').click();
  const filter2 = button('Selection filter');
  for (let i = 0; i < 5 && !(await filter2.innerText()).includes('Faces'); i++) await filter2.click();

  const dSource = await f.doc();
  // Pick ONLY curved arch wall on canvas (+x face at [8, 0, 8]), leaving chord at x=0 unselected
  await pickFace('Right', [8, 0, 8], 1);
  await f.page.evaluate(() => document.activeElement?.blur());
  await f.command('Draft');
  const dHud = hud('Draft');
  const dAngle = dHud.getByLabel('Angle', { exact: true });

  // Vertex conflict / curvature collapse at steep 35°
  await dAngle.fill('35');
  await status(dHud, 'refused');
  assert.equal(await button('Apply', dHud).isEnabled(), false);
  await f.same(dSource);
  await f.snapshot('06-curved-arch-vertex-conflict-refusal');

  // Recover directly inside HUD with supported 6°
  await dAngle.fill('6');
  await status(dHud, 'preview');
  await button('Apply', dHud).click();
  await f.changed(dSource);
  await button('Iso', f.page.locator('.views')).click();
  const dDrafted = (await f.snapshot('07-curved-arch-draft-applied')).doc;
  const readArchIn = await verifyNativeAndOracle('arch-only-inward-6', dDrafted, [0, 0, 1], 6, ['n1.side[arch]']);

  // Edit in History (+6° -> -6°), Undo/Redo, Save, Fresh Open
  const draftIdx = dDrafted.nodes.length - 1;
  await f.openFeatureEditor(draftIdx, 'Curved Arch Draft');
  await button('Edit draft', f.editor()).click();
  const editHud = hud('Edit Draft');
  await status(editHud, 'preview');
  await editHud.getByLabel('Angle', { exact: true }).fill('-6');
  await status(editHud, 'preview');
  await button('Apply', editHud).click();
  await f.changed(dDrafted);
  await button('Iso', f.page.locator('.views')).click();
  const dOut = (await f.snapshot('08-curved-arch-draft-outward')).doc;
  const readArchOut = await verifyNativeAndOracle('arch-only-outward-6', dOut, [0, 0, 1], -6, ['n1.side[arch]']);
  assert.ok(readArchOut.volume > readArchIn.volume);

  await f.undo();
  await f.same(dDrafted);
  await f.redo();
  await f.same(dOut);

  const savedD = await f.save('curved-arch-draft');
  await f.freshOpen(savedD.file, dOut, '09-curved-arch-fresh-open');
  await verifyNativeAndOracle('arch-fresh-open', await f.doc(), [0, 0, 1], -6, ['n1.side[arch]']);
});

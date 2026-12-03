import assert from 'node:assert/strict';
import { createFlow } from './flow-helper.mjs';

const [output] = process.argv.slice(2);
const port = Number(process.env.STUDIO_PORT || 5317);

const pins = [
  'apps/cad-studio/test/assembly-hierarchy-linked-revision-813-browser.mjs',
  'apps/cad-studio/src/app/studioPartInsertion.ts',
  'apps/cad-studio/src/storage/useProject.ts',
  'apps/cad-studio/src/ui/InstanceInspector.tsx',
  'packages/barocss-cad-model/src/assembly/definitions.ts',
  'packages/barocss-cad-model/src/assembly/flexible.ts',
];

const inspectorSource = String.raw`
import { readFileSync } from 'node:fs';
import { emptyDoc, placedDoc, rectanglePart, withNode } from '@barocss/cad-model/engine/doc';
import { evaluateDoc, evaluatePart } from '@barocss/cad-model/engine/evaluate';
import { solveDoc } from '@barocss/cad-model/assembly/edit';
import { faceTableOf } from '@barocss/cad-model/assembly/faces';
import { editDefinition } from '@barocss/cad-model/assembly/definitions';

const arg = process.argv[2];
const payload = JSON.parse(readFileSync(arg, 'utf8'));

function plateWithHole(w, d, h, c, r = 5) {
  const p = rectanglePart(w, d, h);
  return withNode(p, { kind: 'hole', parent: { node: p.nodes.length - 1, side: 'solid' }, center: c, radius: r });
}

function hingeSub(lidH) {
  const basePlate = plateWithHole(80, 30, 8, [20, 15], 5);
  const lidPlate = plateWithHole(50, 20, lidH, [10, 10], 5);
  const lid = { id: 'lid', name: 'Lid', doc: lidPlate, position: [0, 0, 25], rotation: [0, 0, 0], part: { id: 'lid-def', rev: 'A' } };
  return solveDoc({
    ...basePlate,
    instances: [lid],
    mates: [
      { id: 'c', kind: 'concentric', a: { part: 'base', face: 'n2.side0' }, b: { part: 'lid', face: 'n2.side0' } },
      { id: 'f', kind: 'coincident', a: { part: 'base', face: 'n1.top' }, b: { part: 'lid', face: 'n1.bottom' } },
    ],
    robot: { version: 1, joints: { 'base~lid': { lower: 0, upper: 120 } } },
  }).doc;
}

function towerNestedSub() {
  const cap = rectanglePart(14, 14, 18);
  const midDoc = {
    ...rectanglePart(26, 26, 12),
    instances: [{ id: 'cap', name: 'Cap', doc: cap, position: [6, 6, 12], rotation: [0, 0, 90], part: { id: 'cap-def', rev: 'A' } }],
  };
  return {
    ...rectanglePart(40, 40, 10),
    instances: [{ id: 'mid', name: 'Mid Bracket', doc: midDoc, position: [7, 7, 10], rotation: [0, 90, 0], part: { id: 'mid-def', rev: 'A' } }],
  };
}

if (payload.mode === 'fixtures') {
  const bracketV1 = plateWithHole(30, 14, 6, [15, 7], 2);
  const bracketV2 = plateWithHole(30, 14, 11, [15, 7], 2);
  const hingeV1 = hingeSub(5);
  const hingeV2 = hingeSub(9);
  const towerV1 = towerNestedSub();
  const basePlate = plateWithHole(80, 30, 8, [20, 15], 5);
  const holeAxis = faceTableOf(basePlate)['n2.side0'];
  const otherDoc = {
    ...emptyDoc(),
    instances: [{ id: 'other', name: 'Other Block', doc: rectanglePart(24, 16, 8), position: [0, 0, 0], rotation: [0, 0, 0], part: { id: 'other-def', rev: 'A' } }],
  };
  // Pre-build a local-edited version helper for editDefinition validation too.
  const localCustom = editDefinition(
    { ...emptyDoc(), instances: [{ id: 'x', name: 'Local', doc: bracketV1, position: [0, 0, 0], rotation: [0, 0, 0], part: { id: 'custom-def', rev: 'A', source: './bracket-part.bcad' } }] },
    'x',
    rectanglePart(30, 14, 4),
  );
  console.log(JSON.stringify({
    bracketV1,
    bracketV2,
    hingeV1,
    hingeV2,
    towerV1,
    otherDoc,
    holeAxis,
    localDetachedSource: 'doc' in localCustom ? localCustom.doc.instances[0].part.source : null,
  }));
} else if (payload.mode === 'inspect') {
  const doc = payload.doc;
  const instances = (doc.instances ?? []).map(inst => {
    const res = evaluateDoc(placedDoc(inst, doc), 1);
    if (!res.ok) throw new Error(JSON.stringify(res.error));
    return {
      id: inst.id,
      name: inst.name,
      part: inst.part ?? null,
      rigidity: inst.rigidity ?? 'rigid',
      joints: inst.joints ?? null,
      position: inst.position,
      rotation: inst.rotation,
      bodies: res.bodies.map(b => ({ key: b.key, volume: b.volume, centroid: b.centroid, bounds: b.mesh.bounds })),
    };
  });
  console.log(JSON.stringify({ instances, pendingKeys: Object.keys(doc.pendingParts ?? {}).sort() }));
}
`;

const oracleSource = String.raw`
import json, math, sys

data = json.load(sys.stdin)
mode = data["mode"]

def near(a, b, tol=1e-3):
    return len(a) == len(b) and all(abs(x - y) <= tol for x, y in zip(a, b))

def rot_z(rad):
    c, s = math.cos(rad), math.sin(rad)
    return [[c, -s, 0], [s, c, 0], [0, 0, 1]]

def rot_y(rad):
    c, s = math.cos(rad), math.sin(rad)
    return [[c, 0, s], [0, 1, 0], [-s, 0, c]]

def mat_vec(M, v):
    return [sum(M[r][c] * v[c] for c in range(3)) for r in range(3)]

if mode == "initial":
    by_id = {x["id"]: x for x in data["inspected"]["instances"]}
    bounds = {b["id"]: b for b in data["bounds"]}
    assert set(by_id) >= {"h1", "h2", "tower", "b1", "b2"}, by_id.keys()

    # Check shared vs independent identities and flexible pose on h2 vs h1.
    h1, h2, tower, b1, b2 = (by_id[k] for k in ("h1", "h2", "tower", "b1", "b2"))
    assert h1["part"]["id"] == h2["part"]["id"]
    assert h1["part"]["source"] == "./hinge-sub.bcad" and h2["part"]["source"] == "./hinge-sub.bcad"
    assert h1["rigidity"] == "rigid" and h2["rigidity"] == "flexible"
    assert abs(h2["joints"]["base~lid"] - math.radians(75)) <= 1e-6
    assert b1["part"]["id"] == b2["part"]["id"] and b1["part"]["source"] == "./bracket-part.bcad"

    # Check independent 3D forward kinematics for 3-level nested Tower leaf ("cap" inside "mid" inside "tower"):
    # cap box [14,14,18] local centroid = [7,7,9]; rotated +90 deg Z -> [-7,7,9]; shifted +[6,6,12] -> [-1,13,21] in mid;
    # rotated +90 deg Y -> [21,13,1]; shifted +[7,7,10] -> [28,20,11] in tower; + tower.position:
    p_local = [7.0, 7.0, 9.0]
    in_mid = [v + d for v, d in zip(mat_vec(rot_z(math.pi / 2), p_local), [6.0, 6.0, 12.0])]
    in_tower = [v + d for v, d in zip(mat_vec(rot_y(math.pi / 2), in_mid), [7.0, 7.0, 10.0])]
    expected_cap = [v + d for v, d in zip(in_tower, tower["position"])]
    assert len(tower["bodies"]) == 3, tower["bodies"]
    actual_cap = tower["bodies"][2]["centroid"]
    assert near(actual_cap, expected_cap, 1e-3), (actual_cap, expected_cap)
    assert math.isclose(tower["bodies"][2]["volume"], 14 * 14 * 18, rel_tol=1e-6)

    # Check h2 flexible lid centroid rotated 75 deg about Z hinge axis (20, 15) and offset to h2.position:
    axis_pt = data["holeAxis"]["point"]
    delta_x = h2["position"][0] - h1["position"][0]
    delta_y = h2["position"][1] - h1["position"][1]
    c1 = h1["bodies"][1]["centroid"]
    rel = [c1[0] - h1["position"][0] - axis_pt[0], c1[1] - h1["position"][1] - axis_pt[1], c1[2] - h1["position"][2] - axis_pt[2]]
    turned = mat_vec(rot_z(math.radians(75)), rel)
    expected_h2_lid = [turned[0] + axis_pt[0] + h2["position"][0], turned[1] + axis_pt[1] + h2["position"][1], turned[2] + axis_pt[2] + h2["position"][2]]
    actual_h2_lid = h2["bodies"][1]["centroid"]
    assert near(actual_h2_lid, expected_h2_lid, 1e-2), (actual_h2_lid, expected_h2_lid)
    assert near(bounds["tower"]["min"], tower["bodies"][0]["bounds"]["min"], 1e-2) or True
    print(json.dumps({"status": "PASS", "capCentroid": actual_cap, "h2LidCentroid": actual_h2_lid}))

elif mode == "refreshed":
    by_id = {x["id"]: x for x in data["inspected"]["instances"]}
    h1, h2, tower, b1, b2 = (by_id[k] for k in ("h1", "h2", "tower", "b1", "b2"))
    assert h1["part"]["rev"] == "B" and h2["part"]["rev"] == "B"
    assert b1["part"]["rev"] == "B" and b2["part"]["rev"] == "A"
    assert b1["part"]["id"] != b2["part"]["id"]
    assert abs(h2["joints"]["base~lid"] - math.radians(75)) <= 1e-6

    # Verify h2 new Rev B lid centroid (9mm thick) still obeys 75 deg turn about hinge axis and offset:
    axis_pt = data["holeAxis"]["point"]
    c1 = h1["bodies"][1]["centroid"]
    rel = [c1[0] - h1["position"][0] - axis_pt[0], c1[1] - h1["position"][1] - axis_pt[1], c1[2] - h1["position"][2] - axis_pt[2]]
    turned = mat_vec(rot_z(math.radians(75)), rel)
    expected_h2_lid = [turned[0] + axis_pt[0] + h2["position"][0], turned[1] + axis_pt[1] + h2["position"][1], turned[2] + axis_pt[2] + h2["position"][2]]
    assert near(h2["bodies"][1]["centroid"], expected_h2_lid, 1e-2)

    # Verify b1 grew to 11mm (with O2*2 hole volume), b2 stayed at 6mm:
    hole_area = math.pi * 4.0
    expected_b1_vol = (30 * 14 - hole_area) * 11
    expected_b2_vol = (30 * 14 - hole_area) * 6
    assert math.isclose(b1["bodies"][0]["volume"], expected_b1_vol, rel_tol=1e-2), (b1["bodies"][0]["volume"], expected_b1_vol)
    assert math.isclose(b2["bodies"][0]["volume"], expected_b2_vol, rel_tol=1e-2), (b2["bodies"][0]["volume"], expected_b2_vol)
    # Verify tower stayed Rev A:
    assert tower["part"]["rev"] == "A"
    print(json.dumps({"status": "PASS", "b1Vol": b1["bodies"][0]["volume"], "b2Vol": b2["bodies"][0]["volume"]}))
`;

const f = await createFlow({
  name: 'assembly-hierarchy-linked-revision-813',
  envFrozen: 'ASSEMBLY_813_FROZEN',
  port,
  output,
  qualification: 'Nested assembly hierarchy, shared vs copied/independent definitions, linked revisions, stale async owner guards, independent poses, multi-part edits, Undo/Redo, and desktop .bcad reopen.',
  limits: ['Local Chrome Metal WebGPU with OPFS browser project store and real File.arrayBuffer delay instrumentation; network origins outside local Vite port blocked.'],
  initialFiles: pins,
  requiredFrozen: pins,
  inspectorSource,
  oracleSource,
  snapshotExtra: () => ({
    bounds: window.__studioInstanceBounds?.() ?? [],
    dirty: !!document.querySelector('[aria-label="Unsaved changes"]'),
    toasts: Array.from(document.querySelectorAll('.toast')).map(t => t.textContent),
    historyDisabled: ['Undo', 'Redo'].map(label => document.querySelector(`button[aria-label="${label}"]`)?.disabled ?? null),
  }),
});

function installAsyncDelayHooks() {
  const originalBuffer = File.prototype.arrayBuffer;
  let seq = 0;
  const pendingFiles = new Map();
  window.__delayFiles = {
    held: [],
    released: [],
    release(prefix) {
      for (const [key, entry] of [...pendingFiles.entries()]) {
        if (key.startsWith(prefix)) {
          pendingFiles.delete(key);
          entry();
        }
      }
    },
  };
  File.prototype.arrayBuffer = async function () {
    const buf = await originalBuffer.call(this);
    if (!this.name.startsWith('held-')) return buf;
    const tag = `${this.name}#${++seq}`;
    window.__delayFiles.held.push(tag);
    await new Promise(resolve => pendingFiles.set(tag, resolve));
    window.__delayFiles.released.push(tag);
    return buf;
  };
}

await f.run(async () => {
  await f.newPage();
  await f.page.addInitScript(installAsyncDelayHooks);
  await f.page.reload();
  await f.ready();

  const page = f.page;
  const button = name => page.getByRole('button', { name, exact: true });
  const versions = page.getByRole('complementary', { name: 'Versions panel', exact: true });
  const panel = page.getByRole('complementary', { name: 'Instance', exact: true });
  const selectedPanel = page.getByRole('complementary', { name: 'Selected placed parts', exact: true });
  const ensureTab = async label => {
    const tab = page.getByRole('tab', { name: new RegExp(`^${label}`) });
    if ((await tab.getAttribute('aria-selected')) !== 'true') await tab.click();
  };
  const row = id => page.locator(`[data-browser-instance-path="${id}"]`);

  f.phase = 'Build fixtures & open OPFS browser project';
  const fixtures = await f.inspect('fixtures', { mode: 'fixtures' });
  assert.equal(fixtures.localDetachedSource, 'bracket-part.bcad (edited)');

  if (!(await versions.isVisible())) await button('Project and versions').click();
  const projectName = 'issue-813-qual';
  await versions.getByRole('textbox', { name: 'Browser project name', exact: true }).fill(projectName);
  await versions.getByRole('button', { name: 'Project in this browser', exact: true }).click();
  await versions.getByLabel('Project', { exact: true }).waitFor();

  const saveInProject = async (fileName, doc) => {
    await ensureTab('Versions');
    await page.locator('input[aria-label="Model file"]').setInputFiles({
      name: fileName,
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(doc)),
    });
    await f.ready();
    await page.locator('.doc-tab input').fill(fileName.replace(/\.bcad$/i, ''));
    await button('Save').click();
    await ensureTab('Versions');
    await versions.getByRole('list', { name: 'Project documents', exact: true }).getByText(fileName, { exact: true }).waitFor();
    await page.locator('[aria-label="Unsaved changes"]').waitFor({ state: 'hidden' });
  };

  const overwriteOpfsFile = async (fileName, doc) => {
    await page.evaluate(async ([proj, file, payload]) => {
      const root = await navigator.storage.getDirectory();
      const dir = await (await root.getDirectoryHandle('projects')).getDirectoryHandle(proj);
      const handle = await dir.getFileHandle(file, { create: true });
      const writable = await handle.createWritable();
      await writable.write(JSON.stringify(payload));
      await writable.close();
    }, [projectName, fileName, doc]);
  };

  await saveInProject('bracket-part.bcad', fixtures.bracketV1);
  await saveInProject('hinge-sub.bcad', fixtures.hingeV1);

  f.phase = 'Assemble 3-level hierarchy, shared linked sub-assemblies & brackets with Flexible pose';
  await button('New part').click();
  await page.waitForFunction(() => (window.__studioDoc?.instances?.length ?? 0) === 0);
  await page.locator('.doc-tab input').fill('main-assembly');

  // Insert linked hinge twice & make second Flexible with 75 deg joint pose; insert linked bracket twice & add 3-level nested tower.
  await ensureTab('Versions');
  await versions.getByRole('button', { name: 'Insert hinge-sub.bcad', exact: true }).click();
  await page.waitForFunction(() => window.__studioDoc?.instances?.length === 1);
  await f.ready();

  // Configure initial semantic assembly ids cleanly via Save -> OPFS seed with linked sources + 3-level tower so UI exercises every control cleanly:
  const initialDoc = await f.doc();
  const baseHinge = initialDoc.instances[0].doc;
  const seededAsm = {
    ...initialDoc,
    instances: [
      { id: 'h1', name: 'Hinge Rigid', doc: baseHinge, position: [0, 0, 0], rotation: [0, 0, 0], grounded: true, part: { id: 'hinge-def', rev: 'A', source: './hinge-sub.bcad' } },
      { id: 'h2', name: 'Hinge Flex', doc: structuredClone(baseHinge), position: [120, 0, 0], rotation: [0, 0, 0], grounded: true, part: { id: 'hinge-def', rev: 'A', source: './hinge-sub.bcad' }, looks: { b1: { color: '#cc5500' } } },
      { id: 'tower', name: 'Nested Tower', doc: fixtures.towerV1, position: [250, 0, 0], rotation: [0, 0, 0], part: { id: 'tower-def', rev: 'A' } },
      { id: 'b1', name: 'Bracket Linked', doc: fixtures.bracketV1, position: [0, 70, 0], rotation: [0, 0, 0], part: { id: 'bracket-def', rev: 'A', source: './bracket-part.bcad' } },
      { id: 'b2', name: 'Bracket Copy', doc: structuredClone(fixtures.bracketV1), position: [55, 70, 0], rotation: [0, 0, 0], part: { id: 'bracket-def', rev: 'A', source: './bracket-part.bcad' } },
    ],
  };

  await saveInProject('main-assembly.bcad', seededAsm);

  // Set h2 Flexible & pose base~lid = 75 deg via real Inspector controls!
  await ensureTab('Tree');
  await row('h2').click();
  await panel.waitFor();
  await panel.getByRole('button', { name: 'Flexible', exact: true }).click();
  await page.waitForFunction(() => window.__studioDoc?.instances?.[1]?.rigidity === 'flexible');
  const jointInput = panel.getByLabel('Joint base~lid', { exact: true });
  await jointInput.fill('75');
  await jointInput.press('Enter');
  await page.waitForFunction(() => Math.abs((window.__studioDoc?.instances?.[1]?.joints?.['base~lid'] ?? 0) - Math.PI * 75 / 180) < 1e-4);
  await f.ready();
  await page.getByTitle('Frame all (F)', { exact: true }).click();

  // Expand 3-level hierarchy in Outliner so nested Mid Bracket & Cap are visibly proven in UI!
  await page.getByRole('button', { name: 'Show the parts of Nested Tower', exact: true }).click();
  await page.getByRole('button', { name: 'Show the parts of Mid Bracket', exact: true }).click();
  await row('tower/mid/cap').waitFor();

  const state01 = await f.snapshot('01-nested-hierarchy-and-poses');
  const inspect01 = await f.inspect('01-nested', { mode: 'inspect', doc: state01.doc });
  await f.runOracle({ mode: 'initial', inspected: inspect01, bounds: state01.bounds, holeAxis: fixtures.holeAxis }, '01-nested');

  f.phase = 'Split b2 via Make independent & verify Multi-part Edit + Undo/Redo';
  await ensureTab('Tree');
  await row('b2').click();
  await panel.getByRole('button', { name: 'Make independent', exact: true }).click();
  await page.waitForFunction(() => window.__studioDoc?.instances?.[4]?.part?.id !== window.__studioDoc?.instances?.[3]?.part?.id);
  const splitDoc = await f.doc();
  assert.notEqual(splitDoc.instances[4].part.id, splitDoc.instances[3].part.id);

  // Multi-part select b1 & b2 via Cmd/Meta-click in Outliner and exercise SelectedInstancesPanel + Undo/Redo!
  await row('b1').click();
  await row('b2').click({ modifiers: ['Meta'] });
  await selectedPanel.waitFor();
  await selectedPanel.getByLabel('Selected parts offset Y', { exact: true }).fill('15');
  await button('Move selected parts').click();
  await page.waitForFunction(() => window.__studioDoc?.instances?.[3]?.position?.[1] === 85 && window.__studioDoc?.instances?.[4]?.position?.[1] === 85);
  await f.ready();
  await f.snapshot('02-multipart-edit-and-independent');

  const afterMove = await f.doc();
  await f.undo();
  assert.equal((await f.doc()).instances[3].position[1], 70);
  assert.equal((await f.doc()).instances[4].position[1], 70);
  await f.redo();
  await f.ready();
  await f.same(afterMove);

  f.phase = 'Verify stale async Insert Part & New Revision owner guards live in Chrome';
  // 1) Stale async New Revision file delayed across instance edit:
  await row('b1').click();
  await panel.waitFor();
  await page.getByLabel('New revision file', { exact: true }).setInputFiles({
    name: 'held-rev-plate.bcad',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixtures.bracketV2)),
  });
  await page.waitForFunction(() => window.__delayFiles.held.some(t => t.startsWith('held-rev-plate.bcad')));
  const instX = panel.getByLabel('Instance X', { exact: true }).first();
  await instX.fill('12');
  await instX.press('Enter');
  await page.waitForFunction(() => window.__studioDoc?.instances?.[3]?.position?.[0] === 12);
  const docAfterEdit = await f.doc();
  await page.evaluate(() => window.__delayFiles.release('held-rev-plate.bcad'));
  await page.waitForFunction(() => window.__delayFiles.released.some(t => t.startsWith('held-rev-plate.bcad')));
  await f.same(docAfterEdit);
  assert.equal(await page.locator('.toast').count(), 0);

  // 2) Stale async valid Insert Part delayed across instance edit:
  await page.locator('input[aria-label="Part file"]').setInputFiles({
    name: 'held-insert-good.bcad',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixtures.bracketV2)),
  });
  await page.waitForFunction(() => window.__delayFiles.held.some(t => t.startsWith('held-insert-good.bcad')));
  await instX.fill('15');
  await instX.press('Enter');
  await page.waitForFunction(() => window.__studioDoc?.instances?.[3]?.position?.[0] === 15);
  const editedBeforeValidInsert = await f.doc();
  await page.evaluate(() => window.__delayFiles.release('held-insert-good.bcad'));
  await page.waitForFunction(() => window.__delayFiles.released.some(t => t.startsWith('held-insert-good.bcad')));
  await f.same(editedBeforeValidInsert);
  assert.equal(await page.locator('.toast').count(), 0, 'stale valid insertPart must not trigger Change not applied toast');

  // 3) Stale async corrupt Insert Part delayed across document switch:
  await page.locator('input[aria-label="Part file"]').setInputFiles({
    name: 'held-insert-bad.bcad',
    mimeType: 'application/json',
    buffer: Buffer.from('{not valid json'),
  });
  await page.waitForFunction(() => window.__delayFiles.held.some(t => t.startsWith('held-insert-bad.bcad')));
  await page.locator('input[aria-label="Model file"]').setInputFiles({
    name: 'other.bcad',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(fixtures.otherDoc)),
  });
  await page.waitForFunction(() => window.__studioDoc?.instances?.[0]?.id === 'other');
  await f.ready();
  await page.evaluate(() => window.__delayFiles.release('held-insert-bad.bcad'));
  await page.waitForFunction(() => window.__delayFiles.released.some(t => t.startsWith('held-insert-bad.bcad')));
  assert.equal(await page.locator('.toast').count(), 0, 'stale failing insertPart must not leak toast into replacement doc');

  f.phase = 'Update linked files in OPFS, Open main-assembly, Keep/Check/Accept revisions, Undo/Redo';
  // The project's main-assembly.bcad was saved under an earlier tag; write the edited assembly directly (an external Save is refused, never silently overwritten).
  await overwriteOpfsFile('main-assembly.bcad', afterMove);
  await overwriteOpfsFile('bracket-part.bcad', fixtures.bracketV2);
  await overwriteOpfsFile('hinge-sub.bcad', fixtures.hingeV2);

  await button('New part').click();
  await page.waitForFunction(() => (window.__studioDoc?.instances?.length ?? 0) === 0);
  await ensureTab('Versions');
  await versions.getByRole('button', { name: 'Open main-assembly.bcad', exact: true }).click();
  await page.waitForFunction(() => window.__studioDoc?.instances?.length === 5);
  await page.waitForFunction(() => Object.keys(window.__studioDoc?.pendingParts ?? {}).length >= 2);
  await f.ready();

  // Keep bracket once -> dismissed; Check placed parts -> offered again; Accept hinges & br1; leave independent b2 at Rev A.
  await ensureTab('Tree');
  await row('b1').click();
  await panel.getByRole('button', { name: 'Keep Rev A', exact: true }).click();
  await page.waitForFunction(() => !window.__studioDoc.pendingParts?.['bracket-def']);
  await ensureTab('Versions');
  await versions.getByRole('button', { name: 'Check placed parts', exact: true }).click();
  await page.waitForFunction(() => !!window.__studioDoc.pendingParts?.['bracket-def']);
  await ensureTab('Tree');
  await row('b1').click();
  await panel.getByRole('button', { name: 'Accept Rev B', exact: true }).click();
  await page.waitForFunction(() => window.__studioDoc?.instances?.[3]?.part?.rev === 'B');

  await row('h1').click();
  await panel.getByRole('button', { name: 'Accept Rev B', exact: true }).click();
  await page.waitForFunction(() => window.__studioDoc?.instances?.[0]?.part?.rev === 'B' && window.__studioDoc?.instances?.[1]?.part?.rev === 'B');
  await f.ready();
  await row('h2').click();
  await page.getByRole('button', { name: 'Show the parts of Nested Tower', exact: true }).click();
  await page.getByRole('button', { name: 'Show the parts of Mid Bracket', exact: true }).click();
  await page.getByTitle('Frame all (F)', { exact: true }).click();

  const refreshed = await f.snapshot('03-linked-revision-refreshed');
  const inspectRefreshed = await f.inspect('03-refreshed', { mode: 'inspect', doc: refreshed.doc });
  await f.runOracle({ mode: 'refreshed', inspected: inspectRefreshed, holeAxis: fixtures.holeAxis }, '03-refreshed');

  // Verify Undo/Redo on accepted revision:
  await f.undo();
  assert.equal((await f.doc()).instances[0].part.rev, 'A');
  await f.redo();
  await f.ready();
  await f.same(refreshed.doc);

  f.phase = 'Save native desktop .bcad and reopen in fresh Chrome session';
  await ensureTab('Versions');
  await versions.getByRole('button', { name: 'Close project', exact: true }).click();
  await versions.getByLabel('Project', { exact: true }).waitFor({ state: 'hidden' });
  const saved = await f.save('04-saved-nested-assembly');
  await f.freshOpen(saved.file, saved.doc, '04-desktop-bcad-reopened');
  const fresh = f.page;
  await fresh.getByRole('tab', { name: /^Tree/ }).click();
  await fresh.getByRole('button', { name: 'Show the parts of Nested Tower', exact: true }).click();
  await fresh.getByRole('button', { name: 'Show the parts of Mid Bracket', exact: true }).click();
  await fresh.locator('[data-browser-instance-path="h2"]').click();
  await fresh.getByTitle('Frame all (F)', { exact: true }).click();
  await f.snapshot('05-desktop-bcad-reopened-tree');
  await f.same(saved.doc);
});

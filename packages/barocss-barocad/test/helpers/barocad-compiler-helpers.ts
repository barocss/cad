import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { evaluateDoc } from '@barocss/cad-model/engine';
import { bodyKey, emptyDoc, prefixDoc, type ModelNode, type StudioDoc, type SweepCurvePath } from '@barocss/cad-model/doc';
import {
  BAROCAD_CORE_PROMPT,
  BAROCAD_DOMAIN_PACKS,
  analyzeBarocadAssemblyClearance,
  compileBarocad,
  decompileStudioDocToBarocad,
  verifyBarocadScript,
} from '../../src/index.ts';

export const BUGATTI_MULTI_PART = `
param len = 180 [120..260]
param width = 84 [60..120]
param wheelbase = 104 [80..150]
param wheel_r = 16 [10..24]
param wheel_w = 12 [8..18]

material paint base="#0b3d91" metalness=0.82 roughness=0.22
material rubber base="#1f2937" metalness=0.05 roughness=0.78
material alloy base="#d1d5db" metalness=0.92 roughness=0.20

render:
  look dark-rim
  exposure 1.12
  rim 0.85
  roughness 0.25
  camera iso

part chassis material=paint:
  sketch side on xz:
    polygon [[-90,10], [-82,28], [-30,34], [15,48], [62,36], [90,18], [90,10]]
  extrude hull from side depth=width symmetric=true
  box rear_wing size=[14, width*0.92, 4] at=[-78, 0, 44] material=rubber

part wheel:
  cylinder tire r=wheel_r h=wheel_w axis=y material=rubber
  cylinder rim r=wheel_r*0.62 h=wheel_w+1 axis=y material=alloy

place wheel as wheel_fl at=[wheelbase/2, width/2-4, wheel_r]
place wheel as wheel_fr at=[wheelbase/2, -width/2+4, wheel_r]
place wheel as wheel_rl at=[-wheelbase/2, width/2-4, wheel_r]
place wheel as wheel_rr at=[-wheelbase/2, -width/2+4, wheel_r]
check wheel_r * 2 < len * 0.4
`;

/** Independent Cox-de Boor rational NURBS evaluator for quantitative curve & C1 velocity assertions. */
export function evalRationalNurbs3D(path: SweepCurvePath, uRaw: number): [number, number, number] {
  const p = path.degree;
  const U = path.knots;
  const P = path.controlPoints;
  const W = path.weights;
  const n = P.length - 1;
  const u = Math.max(U[0], Math.min(U[U.length - 1], uRaw));
  if (u <= U[p]) return [P[0][0], P[0][1], P[0][2]];
  if (u >= U[n + 1]) return [P[n][0], P[n][1], P[n][2]];

  let span = p;
  for (let i = p; i <= n; i++) {
    if (u >= U[i] && u < U[i + 1]) {
      span = i;
      break;
    }
  }
  // De Boor in 4D homogeneous space [w*x, w*y, w*z, w]
  const d: [number, number, number, number][] = [];
  for (let j = 0; j <= p; j++) {
    const idx = span - p + j;
    const w = W[idx];
    d.push([w * P[idx][0], w * P[idx][1], w * P[idx][2], w]);
  }
  for (let r = 1; r <= p; r++) {
    for (let j = p; j >= r; j--) {
      const i = span - p + j;
      const denom = U[i + p - r + 1] - U[i];
      const alpha = denom > 0 ? (u - U[i]) / denom : 0;
      d[j] = [
        (1 - alpha) * d[j - 1][0] + alpha * d[j][0],
        (1 - alpha) * d[j - 1][1] + alpha * d[j][1],
        (1 - alpha) * d[j - 1][2] + alpha * d[j][2],
        (1 - alpha) * d[j - 1][3] + alpha * d[j][3],
      ];
    }
  }
  const hw = d[p][3];
  return [d[p][0] / hw, d[p][1] / hw, d[p][2] / hw];
}

export function countNonManifoldMeshEdges(indices: Uint32Array, positions: Float32Array | Float64Array): {
  boundaryEdges: number;
  nonManifoldEdges: number;
} {
  // Weld vertices within 1e-5 mm using 27-neighbor buckets so straddling coordinates never split.
  const tol = 1e-5;
  const tol2 = tol * tol;
  const buckets = new Map<string, number[]>();
  const canonPts: [number, number, number][] = [];
  const vertToCanon = new Int32Array(positions.length / 3);
  for (let v = 0; v < vertToCanon.length; v++) {
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    const bx = Math.floor(x / tol);
    const by = Math.floor(y / tol);
    const bz = Math.floor(z / tol);
    let found = -1;
    for (let dx = -1; dx <= 1 && found < 0; dx++) {
      for (let dy = -1; dy <= 1 && found < 0; dy++) {
        for (let dz = -1; dz <= 1 && found < 0; dz++) {
          const list = buckets.get(`${bx + dx},${by + dy},${bz + dz}`);
          if (!list) continue;
          for (const cid of list) {
            const cp = canonPts[cid];
            const d2 = (cp[0] - x) ** 2 + (cp[1] - y) ** 2 + (cp[2] - z) ** 2;
            if (d2 <= tol2) {
              found = cid;
              break;
            }
          }
        }
      }
    }
    if (found < 0) {
      found = canonPts.length;
      canonPts.push([x, y, z]);
      const key = `${bx},${by},${bz}`;
      const list = buckets.get(key);
      if (list) list.push(found);
      else buckets.set(key, [found]);
    }
    vertToCanon[v] = found;
  }

  const edgeIncidence = new Map<string, number>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const a = vertToCanon[indices[t]];
    const b = vertToCanon[indices[t + 1]];
    const c = vertToCanon[indices[t + 2]];
    if (a === b || b === c || c === a) continue;
    for (const [u, v] of [[a, b], [b, c], [c, a]] as const) {
      const k = u < v ? `${u}:${v}` : `${v}:${u}`;
      edgeIncidence.set(k, (edgeIncidence.get(k) ?? 0) + 1);
    }
  }
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  for (const count of edgeIncidence.values()) {
    if (count < 2) boundaryEdges++;
    else if (count > 2) nonManifoldEdges++;
  }
  return { boundaryEdges, nonManifoldEdges };
}

/**
 * Evaluates the exact 3D B-Rep Boolean intersection volume between two bodies in a `StudioDoc`
 * by appending an isolated `{ kind: 'intersect' }` node and evaluating the resulting B-Rep solid.
 * Disjoint 3D solids return `0` volume.
 */
export function computePairBrepIntersectionVolume(doc: StudioDoc, bodyKeyA: string, bodyKeyB: string): number {
  const findNodeIdxForKey = (targetKey: string): number => {
    for (let i = 0; i < doc.nodes.length; i++) {
      if (bodyKey({ node: i, side: 'solid' }, doc.nodes) === targetKey) return i;
    }
    throw new Error(`Could not locate node index for bodyKey "${targetKey}"`);
  };
  const idxA = findNodeIdxForKey(bodyKeyA);
  const idxB = findNodeIdxForKey(bodyKeyB);
  const intersectNode: ModelNode = {
    id: `n${doc.nodes.length}`,
    kind: 'intersect',
    left: { node: idxA, side: 'solid' },
    right: { node: idxB, side: 'solid' },
  };
  const nextNodes = [...doc.nodes, intersectNode];
  const probeDoc = prefixDoc({ ...emptyDoc(), parameters: doc.parameters, nodes: nextNodes }, nextNodes.length);
  const probeKey = bodyKey({ node: nextNodes.length - 1, side: 'solid' }, probeDoc.nodes);
  const ev = evaluateDoc(probeDoc, 1);
  assert.equal(ev.ok, true, `B-Rep intersect evaluation failed between "${bodyKeyA}" and "${bodyKeyB}"`);
  if (!ev.ok) return 0;
  const hit = ev.bodies.find((b) => b.key === probeKey);
  if (!hit) return 0;
  return hit.volume ?? 0;
}

/**
 * Extracts the ordered 2D outer boundary polygon at the top cap (`z = zTop`) of an XY-extruded gear mesh
 * and computes exact signed 2D clearance (negative = penetration/overlap, positive = backlash gap) between two gears.
 */
export function extractTopCapOuterRing2D(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  cx: number,
  cy: number,
  zTop: number,
  minRadius: number,
): [number, number][] {
  // Collect boundary directed edges of top-cap triangles (`z ≈ zTop`, radial distance >= minRadius).
  const zTol = 1e-3;
  const pts: [number, number][] = [];
  const getPtIdx = (x: number, y: number): number => {
    for (let i = 0; i < pts.length; i++) {
      if (Math.hypot(pts[i][0] - x, pts[i][1] - y) <= 1e-5) return i;
    }
    const idx = pts.length;
    pts.push([x, y]);
    return idx;
  };
  const directedEdges = new Map<string, [number, number]>();
  for (let t = 0; t + 2 < indices.length; t += 3) {
    const i0 = indices[t] * 3;
    const i1 = indices[t + 1] * 3;
    const i2 = indices[t + 2] * 3;
    if (
      Math.abs(positions[i0 + 2] - zTop) > zTol ||
      Math.abs(positions[i1 + 2] - zTop) > zTol ||
      Math.abs(positions[i2 + 2] - zTop) > zTol
    ) {
      continue;
    }
    const v0 = getPtIdx(positions[i0], positions[i0 + 1]);
    const v1 = getPtIdx(positions[i1], positions[i1 + 1]);
    const v2 = getPtIdx(positions[i2], positions[i2 + 1]);
    for (const [a, b] of [[v0, v1], [v1, v2], [v2, v0]] as const) {
      if (a === b) continue;
      const revKey = `${b}->${a}`;
      if (directedEdges.has(revKey)) {
        directedEdges.delete(revKey);
      } else {
        directedEdges.set(`${a}->${b}`, [a, b]);
      }
    }
  }
  const nextOf = new Map<number, number>();
  for (const [a, b] of directedEdges.values()) {
    const ra = Math.hypot(pts[a][0] - cx, pts[a][1] - cy);
    const rb = Math.hypot(pts[b][0] - cx, pts[b][1] - cy);
    if (ra >= minRadius && rb >= minRadius) {
      nextOf.set(a, b);
    }
  }
  const start = nextOf.keys().next().value;
  if (start === undefined) return [];
  const ring: [number, number][] = [];
  let cur: number | undefined = start;
  const seen = new Set<number>();
  while (cur !== undefined && !seen.has(cur)) {
    seen.add(cur);
    ring.push(pts[cur]);
    cur = nextOf.get(cur);
  }
  return ring;
}

export function minSignedClearanceBetweenPolygons2D(
  polyA: readonly [number, number][],
  polyB: readonly [number, number][],
): number {
  const pointInPoly = (p: readonly [number, number], poly: readonly [number, number][]): boolean => {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const [xi, yi] = poly[i];
      const [xj, yj] = poly[j];
      if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) {
        inside = !inside;
      }
    }
    return inside;
  };
  const signedDistToPoly = (p: readonly [number, number], poly: readonly [number, number][]): number => {
    let minD = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i];
      const b = poly[(i + 1) % poly.length];
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const lenSq = dx * dx + dy * dy;
      const t = lenSq > 1e-18 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / lenSq)) : 0;
      const d = Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
      if (d < minD) minD = d;
    }
    return pointInPoly(p, poly) ? -minD : minD;
  };
  let worst = Infinity;
  for (const p of polyA) {
    const sd = signedDistToPoly(p, polyB);
    if (sd < worst) worst = sd;
  }
  for (const p of polyB) {
    const sd = signedDistToPoly(p, polyA);
    if (sd < worst) worst = sd;
  }
  return worst;
}

export async function runB4ScopeImportPlacementRegressions(): Promise<void> {
  // 1. #6477: COTS reference tables (drives, orings, rings, connectors) & flex_pipe metadata propagate across import
  const cotsFiles: Record<string, string> = {
    'pulley.barocad': 'pulley p1 type=timing pitch=5 offset=0.5 groove=[[0, 0], [1, 1.2], [2, 0]] teeth=16 w=10 at=[0, 0, 0]',
    'vpulley.barocad': 'pulley vp type=v angle=38 datum_w=9.5 above=2 below=6 spacing=12 edge=6 d=44 bore=10',
    'sprocket.barocad': 'sprocket sp1 teeth=14 tip=48 w=7 pitch=9.525 roller=6.35 bore=10',
    'coupling.barocad': 'coupling cp1 bore=[10, 8] od=26 len=28 step=4',
    'oring.barocad': [
      'cylinder sh r=20 h=14 anchor=base at=[0,0,0]',
      'oring_gland sh type=piston ring_id=34 ring_cs=3 d=35 w=3.6 seal=40 at=7 as sg',
      'oring sr gland=sg',
    ].join('\n'),
    'ring.barocad': [
      'shaft sh steps=[[20, 40]] grooves=[[1, 18, 2, 10]] axis=z at=[0, 0, 20]',
      'retaining_ring rr1 shaft=sh groove=1 t=1.5 od=26 row="DIN471-20" shaft_d=20 groove_d=18 groove_w=2 source="DIN 471 nominal"',
    ].join('\n'),
    'conn.barocad': [
      'box panel size=[40, 20, 10] at=[20, 10, 5]',
      'connector_opening panel row="usb_c" shape=stadium w=8.34 h=2.56 depth=6.2 body_shape=stadium body_w=8.25 body_h=2.4 body_len=6.51 keepout_margin=1 keepout_depth=15 face=top at=[20, 10, 10]',
      'connector_body plug opening=panel',
    ].join('\n'),
    'flex.barocad': 'flex_pipe fp1 from=[0, 0, 5] to=[60, 0, 5] r=4 length=85 sag=4',
  };
  const cotsParent = compileBarocad([
    'import "pulley.barocad" as p_tim at=[0, 0, 0]',
    'import "vpulley.barocad" as p_v at=[80, 0, 0]',
    'import "sprocket.barocad" as p_sp at=[160, 0, 0]',
    'import "coupling.barocad" as p_cp at=[240, 0, 0]',
    'import "oring.barocad" as p_or at=[0, 100, 0]',
    'import "ring.barocad" as p_rg at=[100, 100, 0]',
    'import "conn.barocad" as p_cn at=[200, 100, 0]',
    'import "flex.barocad" as p_fp at=[0, 200, 0]',
  ].join('\n'), 'cots_parent.barocad', { files: cotsFiles });
  assert.equal(cotsParent.ok, true, cotsParent.ok ? '' : cotsParent.errors.join('\n'));
  if (cotsParent.ok) {
    assert.equal(cotsParent.evaluatedBodyCount, 11);
    const dec = decompileStudioDocToBarocad(cotsParent.doc);
    assert.match(dec, /^flex_pipe p_fp /m, `expected lossless flex_pipe decompile, got:\n${dec}`);
  }

  // 2. #6512: import preserves decal identity (__text_decal_* / __scale_ticks_*), compact decompile, and zero clearance false positives
  const decalChild = [
    'material cf preset=carbon_twill_gloss',
    'cylinder dial r=16 h=8 anchor=base at=[-40, 0, 0] material=cf',
    'scale_ticks dial face=curved count=12 major_every=3 labels=deg mode=decal',
    'box plate size=[40, 18, 4] anchor=base at=[20, 0, 0] material=cf',
    'engrave plate text="카본-01" depth=0.4 size=3 face=top mode=decal',
  ].join('\n');
  const decalImp = compileBarocad('import "decal.barocad" as dc at=[50, 0, 0]', 'via_import', {
    files: { 'decal.barocad': decalChild },
  });
  assert.equal(decalImp.ok, true, decalImp.ok ? '' : decalImp.errors.join('\n'));
  if (decalImp.ok) {
    const decText = decompileStudioDocToBarocad(decalImp.doc);
    assert.match(decText, /scale_ticks dc_dial /);
    assert.match(decText, /engrave dc_plate text="카본-01"/);
    assert.doesNotMatch(decText, /\bunion\b/);
    assert.ok(decText.split('\n').length <= 25, `unexpected decompile bloat (${decText.split('\n').length} lines):\n${decText}`);
    const cl = analyzeBarocadAssemblyClearance(decalImp);
    assert.equal(cl.overlappingPairs.length, 0, `unexpected decal interference: ${JSON.stringify(cl.overlappingPairs)}`);
  }

  // 3. #6523: multi-body import alias works as place on / coaxial target + CLI barocad-gpu-verify.mjs resolveImport
  const subArm = [
    'param arm_len = 120',
    'box beam size=[arm_len, 30, 16] at=[0, 0, 8]',
    'cylinder bush r=10 h=20 at=[40, 0, 10]',
  ].join('\n');
  const multiBodyPlace = compileBarocad([
    'import "./sub_arm.barocad" as arm1 params={arm_len=125} at=[0,0,20]',
    'part mount:',
    '  box b size=[20,20,10]',
    'part pin:',
    '  cylinder c r=4 h=12',
    'place mount as m1 on arm1.top flush',
    'place pin as p1 on arm1.top coaxial=arm1.outer gap=12',
  ].join('\n'), 'main.barocad', { files: { 'sub_arm.barocad': subArm } });
  assert.equal(multiBodyPlace.ok, true, multiBodyPlace.ok ? '' : multiBodyPlace.errors.join('\n'));
  if (multiBodyPlace.ok) {
    const m1 = multiBodyPlace.evalResult?.bodies.find((b) => multiBodyPlace.doc.bodies?.[b.key]?.name === 'm1.b');
    const p1 = multiBodyPlace.evalResult?.bodies.find((b) => multiBodyPlace.doc.bodies?.[b.key]?.name === 'p1.c');
    assert.ok(m1 && p1);
    assert.ok(Math.abs(m1.mesh.bounds.min[2] - 40) < 1e-4, `expected m1 minZ=40, got ${m1.mesh.bounds.min[2]}`);
    assert.ok(Math.abs(0.5 * (p1.mesh.bounds.min[0] + p1.mesh.bounds.max[0]) - 40) < 1e-3);
  }

  const rootCandidateA = resolve(process.cwd(), 'scripts', 'barocad-gpu-verify.mjs');
  const cliScriptPath = existsSync(rootCandidateA) ? rootCandidateA : resolve(process.cwd(), '../../scripts/barocad-gpu-verify.mjs');
  const outerTmp = mkdtempSync(join(tmpdir(), 'barocad-cli-import-6523-'));
  try {
    const workDir = join(outerTmp, 'proj');
    const subDir = join(workDir, 'parts');
    mkdirSync(subDir, { recursive: true });
    writeFileSync(join(outerTmp, 'secret.barocad'), 'box s size=[5, 5, 5]\n', 'utf8');
    writeFileSync(join(subDir, 'sub_arm.barocad'), subArm + '\n', 'utf8');
    const mainPath = join(workDir, 'main.barocad');
    writeFileSync(
      mainPath,
      'import "./parts/sub_arm.barocad" as arm1 params={arm_len=125} at=[0,0,20]\npart mount:\n  box b size=[20,20,10]\nplace mount as m1 on arm1.top flush\n',
      'utf8',
    );
    const cliOut = execFileSync(
      process.execPath,
      [cliScriptPath, mainPath, '--backend', 'cpu', '--views', 'iso', '--size', '128x96', '--out', join(workDir, 'out'), '--json'],
      { encoding: 'utf8' },
    );
    const report = JSON.parse(cliOut);
    assert.equal(report.ok, true, 'expected CLI import verify ok: ' + JSON.stringify(report.errors));
    assert.equal(report.bodyCount, 3);

    const traversalPath = join(workDir, 'escape.barocad');
    writeFileSync(traversalPath, 'import "../secret.barocad" as sec\n', 'utf8');
    let escapedFailed = false;
    try {
      execFileSync(
        process.execPath,
        [cliScriptPath, traversalPath, '--backend', 'cpu', '--views', 'iso', '--size', '128x96', '--out', join(workDir, 'out2'), '--json'],
        { encoding: 'utf8', stdio: 'pipe' },
      );
    } catch {
      escapedFailed = true;
    }
    assert.equal(escapedFailed, true, 'outside-root import traversal must fail');
  } finally {
    rmSync(outerTmp, { recursive: true, force: true });
  }

  // 4. #6524: top-level construction planes (plane_at_angle, offset_plane) inherit into part block scope
  const inheritedPlanes = verifyBarocadScript([
    'plane_at_angle p30 axis=y angle=30',
    'offset_plane op_top from=xy offset=12',
    'part wedge:',
    '  sketch sk on p30:',
    '    rect w=40 h=30 r=2',
    '  extrude b from sk depth=10',
    'part lid:',
    '  sketch sk2 on op_top:',
    '    circle r=12',
    '  extrude c from sk2 depth=5',
    'place wedge as w1 at=[0,0,15]',
    'place lid as l1 at=[60,0,0]',
  ].join('\n'), { strictBrep: true, checkRoundTrip: true });
  assert.equal(inheritedPlanes.ok, true, inheritedPlanes.errors.join('\n'));

  // 5. #6489: place tangent=<host>.outer exact Minkowski rounded-rectangle exterior tangency
  const findBounds = (res: ReturnType<typeof compileBarocad>, bodyName: string) => {
    assert.equal(res.ok, true);
    if (!res.ok) throw new Error('expected ok');
    const body = res.evalResult?.bodies.find((b) => res.doc.bodies?.[b.key]?.name === bodyName);
    assert.ok(body, `expected body "${bodyName}"`);
    return body.mesh.bounds;
  };
  const anisoRes = compileBarocad([
    'material carbon preset=carbon_twill_gloss',
    'material ti preset=titanium_satin',
    'part base material=carbon:',
    '  box b size=[140,140,10] anchor=base',
    'part post material=ti:',
    '  cylinder c r=10 h=20 anchor=base',
    'part rail_bar material=carbon:',
    '  box bar size=[80,10,10] anchor=base',
    'place base as p0',
    'place post as p1 on p0.top flush',
    'place rail_bar as p2 on p0.top tangent=p1.outer at=[0,20,10] flush',
    'check clearance(p1, p2) <= 0.05',
  ].join('\n'));
  assert.equal(anisoRes.ok, true, anisoRes.ok ? '' : anisoRes.errors.join('\n'));
  if (anisoRes.ok) {
    assert.equal(anisoRes.checks[0]?.passed, true);
    const p2Bounds = findBounds(anisoRes, 'p2.bar');
    assert.ok(Math.abs(0.5 * (p2Bounds.min[1] + p2Bounds.max[1]) - 15) < 1e-3);
    assert.equal(analyzeBarocadAssemblyClearance(anisoRes).overlappingPairs.length, 0);
  }
  const alignTanRes = compileBarocad([
    'material carbon preset=carbon_twill_gloss',
    'material ti preset=titanium_satin',
    'part base material=carbon:',
    '  box b size=[80,60,10] anchor=base',
    'part col material=ti:',
    '  cylinder c r=12 h=20 anchor=base',
    'part side_blk material=carbon:',
    '  box sb size=[20,20,10] anchor=base',
    'place base as p0',
    'place col as p1 on p0.top flush',
    'place side_blk as p4 on p0.top align=p0.left tangent=p1.outer flush',
  ].join('\n'));
  assert.equal(alignTanRes.ok, true, alignTanRes.ok ? '' : alignTanRes.errors.join('\n'));
  if (alignTanRes.ok) {
    const p4Bounds = findBounds(alignTanRes, 'p4.sb');
    assert.ok(Math.abs(0.5 * (p4Bounds.min[0] + p4Bounds.max[0]) - (10 + Math.sqrt(44))) < 1e-2);
    assert.equal(analyzeBarocadAssemblyClearance(alignTanRes).overlappingPairs.length, 0);
  }

  // 6. #6505: variant suppress & override material= across subassembly child entries, aliases, dotted paths, and prompt docs
  const nestedSubSrc = [
    'material al preset=cast_aluminum',
    'material brass preset=brass_turned',
    'part base material=al:',
    '  box b size=[40,40,10] at=[0,0,5]',
    'part post material=al:',
    '  cylinder p r=6 h=14 anchor=base',
    'subassembly s_post:',
    '  place post as p1',
    'subassembly s_root:',
    '  place base as b1',
    '  place s_post as sp on b1.top flush',
    'place s_root as left_root at=[-30,0,0]',
    'place s_root as right_root at=[30,0,0]',
    'variant alt:',
    '  override sp material=brass',
    'variant right_brass:',
    '  override right_root.sp material=brass',
    'variant no_post:',
    '  suppress p1',
  ].join('\n');
  const altRes = compileBarocad(nestedSubSrc, undefined, { variant: 'alt' });
  assert.equal(altRes.ok, true, altRes.ok ? '' : altRes.errors.join('\n'));
  if (altRes.ok) {
    assert.equal(altRes.evaluatedBodyCount, 4);
    for (const [key, meta] of Object.entries(altRes.doc.bodies ?? {})) {
      if (meta.name.endsWith('.p1.p')) {
        assert.equal(altRes.render?.bodyAppearances?.[key]?.color?.toLowerCase(), '#a67f53');
      }
    }
  }
  const rightOnlyRes = compileBarocad(nestedSubSrc, undefined, { variant: 'right_brass' });
  assert.equal(rightOnlyRes.ok, true, rightOnlyRes.ok ? '' : rightOnlyRes.errors.join('\n'));
  if (rightOnlyRes.ok) {
    const leftKey = Object.entries(rightOnlyRes.doc.bodies ?? {}).find(([, m]) => m.name === 'left_root.sp.p1.p')?.[0];
    const rightKey = Object.entries(rightOnlyRes.doc.bodies ?? {}).find(([, m]) => m.name === 'right_root.sp.p1.p')?.[0];
    assert.ok(leftKey && rightKey);
    assert.notEqual(
      rightOnlyRes.render?.bodyAppearances?.[leftKey]?.color,
      rightOnlyRes.render?.bodyAppearances?.[rightKey]?.color,
    );
  }
  const noPostRes = compileBarocad(nestedSubSrc, undefined, { variant: 'no_post' });
  assert.equal(noPostRes.ok, true, noPostRes.ok ? '' : noPostRes.errors.join('\n'));
  if (noPostRes.ok) assert.equal(noPostRes.evaluatedBodyCount, 2);

  assert.ok(BAROCAD_CORE_PROMPT.includes('suppress <id1>[, ...]'));
  assert.ok(BAROCAD_CORE_PROMPT.includes('override <id> material=<mat>'));
  assert.ok(BAROCAD_DOMAIN_PACKS.render_mate.includes('suppress <id1>[, ...]'));
  assert.ok(BAROCAD_DOMAIN_PACKS.render_mate.includes('override <id> material=<mat>'));

  // 7. #6474, #6500, #6504: place on <target>.<face> flush across emboss mode=solid, timing pulleys, and cross-part project
  const embossSeat = compileBarocad([
    'part carrier:',
    '  box b size=[80, 50, 16] anchor=base',
    '  emboss b text="R3B" depth=0.8 size=5 face=top at=[-20, 0] mode=solid',
    '  hole b d=4 through=true at=[0, 15, 0] axis=z',
    'part cap:',
    '  box c size=[16, 16, 8] anchor=base',
    'place carrier as cr',
    'place cap as cp on cr.top at=[20, 0, 0] flush',
  ].join('\n'));
  assert.equal(embossSeat.ok, true, embossSeat.ok ? '' : embossSeat.errors.join('\n'));
  if (embossSeat.ok) {
    const capBody = embossSeat.evalResult?.bodies.find((b) => embossSeat.doc.bodies?.[b.key]?.name === 'cp.c');
    assert.ok(capBody && Math.abs(capBody.mesh.bounds.min[2] - 16) < 1e-4);
  }
  const pulleySeat = verifyBarocadScript([
    'box base size=[200, 140, 10] anchor=base',
    'part belt_stage:',
    '  pulley p1 type=timing pitch=5 offset=0.57 groove=[[-1.5, 0], [-0.8, 1.8], [0.8, 1.8], [1.5, 0]] teeth=16 w=10 bore=6 at=[10, -20, 0]',
    'part flex_coupler:',
    '  coupling cp bore=[10, 8] od=26 len=28 step=4 at=[-40, 20, 0]',
    'place belt_stage as bs on base.top at=[10, -20, 0] flush',
    'place flex_coupler as fc on base.top at=[-40, 20, 0] flush',
  ].join('\n'), { strictBrep: true, checkRoundTrip: true });
  assert.equal(pulleySeat.ok, true, pulleySeat.errors.join('\n'));

  const projSeat = compileBarocad([
    'part carrier_plate:',
    '  box pl size=[160, 110, 10] anchor=base',
    'place carrier_plate as cp at=[50, 30, 0]',
    'part gasket_cap:',
    '  sketch g_sk on xy:',
    '    project cp.top offset=-4',
    '  extrude gsk from g_sk depth=2.5',
    'place gasket_cap as gc on cp.top gap=18',
  ].join('\n'));
  assert.equal(projSeat.ok, true, projSeat.ok ? '' : projSeat.errors.join('\n'));
  if (projSeat.ok) {
    const gsk = projSeat.evalResult?.bodies.find((b) => projSeat.doc.bodies?.[b.key]?.name === 'gc.gsk');
    assert.ok(gsk && Math.abs(gsk.mesh.bounds.min[2] - 28) < 1e-4);
  }

  // 8. #6541: Wave-5..7 single-target modifiers in `with`, missing target body diagnostic, and tour step `section <datum>`
  const withWaveRes = verifyBarocadScript([
    'box plate size=[60, 40, 6] at=[0, 0, 3]',
    'with plate:',
    '  fillet r=2 edges=vertical',
    '  living_hinge len=18 w=24 slit_w=1.2 pitch=3.5 bridge=2.5 pattern=lattice face=top',
    'sketch sh_sk on xy at=[90, 0, 0]:',
    '  rect w=40 h=30',
    'sheet brk from sh_sk t=2 r=2',
    'with brk:',
    '  flange edge=front len=12 angle=90',
    '  corner_relief type=circular r=1.5',
  ].join('\n'), { strictBrep: true, checkRoundTrip: true });
  assert.equal(withWaveRes.ok, true, withWaveRes.errors.join('\n'));

  const missingTargetRes = compileBarocad([
    'box plate size=[60, 40, 6] at=[0, 0, 3]',
    'living_hinge len=18 w=24 slit_w=1.2 pitch=3.5 bridge=2.5 pattern=lattice face=top',
  ].join('\n'));
  assert.equal(missingTargetRes.ok, false);
  if (!missingTargetRes.ok) {
    assert.match(missingTargetRes.errors[0], /living_hinge requires a target body identifier before "len=\.\.\."/);
  }

  const tourDatumOk = verifyBarocadScript([
    'datum sp plane=xz y=5',
    'box b size=[30, 30, 20] at=[0, 0, 10]',
    'tour t1:',
    '  step "Cut":',
    '    section sp outline="#ff5500" outline_width=2',
    '    duration=2',
  ].join('\n'), { strictBrep: true, checkRoundTrip: true });
  assert.equal(tourDatumOk.ok, true, tourDatumOk.errors.join('\n'));
}

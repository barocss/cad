// #3741: Document-Feature-to-Toolpath Adapter connecting @barocss/cad-model machining recognition
// (featuresOf, holesOf, floor outline extraction) into the canonical @barocss/cad-cae/cam pipeline.

import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';
import type { DisplayMesh } from '../engine/mesh';
import { madeBodies } from '../engine/elements';
import { dot } from '../engine/vec3';
import { DIRECTION_NAMES, DIRECTIONS } from './access';
import { featuresOf } from './features';
import { holesOf } from './holes';
import {
  buildCamJobFromFeatures,
  type CamCutParams,
  type CamFixtureBox,
  type CamMachineDefinition,
  type CamPipelineFeatureInput,
  type CamPipelineJob,
  type CamToolHolderSpec,
  type CamToolSpec,
  type CamXY2D,
  type CamZMapSpec,
} from '@barocss/cad-cae/cam';

type V = readonly number[];

export interface DocCamPipelineOptions {
  readonly jobName?: string;
  readonly millTool?: CamToolSpec;
  readonly drillTool?: CamToolSpec;
  readonly params?: Partial<CamCutParams>;
  readonly fixtures?: readonly CamFixtureBox[];
  readonly holder?: CamToolHolderSpec;
  readonly machine?: CamMachineDefinition;
  readonly simulateZMap?: boolean;
}

function extractFloorOutline2D(m: DisplayMesh, face: number, X: V, Y: V): CamXY2D[] | null {
  const P = m.positions;
  const I = m.indices;
  const key = (i: number) =>
    `${Math.round(P[3 * i] * 1e5)},${Math.round(P[3 * i + 1] * 1e5)},${Math.round(P[3 * i + 2] * 1e5)}`;
  const count = new Map<string, number>();
  const at = new Map<string, number>();
  for (let t = 0; t < I.length; t += 3) {
    if (m.faceOfVertex[I[t]] !== face) continue;
    for (let k = 0; k < 3; k++) {
      const a = key(I[t + k]);
      const b = key(I[t + (k + 1) % 3]);
      at.set(a, I[t + k]);
      at.set(b, I[t + (k + 1) % 3]);
      const e = a < b ? `${a}|${b}` : `${b}|${a}`;
      count.set(e, (count.get(e) ?? 0) + 1);
    }
  }
  const next = new Map<string, string[]>();
  for (const [e, n] of count) {
    if (n === 1) {
      const [a, b] = e.split('|');
      next.set(a, [...(next.get(a) ?? []), b]);
      next.set(b, [...(next.get(b) ?? []), a]);
    }
  }
  const seen = new Set<string>();
  const loops: CamXY2D[][] = [];
  for (const start of next.keys()) {
    if (seen.has(start)) continue;
    const loop: string[] = [start];
    seen.add(start);
    let prev = '';
    let cur = start;
    for (;;) {
      const nb = (next.get(cur) ?? []).find(x => x !== prev && !seen.has(x));
      if (!nb) break;
      loop.push(nb);
      seen.add(nb);
      prev = cur;
      cur = nb;
    }
    if (loop.length >= 3) {
      loops.push(
        loop.map(k => {
          const idx = at.get(k)!;
          const p = [P[3 * idx], P[3 * idx + 1], P[3 * idx + 2]];
          return [dot(p, X), dot(p, Y)] as CamXY2D;
        }),
      );
    }
  }
  if (loops.length === 0) return null;
  const polyArea = (pts: readonly CamXY2D[]) => {
    let s = 0;
    for (let i = 0; i < pts.length; i++) {
      const q = pts[(i + 1) % pts.length];
      s += pts[i][0] * q[1] - q[0] * pts[i][1];
    }
    return 0.5 * s;
  };
  const outer = loops.sort((a, b) => Math.abs(polyArea(b)) - Math.abs(polyArea(a)))[0];
  return polyArea(outer) < 0 ? outer.reverse() : outer;
}

/**
 * Single-call pipeline from a `.bcad` `StudioDoc` + evaluated `BodyResult[]` to a canonical
 * `@barocss/cad-cae/cam` `CamPipelineJob` with ordered operations, validation, and skipped reasons (#3741).
 */
export function buildCamJobFromDoc(
  doc: StudioDoc,
  all: readonly BodyResult[],
  options: DocCamPipelineOptions = {},
): CamPipelineJob {
  const bodies = madeBodies(doc.nodes, all);
  const holes = holesOf(bodies);
  const recognized = featuresOf(doc, bodies, holes);

  // Compute overall stock envelope from all made body meshes
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (const b of bodies) {
    const P = b.mesh.positions;
    for (let i = 0; i < P.length; i += 3) {
      if (P[i] < minX) minX = P[i];
      if (P[i] > maxX) maxX = P[i];
      if (P[i + 1] < minY) minY = P[i + 1];
      if (P[i + 1] > maxY) maxY = P[i + 1];
      if (P[i + 2] < minZ) minZ = P[i + 2];
      if (P[i + 2] > maxZ) maxZ = P[i + 2];
    }
  }
  const hasStock = Number.isFinite(minX) && maxX > minX && maxY > minY;
  const stock: CamZMapSpec | undefined = hasStock
    ? { minX, minY, maxX, maxY, stockTopZMM: maxZ, stockBottomZMM: minZ, nx: 48, ny: 48 }
    : undefined;

  const millTool: CamToolSpec = options.millTool ?? {
    number: 1,
    kind: 'flat-endmill',
    diameterMM: 6,
    flutes: 3,
  };
  const topZDefault = hasStock ? maxZ : 0;
  const params: CamCutParams = {
    spindleRpm: options.params?.spindleRpm ?? 12000,
    feedRateMMPerMin: options.params?.feedRateMMPerMin ?? 1200,
    plungeRateMMPerMin: options.params?.plungeRateMMPerMin ?? 400,
    safeZMM: options.params?.safeZMM ?? topZDefault + 10,
    retractZMM: options.params?.retractZMM ?? topZDefault + 2,
    stepdownMM: options.params?.stepdownMM ?? millTool.diameterMM * 0.5,
    stepoverRatio: options.params?.stepoverRatio ?? 0.4,
    stockToLeaveMM: options.params?.stockToLeaveMM ?? 0,
  };

  const features: CamPipelineFeatureInput[] = [];
  for (const f of recognized) {
    const setup = f.setups[0] ?? '+Z';
    const dirIdx = DIRECTION_NAMES.indexOf(setup);
    const n = DIRECTIONS[dirIdx >= 0 ? dirIdx : 0];
    const Xraw = Math.abs(n[0]) < 0.9
      ? [1 - n[0] * n[0], -n[0] * n[1], -n[0] * n[2]]
      : [-n[1] * n[0], 1 - n[1] * n[1], -n[1] * n[2]];
    const xl = Math.hypot(Xraw[0], Xraw[1], Xraw[2]) || 1;
    const Xu = [Xraw[0] / xl, Xraw[1] / xl, Xraw[2] / xl];
    const Yu = [
      n[1] * Xu[2] - n[2] * Xu[1],
      n[2] * Xu[0] - n[0] * Xu[2],
      n[0] * Xu[1] - n[1] * Xu[0],
    ];

    if (f.kind === 'pocket') {
      const body = bodies.find(x => x.key === f.body);
      const face = body?.mesh.faces.find(
        x => f.faces.includes(x.name) && x.exact?.kind === 'plane' && dot(x.exact.n, n) > 1 - 1e-6,
      );
      const contour = body && face ? extractFloorOutline2D(body.mesh, face.index, Xu, Yu) : null;
      const floorZ = face?.exact?.kind === 'plane' ? dot(face.exact.o, n) : topZDefault - f.depth;
      features.push({
        id: f.id,
        kind: 'pocket',
        setup,
        topZMM: floorZ + f.depth,
        bottomZMM: floorZ,
        ...(contour ? { contour } : {}),
      });
    } else if (f.kind === 'hole') {
      const h = holes.find(x => x.body === f.body && x.steps.some(st => st.faces.some(fn => f.faces.includes(fn))));
      if (h) {
        const st = h.steps[0];
        const lo = Math.min(...h.steps.map(x => x.from));
        const hi = Math.max(...h.steps.map(x => x.to));
        const fromHigh = dot(n, h.axis) > 0;
        const t = fromHigh ? hi : lo;
        const entry = [
          h.point[0] + t * h.axis[0],
          h.point[1] + t * h.axis[1],
          h.point[2] + t * h.axis[2],
        ];
        const depth = fromHigh ? hi - st.from : st.to - lo;
        const topProj = dot(entry, n);
        features.push({
          id: f.id,
          kind: 'hole',
          setup,
          topZMM: topProj,
          bottomZMM: topProj - depth,
          center: [dot(entry, Xu), dot(entry, Yu)],
          diameterMM: st.diameter,
        });
      }
    } else if (f.kind === 'slot' || f.kind === 'step') {
      features.push({
        id: f.id,
        kind: f.kind,
        setup,
        topZMM: topZDefault,
        bottomZMM: topZDefault - f.depth,
        openBoundary: true,
      });
    }
  }

  return buildCamJobFromFeatures({
    jobName: options.jobName ?? 'DOC_CAM_JOB',
    stock,
    features,
    millTool,
    drillTool: options.drillTool,
    params,
    fixtures: options.fixtures,
    holder: options.holder,
    machine: options.machine,
    simulateZMap: options.simulateZMap ?? false,
  });
}

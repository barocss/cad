import type { ModelNode } from '@barocss/cad-model/doc';
import type { Brep, Sig } from '@barocss/cad-model/engine';
import { evaluateCurve } from '@barocss/cad-model/sketch';
import { dot3, evalLengthExpr } from './parseHelpers.js';
import {
  SHELL_OPEN_DIRS,
  type BodyRecord,
  type SliceBody,
  type SliceEvaluatorContext,
} from './types.js';

type ShellEvalEnv = Parameters<typeof evalLengthExpr>[1];

const FORBIDDEN_PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function stripShellSeamSuffix(name: string): string {
  return name.replace(/#\d+$/, '');
}

function splitTopLevelCommas(inner: string): string[] {
  const parts: string[] = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let brace = 0;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '(') paren++;
    else if (ch === ')') paren--;
    else if (ch === '[') bracket++;
    else if (ch === ']') bracket--;
    else if (ch === '{') brace++;
    else if (ch === '}') brace--;
    else if (ch === ',' && paren === 0 && bracket === 0 && brace === 0) {
      parts.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(inner.slice(start).trim());
  return parts;
}

function parsePositiveThickness(raw: string, env: ShellEvalEnv, label: string): number {
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new Error(`${label} cannot be empty`);
  }
  const val = evalLengthExpr(trimmed, env, label);
  if (!Number.isFinite(val) || val <= 0) {
    throw new Error(`${label} must be a positive finite length (got ${val})`);
  }
  return val;
}

export function parseFaceThicknessOverrides(
  rawFaceThickness: string | undefined,
  env: ShellEvalEnv,
  rawFloorT?: string,
  rawCeilingT?: string,
): Map<string, number> | undefined {
  if (rawFaceThickness === undefined && rawFloorT === undefined && rawCeilingT === undefined) {
    return undefined;
  }
  const overrides = new Map<string, number>();
  if (rawFloorT !== undefined) {
    overrides.set('bottom', parsePositiveThickness(rawFloorT, env, 'shell floor_t'));
  }
  if (rawCeilingT !== undefined) {
    overrides.set('top', parsePositiveThickness(rawCeilingT, env, 'shell ceiling_t'));
  }
  if (rawFaceThickness !== undefined) {
    const trimmed = rawFaceThickness.trim();
    if (!trimmed.startsWith('{') || !trimmed.endsWith('}')) {
      throw new Error(`Invalid shell face_thickness "${rawFaceThickness}" (expected {face=thickness, ...})`);
    }
    const inner = trimmed.slice(1, -1).trim();
    if (inner.includes('{') || inner.includes('}')) {
      throw new Error(`Invalid shell face_thickness "${rawFaceThickness}" (nested braces are not allowed)`);
    }
    if (inner.length === 0) {
      throw new Error('shell face_thickness cannot be empty (expected {face=thickness, ...})');
    }
    const entries = splitTopLevelCommas(inner);
    for (const entry of entries) {
      if (!entry) {
        throw new Error(`Invalid empty entry in shell face_thickness "${rawFaceThickness}"`);
      }
      const eqIdx = entry.indexOf('=');
      if (eqIdx <= 0 || eqIdx === entry.length - 1) {
        throw new Error(`Invalid shell face_thickness entry "${entry}" (expected face=thickness)`);
      }
      const rawKey = entry.slice(0, eqIdx).trim().replace(/^["']|["']$/g, '').toLowerCase();
      const rawVal = entry.slice(eqIdx + 1).trim();
      if (!rawKey || FORBIDDEN_PROTO_KEYS.has(rawKey)) {
        throw new Error(`Invalid shell face_thickness face key "${rawKey}"`);
      }
      if (!Object.prototype.hasOwnProperty.call(SHELL_OPEN_DIRS, rawKey)) {
        throw new Error(
          `Unknown shell face_thickness face "${rawKey}" (expected top | bottom | front | back | left | right)`,
        );
      }
      if (overrides.has(rawKey)) {
        throw new Error(`Duplicate shell thickness override for face "${rawKey}"`);
      }
      overrides.set(rawKey, parsePositiveThickness(rawVal, env, `shell face_thickness.${rawKey}`));
    }
  }
  return overrides.size > 0 ? overrides : undefined;
}

interface LogicalFaceInfo {
  readonly names: string[];
  readonly sigs: Record<string, Sig>;
  readonly normals: Record<string, readonly [number, number, number] | undefined>;
  readonly centroids: Record<string, readonly [number, number, number]>;
}

function registerLogicalFace(
  state: {
    names: string[];
    sigs: Record<string, Sig>;
    normals: Record<string, readonly [number, number, number] | undefined>;
    centroids: Record<string, readonly [number, number, number]>;
    seen: Set<string>;
  },
  name: string,
  sig: Sig,
  allowIndexed = false,
): void {
  if (!name || name.includes('+') || (!allowIndexed && /#\d+$/.test(name))) {
    throw new Error(`shell multi-thickness cannot address face "${name}"`);
  }
  if (!Number.isFinite(sig.s) || !(sig.s > 0)) {
    throw new Error(`shell multi-thickness encountered degenerate face "${name}"`);
  }
  if (!state.seen.has(name)) {
    state.seen.add(name);
    state.names.push(name);
    state.sigs[name] = sig;
    state.normals[name] = sig.k === 'plane' && sig.d ? sig.d : undefined;
    state.centroids[name] = sig.p;
  } else {
    const prev = state.sigs[name];
    const area = prev.s + sig.s;
    const p: [number, number, number] = [
      prev.p[0] + (sig.p[0] - prev.p[0]) * (sig.s / area),
      prev.p[1] + (sig.p[1] - prev.p[1]) * (sig.s / area),
      prev.p[2] + (sig.p[2] - prev.p[2]) * (sig.s / area),
    ];
    state.sigs[name] = {
      ...prev,
      p,
      s: area,
      n: (prev.n ?? 1) + (sig.n ?? 1),
    };
    state.centroids[name] = p;
  }
}

function brepFacesShareSupport(
  fA: Brep['faces'][number],
  fB: Brep['faces'][number],
  extent: number,
): boolean {
  const a = fA.analytic;
  const b = fB.analytic;
  if (!a || !b) return !a && !b;
  if (a.kind !== b.kind) return false;
  const dTol = Math.max(1e-7, 1e-6 * extent);
  const nTol = 1e-6;
  const vecNear = (u: readonly [number, number, number], v: readonly [number, number, number], tol: number): boolean =>
    Math.abs(u[0] - v[0]) <= tol && Math.abs(u[1] - v[1]) <= tol && Math.abs(u[2] - v[2]) <= tol;
  const sA = fA.sense === 'reversed' ? -1 : 1;
  const sB = fB.sense === 'reversed' ? -1 : 1;
  if (a.kind === 'plane' && b.kind === 'plane') {
    const nA: [number, number, number] = [a.normal[0] * sA, a.normal[1] * sA, a.normal[2] * sA];
    const nB: [number, number, number] = [b.normal[0] * sB, b.normal[1] * sB, b.normal[2] * sB];
    if (!vecNear(nA, nB, nTol)) return false;
    const dA = a.origin[0] * nA[0] + a.origin[1] * nA[1] + a.origin[2] * nA[2];
    const dB = b.origin[0] * nB[0] + b.origin[1] * nB[1] + b.origin[2] * nB[2];
    return Math.abs(dA - dB) <= dTol;
  }
  if (a.kind === 'cylinder' && b.kind === 'cylinder') {
    const normAxis = (axis: readonly [number, number, number]): [number, number, number] => {
      const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
      let x = axis[0] / l, y = axis[1] / l, z = axis[2] / l;
      if (z < -1e-6 || (Math.abs(z) <= 1e-6 && (y < -1e-6 || (Math.abs(y) <= 1e-6 && x < 0)))) {
        x = -x; y = -y; z = -z;
      }
      return [x, y, z];
    };
    const aA = normAxis(a.axis), aB = normAxis(b.axis);
    if (!vecNear(aA, aB, nTol)) return false;
    const projPoint = (o: readonly [number, number, number], ax: readonly [number, number, number]): [number, number, number] => {
      const p = o[0] * ax[0] + o[1] * ax[1] + o[2] * ax[2];
      return [o[0] - ax[0] * p, o[1] - ax[1] * p, o[2] - ax[2] * p];
    };
    return vecNear(projPoint(a.origin, aA), projPoint(b.origin, aB), dTol) &&
      Math.abs(a.radius - b.radius) <= dTol &&
      ((a.outward ? 1 : -1) * sA) === ((b.outward ? 1 : -1) * sB);
  }
  if (a.kind === 'sphere' && b.kind === 'sphere') {
    return vecNear(a.center, b.center, nTol) && Math.abs(a.radius - b.radius) <= nTol &&
      ((a.outward ? 1 : -1) * sA) === ((b.outward ? 1 : -1) * sB);
  }
  if (a.kind === 'cone' && b.kind === 'cone') {
    return vecNear(a.origin, b.origin, nTol) && vecNear(a.axis, b.axis, nTol) &&
      Math.abs(a.radius - b.radius) <= nTol && Math.abs(a.halfAngle - b.halfAngle) <= nTol &&
      ((a.outward ? 1 : -1) * sA) === ((b.outward ? 1 : -1) * sB);
  }
  if (a.kind === 'torus' && b.kind === 'torus') {
    return vecNear(a.center, b.center, nTol) && vecNear(a.axis, b.axis, nTol) &&
      Math.abs(a.majorRadius - b.majorRadius) <= nTol && Math.abs(a.minorRadius - b.minorRadius) <= nTol &&
      ((a.outward ? 1 : -1) * sA) === ((b.outward ? 1 : -1) * sB);
  }
  return false;
}

function extractBrepLogicalFaces(body: SliceBody, brep: Brep): LogicalFaceInfo | undefined {
  if (!brep.faces || brep.faces.length === 0) return undefined;
  if (brep.faces.some((f) => !f.name || !f.name.trim())) return undefined;

  // Index native face geometric metrics from DisplayMesh (expanding merged `nativeFaces` when present).
  const nativeMetrics = new Map<string, {
    kind: 'plane' | 'curved';
    centroid: [number, number, number];
    normal?: [number, number, number];
    area: number;
    radius?: number;
  }>();
  for (const mf of body.mesh.faces) {
    if (mf.nativeFaces && mf.nativeFaces.length > 0) {
      for (const nf of mf.nativeFaces) {
        if (!nf.name) continue;
        nativeMetrics.set(nf.name, {
          kind: nf.kind === 'plane' ? 'plane' : 'curved',
          centroid: [nf.centroid[0], nf.centroid[1], nf.centroid[2]],
          ...(nf.kind === 'plane' && nf.normal ? { normal: [nf.normal[0], nf.normal[1], nf.normal[2]] } : {}),
          area: nf.area,
          ...(nf.radius !== undefined ? { radius: nf.radius } : {}),
        });
      }
    } else if (mf.name && !mf.name.includes('+')) {
      nativeMetrics.set(mf.name, {
        kind: mf.kind === 'plane' ? 'plane' : 'curved',
        centroid: [mf.centroid[0], mf.centroid[1], mf.centroid[2]],
        ...(mf.kind === 'plane' && mf.normal ? { normal: [mf.normal[0], mf.normal[1], mf.normal[2]] } : {}),
        area: mf.area,
        ...(mf.radius !== undefined ? { radius: mf.radius } : {}),
      });
    }
  }

  let extent = 1;
  for (const v of brep.vertices) {
    extent = Math.max(extent, Math.abs(v.point[0]), Math.abs(v.point[1]), Math.abs(v.point[2]));
  }
  const loopToFace = new Map<string, Brep['faces'][number]>();
  for (const f of brep.faces) {
    for (const lid of f.loops) loopToFace.set(lid, f);
  }
  const coedgesById = new Map(brep.coedges.map((c) => [c.id, c]));
  const edgeIncidentFaces = new Map<string, Brep['faces'][number][]>();
  for (const lp of brep.loops) {
    const f = loopToFace.get(lp.id);
    if (!f) continue;
    for (const cid of lp.coedges) {
      const c = coedgesById.get(cid);
      if (!c) continue;
      const list = edgeIncidentFaces.get(c.edge) ?? [];
      if (!list.includes(f)) list.push(f);
      edgeIncidentFaces.set(c.edge, list);
    }
  }

  const verticesById = new Map(brep.vertices.map((v) => [v.id, v]));
  const edgesById = new Map(brep.edges.map((e) => [e.id, e]));
  const loopsById = new Map(brep.loops.map((l) => [l.id, l]));

  const sigOfBrepFace = (bFace: Brep['faces'][number]): Sig | undefined => {
    const fname = bFace.name!.trim();
    const m = nativeMetrics.get(fname);
    if (m && Number.isFinite(m.area) && m.area > 0) {
      return {
        k: m.kind,
        p: m.centroid,
        ...(m.kind === 'plane' && m.normal ? { d: m.normal } : {}),
        s: m.area,
        ...(m.radius !== undefined ? { r: m.radius } : {}),
      };
    }
    // Compute centroid and analytic radius directly from B-Rep face surface/curves when DisplayFace merged nativeFaces.
    let sx = 0, sy = 0, sz = 0, cnt = 0;
    if (bFace.surface && bFace.surface.kind === 'surface' && bFace.surface.controlPoints.length > 0) {
      for (const row of bFace.surface.controlPoints) {
        for (const cp of row) {
          sx += cp[0]; sy += cp[1]; sz += cp[2]; cnt++;
        }
      }
    }
    if (cnt === 0) {
      for (const lid of bFace.loops) {
        const lp = loopsById.get(lid);
        if (!lp) continue;
        for (const cid of lp.coedges) {
          const ce = coedgesById.get(cid);
          const ed = ce ? edgesById.get(ce.edge) : undefined;
          if (!ed) continue;
          if (ed.curve && ed.curve.controlPoints.length >= 2) {
            const u0 = ed.curve.knots[ed.curve.degree] ?? 0;
            const u1 = ed.curve.knots[ed.curve.controlPoints.length] ?? 1;
            const mid = evaluateCurve(ed.curve, 0.5 * (u0 + u1));
            sx += mid[0]; sy += mid[1]; sz += mid[2]; cnt++;
          } else {
            const v = verticesById.get(ed.vertices[0]);
            if (v) { sx += v.point[0]; sy += v.point[1]; sz += v.point[2]; cnt++; }
          }
        }
      }
    }
    if (cnt === 0) return undefined;
    const sgn = bFace.sense === 'reversed' ? -1 : 1;
    const isPlane = bFace.analytic?.kind === 'plane';
    const d: [number, number, number] | undefined = isPlane && bFace.analytic?.kind === 'plane'
      ? [bFace.analytic.normal[0] * sgn, bFace.analytic.normal[1] * sgn, bFace.analytic.normal[2] * sgn]
      : undefined;
    const r = bFace.analytic?.kind === 'cylinder' || bFace.analytic?.kind === 'sphere'
      ? bFace.analytic.radius
      : undefined;
    return {
      k: isPlane ? 'plane' : 'curved',
      p: [sx / cnt, sy / cnt, sz / cnt],
      ...(d ? { d } : {}),
      s: 1,
      ...(r !== undefined ? { r } : {}),
    };
  };

  // Mirror `groupLogicalFaces(brep)` in `@barocss/cad` (`per-face-shell.ts:172-200`):
  // collapse `#k` halves ONLY when they share the same analytic surface support and are edge-connected.
  const byBase = new Map<string, Brep['faces'][number][]>();
  for (const f of brep.faces) {
    const base = stripShellSeamSuffix(f.name!.trim());
    const list = byBase.get(base) ?? [];
    list.push(f);
    byBase.set(base, list);
  }

  const state = {
    names: [] as string[],
    sigs: {} as Record<string, Sig>,
    normals: {} as Record<string, readonly [number, number, number] | undefined>,
    centroids: {} as Record<string, readonly [number, number, number]>,
    seen: new Set<string>(),
  };

  for (const [base, list] of byBase) {
    if (list.length === 1) {
      const sig = sigOfBrepFace(list[0]);
      if (!sig) return undefined;
      registerLogicalFace(state, list[0].name!.trim(), sig, true);
      continue;
    }
    const sameSupport = list.every((f) => brepFacesShareSupport(f, list[0], extent));
    let connected = false;
    if (sameSupport) {
      const ids = new Set(list.map((f) => f.id));
      const adj = new Map<string, Set<string>>([...ids].map((id) => [id, new Set()]));
      for (const inc of edgeIncidentFaces.values()) {
        for (let i = 0; i < inc.length; i++) {
          for (let j = i + 1; j < inc.length; j++) {
            if (ids.has(inc[i].id) && ids.has(inc[j].id)) {
              adj.get(inc[i].id)!.add(inc[j].id);
              adj.get(inc[j].id)!.add(inc[i].id);
            }
          }
        }
      }
      const visited = new Set<string>([list[0].id]);
      const queue = [list[0].id];
      while (queue.length > 0) {
        const cur = queue.shift()!;
        for (const nxt of adj.get(cur)!) {
          if (!visited.has(nxt)) {
            visited.add(nxt);
            queue.push(nxt);
          }
        }
      }
      connected = visited.size === list.length;
    }
    const allIndexed = list.every((f) => {
      const fn = f.name!.trim();
      return fn !== base && /^#\d+$/.test(fn.slice(base.length));
    });
    if (sameSupport && connected && allIndexed) {
      for (const f of list) {
        const sig = sigOfBrepFace(f);
        if (!sig) return undefined;
        registerLogicalFace(state, base, sig, false);
      }
    } else {
      for (const f of list) {
        const sig = sigOfBrepFace(f);
        if (!sig) return undefined;
        registerLogicalFace(state, f.name!.trim(), sig, true);
      }
    }
  }

  return { names: state.names, sigs: state.sigs, normals: state.normals, centroids: state.centroids };
}

function extractLogicalFaces(body: SliceBody, brep?: Brep): LogicalFaceInfo {
  const fromBrep = brep ? extractBrepLogicalFaces(body, brep) : undefined;
  if (fromBrep) return fromBrep;
  const state = {
    names: [] as string[],
    sigs: {} as Record<string, Sig>,
    normals: {} as Record<string, readonly [number, number, number] | undefined>,
    centroids: {} as Record<string, readonly [number, number, number]>,
    seen: new Set<string>(),
  };
  for (const face of body.mesh.faces) {
    if (!face.name) continue;
    const rawMembers = face.brepFaceNames && face.brepFaceNames.length > 0
      ? face.brepFaceNames.filter(Boolean)
      : face.name.split('+').filter(Boolean);
    if (rawMembers.length === 0) continue;
    const uniqueLogical = [...new Set(rawMembers.map(stripShellSeamSuffix))];
    if (face.nativeFaces && face.nativeFaces.length > 0 && uniqueLogical.length > 1) {
      const byLogical = new Map<string, typeof face.nativeFaces[number][]>();
      for (const m of face.nativeFaces) {
        const key = stripShellSeamSuffix(m.name);
        const list = byLogical.get(key) ?? [];
        list.push(m);
        byLogical.set(key, list);
      }
      for (const [key, list] of byLogical) {
        const first = list[0];
        const area = list.reduce((acc, m) => acc + m.area, 0);
        const cx = area > 0 ? list.reduce((acc, m) => acc + m.centroid[0] * m.area, 0) / area : first.centroid[0];
        const cy = area > 0 ? list.reduce((acc, m) => acc + m.centroid[1] * m.area, 0) / area : first.centroid[1];
        const cz = area > 0 ? list.reduce((acc, m) => acc + m.centroid[2] * m.area, 0) / area : first.centroid[2];
        const sig: Sig = {
          k: first.kind,
          p: [cx, cy, cz],
          ...(first.kind === 'plane' ? { d: [first.normal[0], first.normal[1], first.normal[2]] as [number, number, number] } : {}),
          s: area,
          ...(first.radius !== undefined ? { r: first.radius } : {}),
          ...(list.length > 1 ? { n: list.length } : {}),
        };
        registerLogicalFace(state, key, sig);
      }
      continue;
    }
    if (uniqueLogical.length !== 1) {
      throw new Error(`shell multi-thickness cannot resolve merged face group "${face.name}"`);
    }
    const key = uniqueLogical[0];
    const sig: Sig = {
      k: face.kind === 'plane' ? 'plane' : 'curved',
      p: [face.centroid[0], face.centroid[1], face.centroid[2]],
      ...(face.kind === 'plane' && face.normal
        ? { d: [face.normal[0], face.normal[1], face.normal[2]] as [number, number, number] }
        : {}),
      s: face.area,
      ...(face.radius !== undefined ? { r: face.radius } : {}),
    };
    registerLogicalFace(state, key, sig);
  }
  return {
    names: state.names,
    sigs: state.sigs,
    normals: state.normals,
    centroids: state.centroids,
  };
}

function resolveDirToLogicalFace(info: LogicalFaceInfo, dirToken: string, targetId: string, role: string): string {
  const dir = SHELL_OPEN_DIRS[dirToken];
  let bestFaceName: string | undefined;
  let bestProj = -Infinity;
  for (const name of info.names) {
    const normal = info.normals[name];
    const centroid = info.centroids[name];
    if (!normal || !centroid) continue;
    if (dot3(normal, dir) > 0.85) {
      const proj = dot3(centroid, dir);
      if (proj > bestProj) {
        bestProj = proj;
        bestFaceName = name;
      }
    }
  }
  if (!bestFaceName) {
    let bestFallScore = -Infinity;
    for (const name of info.names) {
      const normal = info.normals[name];
      const centroid = info.centroids[name];
      if (!normal || !centroid) continue;
      const nd = dot3(normal, dir);
      if (nd > 0.55) {
        const score = nd * 1e4 + dot3(centroid, dir);
        if (score > bestFallScore) {
          bestFallScore = score;
          bestFaceName = name;
        }
      }
    }
  }
  if (!bestFaceName) {
    const availDirs = Object.entries(SHELL_OPEN_DIRS)
      .filter(([, d]) => info.names.some((n) => info.normals[n] && dot3(info.normals[n], d) > 0.55))
      .map(([n]) => n);
    const candSuffix = availDirs.length > 0 ? ` (candidates: ${availDirs.join(', ')})` : '';
    throw new Error(`shell ${role} could not find face "${dirToken}" on "${targetId}"${candSuffix}`);
  }
  return bestFaceName;
}

export function compileShellMultiThickness(
  ctx: SliceEvaluatorContext,
  localBodies: Map<string, BodyRecord>,
  targetId: string,
  target: BodyRecord,
  baseThickness: number,
  openTokens: readonly string[],
  overrides: ReadonlyMap<string, number>,
): void {
  for (const dir of overrides.keys()) {
    if (openTokens.includes(dir)) {
      throw new Error(`shell cannot set thickness for open face "${dir}" on "${targetId}"`);
    }
  }
  const slice = ctx.evaluateTargetSlice(target.nodeIdx, target.side);
  if (!slice.ok) {
    throw new Error(`Could not evaluate "${targetId}" for multi-thickness shell: ${slice.errorMessage}`);
  }
  const brep = ctx.getTargetBrep?.(target.nodeIdx, target.side);
  const info = extractLogicalFaces(slice.body, brep);
  const openFaces: string[] = [];
  for (const tok of openTokens) {
    const faceName = resolveDirToLogicalFace(info, tok, targetId, 'open');
    if (openFaces.includes(faceName)) {
      throw new Error(`shell open face "${tok}" resolved to already-selected face "${faceName}" on "${targetId}"`);
    }
    openFaces.push(faceName);
  }
  if (info.names.length > 0 && openFaces.length >= info.names.length) {
    throw new Error(`shell cannot open all ${info.names.length} faces of "${targetId}"`);
  }
  const wallOverridesByFace = new Map<string, number>();
  for (const [dir, tVal] of overrides) {
    const faceName = resolveDirToLogicalFace(info, dir, targetId, 'face_thickness');
    if (openFaces.includes(faceName)) {
      throw new Error(`shell cannot set thickness for open face "${dir}" (${faceName}) on "${targetId}"`);
    }
    wallOverridesByFace.set(faceName, tVal);
  }
  const walls: Record<string, number> = {};
  let minWall = Infinity;
  for (const name of info.names) {
    if (openFaces.includes(name)) continue;
    const w = wallOverridesByFace.get(name) ?? baseThickness;
    walls[name] = w;
    if (w < minWall) minWall = w;
  }
  if (Object.keys(walls).length === 0) {
    throw new Error(`shell multi-thickness left no kept faces on "${targetId}"`);
  }
  const shellWallsNode: ModelNode = {
    kind: 'shell-walls',
    version: 2,
    parent: { node: target.nodeIdx, side: target.side ?? 'solid' },
    open: openFaces,
    walls,
    sigs: info.sigs,
  };
  const shellIdx = ctx.pushNode(shellWallsNode);
  localBodies.set(targetId, {
    ...target,
    nodeIdx: shellIdx,
    side: 'solid',
    loftMeta: undefined,
    shellThickness: Number.isFinite(minWall) ? minWall : baseThickness,
  });
}

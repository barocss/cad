import { bodyKey, bodyNodeOf, withNode, type ModelNode, type Side, type StudioDoc } from '@barocss/cad-model/doc';
import { assertCommandSpecKeys } from './commandSpec.js';
import {
  evalLengthExpr,
  evalScalarExpr,
  parseStrictBool,
} from './parseHelpers.js';
import { resolveStatementForLine, statementKvToStrings, valueExprToRaw } from '../parser/parse.js';
import { computeAabbFromSliceBody } from './placeTransforms.js';
import type { BodyRecord, SliceBody, SourceLine } from './types.js';
import type { BarocadRenderSpec } from '../types.js';

export type ExplodeAxis = 'x' | 'y' | 'z';

export interface ExplodeGridDirective {
  readonly mode: 'grid';
  readonly lineNo: number;
  readonly zGround: boolean;
  readonly gap: number;
}

export interface ExplodeAxisDirective {
  readonly mode: 'axis';
  readonly lineNo: number;
  readonly axis: ExplodeAxis;
  readonly factor: number;
  readonly from?: string;
  readonly zGround: boolean;
}

export interface ExplodeRadialDirective {
  readonly mode: 'radial';
  readonly lineNo: number;
  readonly factor: number;
  readonly from?: string;
  readonly zGround: boolean;
}

export type ExplodeDirective = ExplodeGridDirective | ExplodeAxisDirective | ExplodeRadialDirective;

const DEFAULT_GRID_GAP_MM = 15;
const DEFAULT_AXIS_FACTOR = 1.5;
const ZERO_DELTA_TOL = 1e-9;

/**
 * Separates top-level `explode ...` directive lines from regular geometry lines so
 * `explode` can be validated after parameter hoisting/evaluation and applied to the
 * final evaluated solid bodies.
 */
export function extractExplodeLines(lines: readonly SourceLine[]): {
  explodeLines: SourceLine[];
  remainingLines: SourceLine[];
} {
  const explodeLines: SourceLine[] = [];
  const remainingLines: SourceLine[] = [];
  for (const line of lines) {
    if (line.indent === 0 && /^explode\b/i.test(line.text)) {
      explodeLines.push(line);
    } else {
      remainingLines.push(line);
    }
  }
  return { explodeLines, remainingLines };
}

/**
 * Parses and validates at most one top-level `explode` directive.
 *
 * Supported forms:
 * - `explode grid=true [z_ground=true|false] [gap=<lengthExpr>]`
 * - `explode radial=true [factor=<scalarExpr>] [from=<partOrInstanceId>] [z_ground=true|false]`
 * - `explode axis=<x|y|z> [factor=<scalarExpr>] [from=<partOrInstanceId>] [z_ground=true|false]`
 */
export function parseExplodeDirective(
  explodeLines: readonly SourceLine[],
  env: Record<string, number>,
  errors: string[],
): ExplodeDirective | null {
  if (explodeLines.length === 0) return null;
  if (explodeLines.length > 1) {
    errors.push(
      `Line ${explodeLines[1].lineNo}: Duplicate explode directive (only one explode directive is allowed per script)`,
    );
    return null;
  }
  const line = explodeLines[0];
  try {
    const stmt = resolveStatementForLine(line);
    if (stmt.hasBlockColon) {
      throw new Error('Unexpected trailing ":" on explode');
    }
    if (stmt.hasTopLevelComma) {
      throw new Error('Unexpected "," in explode (use space-separated key=value options)');
    }
    if (stmt.args.length === 0) {
      throw new Error('explode requires either grid=true, radial=true, or axis=<x|y|z>');
    }
    if (stmt.positional.length > 0) {
      throw new Error(`Unexpected token "${valueExprToRaw(stmt.positional[0])}" (expected key=value)`);
    }
    const kv = statementKvToStrings(stmt);
    assertCommandSpecKeys(kv, 'explode');

    const grid = kv.grid !== undefined ? parseStrictBool(kv.grid, 'explode grid', false) : false;
    const radial = kv.radial !== undefined ? parseStrictBool(kv.radial, 'explode radial', false) : false;
    const hasAxis = kv.axis !== undefined;

    if (radial && (grid || hasAxis)) {
      throw new Error('explode cannot combine radial=true with grid=true or axis=');
    }
    if (grid && hasAxis) {
      throw new Error('explode cannot combine grid=true with axis=');
    }
    if (!grid && !radial && !hasAxis) {
      throw new Error('explode requires either grid=true, radial=true, or axis=<x|y|z>');
    }

    if (grid) {
      if (kv.factor !== undefined || kv.from !== undefined) {
        throw new Error('explode grid=true does not accept factor= or from=');
      }
      const zGround = parseStrictBool(kv.z_ground, 'explode z_ground', true);
      const gap = kv.gap !== undefined ? evalLengthExpr(kv.gap, env, 'explode gap') : DEFAULT_GRID_GAP_MM;
      if (!Number.isFinite(gap) || gap < 0) {
        throw new Error(`explode gap must be a finite length >= 0 mm (got ${gap})`);
      }
      return { mode: 'grid', lineNo: line.lineNo, zGround, gap };
    }

    if (radial) {
      if (kv.gap !== undefined) {
        throw new Error('explode radial=true does not accept gap=');
      }
      const zGround = parseStrictBool(kv.z_ground, 'explode z_ground', true);
      const factor = kv.factor !== undefined ? evalScalarExpr(kv.factor, env, 'explode factor') : DEFAULT_AXIS_FACTOR;
      if (!Number.isFinite(factor) || factor < 1) {
        throw new Error(`explode factor must be a finite scalar >= 1.0 (got ${factor})`);
      }
      const fromRaw = kv.from !== undefined ? kv.from.replace(/^["']|["']$/g, '').trim() : undefined;
      if (kv.from !== undefined && !fromRaw) {
        throw new Error('explode from= requires a non-empty part or instance id');
      }
      return {
        mode: 'radial',
        lineNo: line.lineNo,
        factor,
        zGround,
        ...(fromRaw ? { from: fromRaw } : {}),
      };
    }

    if (kv.gap !== undefined) {
      throw new Error('explode axis= does not accept gap=');
    }
    const axisRaw = kv.axis!.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
      throw new Error(`Invalid explode axis "${kv.axis}" (expected x, y, or z)`);
    }
    const zGround = parseStrictBool(kv.z_ground, 'explode z_ground', axisRaw === 'z');
    const factor = kv.factor !== undefined ? evalScalarExpr(kv.factor, env, 'explode factor') : DEFAULT_AXIS_FACTOR;
    if (!Number.isFinite(factor) || factor < 1) {
      throw new Error(`explode factor must be a finite scalar >= 1.0 (got ${factor})`);
    }
    const fromRaw = kv.from !== undefined ? kv.from.replace(/^["']|["']$/g, '').trim() : undefined;
    if (kv.from !== undefined && !fromRaw) {
      throw new Error('explode from= requires a non-empty part or instance id');
    }
    return {
      mode: 'axis',
      lineNo: line.lineNo,
      axis: axisRaw,
      factor,
      zGround,
      ...(fromRaw ? { from: fromRaw } : {}),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(/^Line \d+/i.test(msg) ? msg : `Line ${line.lineNo}: ${msg}`);
    return null;
  }
}

interface ExplodeTargetBody {
  readonly key: string;
  readonly name: string;
  readonly nodeIdx: number;
  readonly side: Side;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
}

function buildDecalHostKeyMap(
  doc: StudioDoc,
  emittedBodies: ReadonlyMap<string, BodyRecord>,
  presentKeys: ReadonlySet<string>,
): Map<string, string> {
  const rawParent = new Map<string, string>();
  for (const rec of emittedBodies.values()) {
    if (!rec.decalOf && rec.decalTargetNodeIdx === undefined) continue;
    const decalKey = bodyKey({ node: rec.nodeIdx, side: rec.side ?? 'solid' }, doc.nodes);
    if (!presentKeys.has(decalKey)) continue;
    const hostRec = rec.decalOf ? emittedBodies.get(rec.decalOf) : undefined;
    const hostKey = hostRec
      ? bodyKey({ node: hostRec.nodeIdx, side: hostRec.side ?? 'solid' }, doc.nodes)
      : rec.decalTargetNodeIdx !== undefined
        ? bodyKey({ node: rec.decalTargetNodeIdx, side: 'solid' }, doc.nodes)
        : undefined;
    if (hostKey && hostKey !== decalKey && presentKeys.has(hostKey)) {
      rawParent.set(decalKey, hostKey);
    }
  }
  const materials = doc.render?.materials;
  if (materials) {
    const prefix = 'barocad:decal:';
    for (const [mk, mv] of Object.entries(materials)) {
      if (!mk.startsWith(prefix)) continue;
      const decalKey = mk.slice(prefix.length);
      if (rawParent.has(decalKey)) continue;
      if (mv && mv !== decalKey && presentKeys.has(decalKey) && presentKeys.has(mv)) {
        rawParent.set(decalKey, mv);
      }
    }
  }
  // Resolve chains (e.g. nested decal attachments) with cycle protection.
  const resolved = new Map<string, string>();
  for (const decalKey of rawParent.keys()) {
    const seen = new Set<string>([decalKey]);
    let cur = rawParent.get(decalKey);
    while (cur && rawParent.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = rawParent.get(cur);
    }
    if (cur && !seen.has(cur)) {
      resolved.set(decalKey, cur);
    }
  }
  return resolved;
}

function collectExplodeTargets(
  doc: StudioDoc,
  bodies: readonly SliceBody[],
  emittedBodies: ReadonlyMap<string, BodyRecord>,
): {
  targets: ExplodeTargetBody[];
  hostTargets: ExplodeTargetBody[];
  decalToHostKey: Map<string, string>;
} {
  const targets: ExplodeTargetBody[] = [];
  const presentKeys = new Set<string>();
  for (const body of bodies) {
    const ref = bodyNodeOf(doc.nodes, body.key);
    if (!ref) continue;
    const aabb = computeAabbFromSliceBody(body);
    if (!aabb) continue;
    const metaName = doc.bodies?.[body.key]?.name;
    presentKeys.add(body.key);
    targets.push({
      key: body.key,
      name: metaName && metaName.length > 0 ? metaName : body.key,
      nodeIdx: ref.node,
      side: ref.side as Side,
      min: aabb.min,
      max: aabb.max,
    });
  }
  targets.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  const decalToHostKey = buildDecalHostKeyMap(doc, emittedBodies, presentKeys);
  // #6456: a belt and its two wheels are one rigid drive; move them by one shared offset
  // (computed from their union AABB) so decompile re-emits matching wheel/belt transforms.
  const beltGroups = buildBeltRigidGroups(doc, targets);
  const unionByLeader = new Map<string, ExplodeTargetBody>();
  for (const [followerKey, leaderKey] of beltGroups) {
    if (decalToHostKey.has(leaderKey)) continue;
    decalToHostKey.set(followerKey, leaderKey);
    const follower = targets.find((t) => t.key === followerKey)!;
    const base = unionByLeader.get(leaderKey) ?? targets.find((t) => t.key === leaderKey)!;
    unionByLeader.set(leaderKey, {
      ...base,
      min: [Math.min(base.min[0], follower.min[0]), Math.min(base.min[1], follower.min[1]), Math.min(base.min[2], follower.min[2])],
      max: [Math.max(base.max[0], follower.max[0]), Math.max(base.max[1], follower.max[1]), Math.max(base.max[2], follower.max[2])],
    });
  }
  const hostTargets = targets
    .filter((t) => !decalToHostKey.has(t.key))
    .map((t) => unionByLeader.get(t.key) ?? t);
  // Resolve multi-level chains (e.g. decal -> wheel -> belt) so followers inherit the final leader's shift.
  for (const key of [...decalToHostKey.keys()]) {
    const seen = new Set<string>([key]);
    let cur = decalToHostKey.get(key)!;
    while (decalToHostKey.has(cur) && !seen.has(cur)) {
      seen.add(cur);
      cur = decalToHostKey.get(cur)!;
    }
    decalToHostKey.set(key, cur);
  }
  return { targets, hostTargets, decalToHostKey };
}

/**
 * Feature indices a body node derives from along its host lineage: rigid wrappers and
 * host-modifying features (subtract/fillet/... `parent`), so a drilled pulley still resolves
 * to the pulley node referenced by `belt.wheels` (#6456).
 */
function hostLineageOf(nodes: readonly ModelNode[], idx: number): number[] {
  const out: number[] = [];
  let cur = idx;
  for (let guard = 0; guard < nodes.length; guard++) {
    out.push(cur);
    const n = nodes[cur] as { parent?: { node?: unknown } } | undefined;
    if (!n || typeof n.parent?.node !== 'number' || n.parent.node === cur) break;
    cur = n.parent.node;
  }
  return out;
}

/** Maps each wheel body key to the body key of the belt that runs on it (#6456). */
function buildBeltRigidGroups(doc: StudioDoc, targets: readonly ExplodeTargetBody[]): Map<string, string> {
  const keyByLineage = new Map<number, string>();
  const beltOf = new Map<string, Extract<ModelNode, { kind: 'belt' }>>();
  for (const t of targets) {
    for (const idx of hostLineageOf(doc.nodes, t.nodeIdx)) {
      if (!keyByLineage.has(idx)) keyByLineage.set(idx, t.key);
      const n = doc.nodes[idx];
      if (n?.kind === 'belt' && !beltOf.has(t.key)) beltOf.set(t.key, n);
    }
  }
  // Union belts that share a wheel (serpentine / multi-stage drives) into one rigid group.
  const parentOf = new Map<string, string>();
  for (const [beltKey, belt] of beltOf) {
    ufFind(parentOf, beltKey);
    for (const w of belt.wheels) {
      const wheelKey = keyByLineage.get(w);
      if (wheelKey && wheelKey !== beltKey && !beltOf.has(wheelKey)) ufUnite(parentOf, beltKey, wheelKey);
    }
  }
  const out = new Map<string, string>();
  for (const k of parentOf.keys()) {
    const leader = ufFind(parentOf, k);
    if (leader !== k) out.set(k, leader);
  }
  return out;
}

function ufFind(parentOf: Map<string, string>, k: string): string {
  let r = k;
  while (parentOf.has(r) && parentOf.get(r) !== r) r = parentOf.get(r)!;
  parentOf.set(k, r);
  return r;
}

function ufUnite(parentOf: Map<string, string>, a: string, b: string): void {
  const ra = ufFind(parentOf, a), rb = ufFind(parentOf, b);
  if (ra !== rb) parentOf.set(rb, ra);
}

/** Targets matched by `from=`, mapping a matched rigid follower (e.g. a belt wheel) to its leader. */
function matchExplodeFrom(
  from: string,
  targets: readonly ExplodeTargetBody[],
  allTargets: readonly ExplodeTargetBody[] | undefined,
  followerToLeader: ReadonlyMap<string, string> | undefined,
): { readonly matched: ExplodeTargetBody[]; readonly ambiguousCandidates?: readonly string[] } {
  const hit = (t: ExplodeTargetBody) => t.name === from || t.name.startsWith(`${from}.`) || t.key === from;
  const keys = new Set(targets.filter(hit).map((t) => t.key));
  for (const t of allTargets ?? []) {
    const leader = followerToLeader?.get(t.key);
    if (leader && hit(t)) keys.add(leader);
  }
  if (keys.size > 0) {
    return { matched: targets.filter((t) => keys.has(t.key)) };
  }
  // #6717: Resolve unique part-scoped internal body IDs (e.g. `from=yaw_post` -> `gimbal.yaw_post`).
  const pool = allTargets ?? targets;
  const suffixHits = pool.filter((t) => t.name.endsWith(`.${from}`));
  if (suffixHits.length === 1) {
    const hitTarget = suffixHits[0];
    const resolvedKey = followerToLeader?.get(hitTarget.key) ?? hitTarget.key;
    return { matched: targets.filter((t) => t.key === resolvedKey) };
  }
  if (suffixHits.length > 1) {
    return {
      matched: [],
      ambiguousCandidates: suffixHits.map((t) => t.name).sort(),
    };
  }
  return { matched: [] };
}

function computeExplodeShifts(
  directive: ExplodeDirective,
  targets: readonly ExplodeTargetBody[],
  errors: string[],
  allTargets?: readonly ExplodeTargetBody[],
  followerToLeader?: ReadonlyMap<string, string>,
): Map<string, [number, number, number]> | null {
  const shifts = new Map<string, [number, number, number]>();
  if (targets.length === 0) return shifts;

  if (directive.mode === 'grid') {
    const cols = Math.ceil(Math.sqrt(targets.length));
    const rows = Math.ceil(targets.length / cols);
    const colWidths = new Array<number>(cols).fill(0);
    const rowDepths = new Array<number>(rows).fill(0);

    for (let i = 0; i < targets.length; i++) {
      const r = Math.floor(i / cols);
      const c = i % cols;
      const w = targets[i].max[0] - targets[i].min[0];
      const d = targets[i].max[1] - targets[i].min[1];
      if (w > colWidths[c]) colWidths[c] = w;
      if (d > rowDepths[r]) rowDepths[r] = d;
    }

    const colX = new Array<number>(cols).fill(0);
    for (let c = 1; c < cols; c++) {
      colX[c] = colX[c - 1] + colWidths[c - 1] + directive.gap;
    }
    const rowY = new Array<number>(rows).fill(0);
    for (let r = 1; r < rows; r++) {
      rowY[r] = rowY[r - 1] + rowDepths[r - 1] + directive.gap;
    }

    for (let i = 0; i < targets.length; i++) {
      const t = targets[i];
      const r = Math.floor(i / cols);
      const c = i % cols;
      const w = t.max[0] - t.min[0];
      const d = t.max[1] - t.min[1];
      const targetMinX = colX[c] + (colWidths[c] - w) * 0.5;
      const targetMinY = rowY[r] + (rowDepths[r] - d) * 0.5;
      const dx = targetMinX - t.min[0];
      const dy = targetMinY - t.min[1];
      const dz = directive.zGround ? -t.min[2] : 0;
      shifts.set(t.key, [dx, dy, dz]);
    }
    return shifts;
  }

  if (directive.mode === 'radial') {
    const anchorKeys = new Set<string>();
    let matchTargets: readonly ExplodeTargetBody[] = targets;
    if (directive.from) {
      const fromRes = matchExplodeFrom(directive.from, targets, allTargets, followerToLeader);
      if (fromRes.ambiguousCandidates) {
        errors.push(
          `Line ${directive.lineNo}: explode from="${directive.from}" is ambiguous across multiple parts (candidates: ${fromRes.ambiguousCandidates.slice(0, 8).join(', ')}); use a qualified body ID`,
        );
        return null;
      }
      if (fromRes.matched.length === 0) {
        errors.push(`Line ${directive.lineNo}: explode from="${directive.from}" did not match any solid body`);
        return null;
      }
      matchTargets = fromRes.matched;
    }
    if (directive.from) {
      for (const m of matchTargets) anchorKeys.add(m.key);
    }
    let uMinX = Infinity, uMinY = Infinity, uMinZ = Infinity;
    let uMaxX = -Infinity, uMaxY = -Infinity, uMaxZ = -Infinity;
    for (const m of matchTargets) {
      if (m.min[0] < uMinX) uMinX = m.min[0];
      if (m.min[1] < uMinY) uMinY = m.min[1];
      if (m.min[2] < uMinZ) uMinZ = m.min[2];
      if (m.max[0] > uMaxX) uMaxX = m.max[0];
      if (m.max[1] > uMaxY) uMaxY = m.max[1];
      if (m.max[2] > uMaxZ) uMaxZ = m.max[2];
    }
    const c0: readonly [number, number, number] = [
      0.5 * (uMinX + uMaxX),
      0.5 * (uMinY + uMaxY),
      0.5 * (uMinZ + uMaxZ),
    ];
    const scale = directive.factor - 1;
    for (const t of targets) {
      if (anchorKeys.has(t.key)) {
        shifts.set(t.key, [0, 0, 0]);
        continue;
      }
      const cx = 0.5 * (t.min[0] + t.max[0]);
      const cy = 0.5 * (t.min[1] + t.max[1]);
      const cz = 0.5 * (t.min[2] + t.max[2]);
      shifts.set(t.key, [
        (cx - c0[0]) * scale,
        (cy - c0[1]) * scale,
        (cz - c0[2]) * scale,
      ]);
    }
    if (directive.zGround && targets.length > 0) {
      let minPreZ = Infinity;
      let minPostZ = Infinity;
      for (const t of targets) {
        if (t.min[2] < minPreZ) minPreZ = t.min[2];
        const shift = shifts.get(t.key);
        const postMinZ = t.min[2] + (shift ? shift[2] : 0);
        if (postMinZ < minPostZ) minPostZ = postMinZ;
      }
      const targetMinZ = minPreZ >= 0 ? minPreZ : 0;
      if (Number.isFinite(minPostZ) && minPostZ < targetMinZ - ZERO_DELTA_TOL) {
        const zLift = targetMinZ - minPostZ;
        for (const t of targets) {
          const cur = shifts.get(t.key) ?? [0, 0, 0];
          shifts.set(t.key, [cur[0], cur[1], cur[2] + zLift]);
        }
      }
    }
    return shifts;
  }

  const axisIdx = directive.axis === 'x' ? 0 : directive.axis === 'y' ? 1 : 2;
  const anchorKeys = new Set<string>();
  let c0: number;

  if (directive.from) {
    const fromRes = matchExplodeFrom(directive.from, targets, allTargets, followerToLeader);
    if (fromRes.ambiguousCandidates) {
      errors.push(
        `Line ${directive.lineNo}: explode from="${directive.from}" is ambiguous across multiple parts (candidates: ${fromRes.ambiguousCandidates.slice(0, 8).join(', ')}); use a qualified body ID`,
      );
      return null;
    }
    const matched = fromRes.matched;
    if (matched.length === 0) {
      errors.push(`Line ${directive.lineNo}: explode from="${directive.from}" did not match any solid body`);
      return null;
    }
    let aMin = Infinity;
    let aMax = -Infinity;
    for (const m of matched) {
      anchorKeys.add(m.key);
      if (m.min[axisIdx] < aMin) aMin = m.min[axisIdx];
      if (m.max[axisIdx] > aMax) aMax = m.max[axisIdx];
    }
    c0 = 0.5 * (aMin + aMax);
  } else {
    let uMin = Infinity;
    let uMax = -Infinity;
    for (const t of targets) {
      if (t.min[axisIdx] < uMin) uMin = t.min[axisIdx];
      if (t.max[axisIdx] > uMax) uMax = t.max[axisIdx];
    }
    c0 = 0.5 * (uMin + uMax);
  }

  for (const t of targets) {
    if (anchorKeys.has(t.key)) {
      shifts.set(t.key, [0, 0, 0]);
      continue;
    }
    const ci = 0.5 * (t.min[axisIdx] + t.max[axisIdx]);
    const delta = (ci - c0) * (directive.factor - 1);
    const offset: [number, number, number] = [0, 0, 0];
    offset[axisIdx] = delta;
    shifts.set(t.key, offset);
  }

  if (directive.axis === 'z' && directive.zGround && targets.length > 0) {
    let minPreZ = Infinity;
    let minPostZ = Infinity;
    for (const t of targets) {
      if (t.min[2] < minPreZ) minPreZ = t.min[2];
      const shift = shifts.get(t.key);
      const postMinZ = t.min[2] + (shift ? shift[2] : 0);
      if (postMinZ < minPostZ) minPostZ = postMinZ;
    }
    const targetMinZ = minPreZ >= 0 ? minPreZ : 0;
    if (Number.isFinite(minPostZ) && minPostZ < targetMinZ - ZERO_DELTA_TOL) {
      const zLift = targetMinZ - minPostZ;
      for (const t of targets) {
        const cur = shifts.get(t.key) ?? [0, 0, 0];
        shifts.set(t.key, [cur[0], cur[1], cur[2] + zLift]);
      }
    }
  }

  return shifts;
}

function remapDocKeyMetadata(doc: StudioDoc, keyMap: ReadonlyMap<string, string>): void {
  if (keyMap.size === 0) return;

  if (doc.bodies) {
    const nextBodies: NonNullable<StudioDoc['bodies']> = {};
    for (const [k, meta] of Object.entries(doc.bodies)) {
      nextBodies[keyMap.get(k) ?? k] = meta;
    }
    doc.bodies = nextBodies;
  }

  if (doc.render?.appearances) {
    const nextAppearances: NonNullable<NonNullable<StudioDoc['render']>['appearances']> = {};
    for (const [k, app] of Object.entries(doc.render.appearances)) {
      nextAppearances[keyMap.get(k) ?? k] = app;
    }
    doc.render.appearances = nextAppearances;
  }

  if (doc.render?.materials) {
    const nextMaterials: Record<string, string> = {};
    for (const [mk, mv] of Object.entries(doc.render.materials)) {
      let nextMk = mk;
      let nextMv = mv;
      for (const [oldK, newK] of keyMap) {
        if (mk.startsWith(`barocad:faceMaterial:${oldK}:`)) {
          nextMk = `barocad:faceMaterial:${newK}:${mk.slice(`barocad:faceMaterial:${oldK}:`.length)}`;
        } else if (mk === `barocad:decal:${oldK}`) {
          nextMk = `barocad:decal:${newK}`;
        } else if (mk === `barocad:scaleTicks:${oldK}`) {
          nextMk = `barocad:scaleTicks:${newK}`;
        } else if (mk === `barocad:textDecal:${oldK}`) {
          nextMk = `barocad:textDecal:${newK}`;
        }
        if (mv === oldK) {
          nextMv = newK;
        }
      }
      nextMaterials[nextMk] = nextMv;
    }
    doc.render.materials = nextMaterials;
  }
}

/**
 * Applies a parsed `explode` directive as compile-time `translate` wrapper nodes on the
 * document's active solid bodies, preserving body names/appearances/metadata and skipping
 * zero-delta translations.
 *
 * Returns `true` if any node was shifted (caller should re-evaluate the doc).
 */
export function applyExplodeDirective(
  directive: ExplodeDirective,
  doc: StudioDoc,
  evalRes: { ok: true; bodies: readonly SliceBody[] } | { ok: false },
  emittedBodies: Map<string, BodyRecord>,
  errors: string[],
  renderSpec?: BarocadRenderSpec,
): {
  changed: boolean;
  doc: StudioDoc;
  renderSpec?: BarocadRenderSpec;
  bodyShifts?: ReadonlyMap<string, readonly [number, number, number]>;
} {
  if (!evalRes.ok) return { changed: false, doc, renderSpec };
  const { targets, hostTargets, decalToHostKey } = collectExplodeTargets(
    doc,
    evalRes.bodies,
    emittedBodies,
  );
  const shifts = computeExplodeShifts(directive, hostTargets, errors, targets, decalToHostKey);
  if (!shifts) return { changed: false, doc, renderSpec };

  // Propagate each host body's exact shift to its attached decal helper bodies so
  // decals stay glued to their host instead of occupying separate grid cells.
  for (const [decalKey, hostKey] of decalToHostKey) {
    const hostShift = shifts.get(hostKey);
    if (hostShift) {
      shifts.set(decalKey, hostShift);
    }
  }

  const keyMap = new Map<string, string>();
  const movedByNodeSide = new Map<string, { newIdx: number }>();
  let nextDoc: StudioDoc = doc;

  for (const t of targets) {
    const offset = shifts.get(t.key);
    if (!offset) continue;
    const [dx, dy, dz] = offset;
    if (
      Math.abs(dx) <= ZERO_DELTA_TOL &&
      Math.abs(dy) <= ZERO_DELTA_TOL &&
      Math.abs(dz) <= ZERO_DELTA_TOL
    ) {
      continue;
    }
    const newIdx = nextDoc.nodes.length;
    const translateNode: ModelNode = {
      kind: 'translate',
      parent: { node: t.nodeIdx, side: t.side },
      offset: [dx, dy, dz],
    };
    nextDoc = withNode(nextDoc, translateNode);
    const newKey = bodyKey({ node: newIdx, side: 'solid' }, nextDoc.nodes);
    keyMap.set(t.key, newKey);
    movedByNodeSide.set(`${t.nodeIdx}:${t.side}`, { newIdx });
  }

  if (keyMap.size === 0) return { changed: false, doc, renderSpec };

  const finalDoc: StudioDoc = {
    ...nextDoc,
    ...(nextDoc.render ? { render: { ...nextDoc.render } } : {}),
  };
  remapDocKeyMetadata(finalDoc, keyMap);
  let nextRenderSpec = renderSpec;
  if (renderSpec?.bodyAppearances) {
    const nextAppearances: Record<string, (typeof renderSpec.bodyAppearances)[string]> = {};
    for (const [k, app] of Object.entries(renderSpec.bodyAppearances)) {
      nextAppearances[keyMap.get(k) ?? k] = app;
    }
    nextRenderSpec = { ...renderSpec, bodyAppearances: nextAppearances };
  }

  const bodyShifts = new Map<string, readonly [number, number, number]>();
  for (const [id, rec] of emittedBodies) {
    const recSide: Side = rec.side ?? 'solid';
    const preKey = bodyKey({ node: rec.nodeIdx, side: recSide }, doc.nodes);
    const shift = shifts.get(preKey);
    if (shift) {
      bodyShifts.set(id, [shift[0], shift[1], shift[2]]);
    }
    const moved = movedByNodeSide.get(`${rec.nodeIdx}:${recSide}`);
    const nextDecalTargetNodeIdx =
      rec.decalTargetNodeIdx !== undefined
        ? (movedByNodeSide.get(`${rec.decalTargetNodeIdx}:solid`)?.newIdx ?? rec.decalTargetNodeIdx)
        : undefined;
    const decalTargetChanged = nextDecalTargetNodeIdx !== rec.decalTargetNodeIdx;
    if (moved || decalTargetChanged) {
      emittedBodies.set(id, {
        ...rec,
        ...(moved ? { nodeIdx: moved.newIdx, side: 'solid' as Side } : {}),
        ...(nextDecalTargetNodeIdx !== undefined ? { decalTargetNodeIdx: nextDecalTargetNodeIdx } : {}),
      });
    }
  }

  return { changed: true, doc: finalDoc, renderSpec: nextRenderSpec, bodyShifts };
}

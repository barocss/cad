import { bodyKey, bodyNodeOf, withNode, type ModelNode, type Side, type StudioDoc } from '@barocss/cad-model/doc';
import {
  assertAllowedKvKeys,
  evalLengthExpr,
  evalScalarExpr,
  parseKvArgs,
  parseStrictBool,
} from './parseHelpers.js';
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
}

export type ExplodeDirective = ExplodeGridDirective | ExplodeAxisDirective;

const VALID_EXPLODE_KEYS = new Set(['grid', 'z_ground', 'gap', 'axis', 'factor', 'from']);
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
 * - `explode axis=<x|y|z> [factor=<scalarExpr>] [from=<partOrInstanceId>]`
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
    const rest = line.text.replace(/^explode\b/i, '').trim();
    if (!rest) {
      throw new Error('explode requires either grid=true or axis=<x|y|z>');
    }
    const kv = parseKvArgs(rest);
    assertAllowedKvKeys(kv, VALID_EXPLODE_KEYS, 'explode');

    const grid = kv.grid !== undefined ? parseStrictBool(kv.grid, 'explode grid', false) : false;
    const hasAxis = kv.axis !== undefined;

    if (grid && hasAxis) {
      throw new Error('explode cannot combine grid=true with axis=');
    }
    if (!grid && !hasAxis) {
      throw new Error('explode requires either grid=true or axis=<x|y|z>');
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

    if (kv.z_ground !== undefined || kv.gap !== undefined) {
      throw new Error('explode axis= does not accept z_ground= or gap=');
    }
    const axisRaw = kv.axis!.replace(/^["']|["']$/g, '').trim().toLowerCase();
    if (axisRaw !== 'x' && axisRaw !== 'y' && axisRaw !== 'z') {
      throw new Error(`Invalid explode axis "${kv.axis}" (expected x, y, or z)`);
    }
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
      ...(fromRaw ? { from: fromRaw } : {}),
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    errors.push(`Line ${line.lineNo}: ${msg}`);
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

function collectExplodeTargets(
  doc: StudioDoc,
  bodies: readonly SliceBody[],
): ExplodeTargetBody[] {
  const out: ExplodeTargetBody[] = [];
  for (const body of bodies) {
    const ref = bodyNodeOf(doc.nodes, body.key);
    if (!ref) continue;
    const aabb = computeAabbFromSliceBody(body);
    if (!aabb) continue;
    const metaName = doc.bodies?.[body.key]?.name;
    out.push({
      key: body.key,
      name: metaName && metaName.length > 0 ? metaName : body.key,
      nodeIdx: ref.node,
      side: ref.side as Side,
      min: aabb.min,
      max: aabb.max,
    });
  }
  out.sort((a, b) => a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
  return out;
}

function computeExplodeShifts(
  directive: ExplodeDirective,
  targets: readonly ExplodeTargetBody[],
  errors: string[],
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

  const axisIdx = directive.axis === 'x' ? 0 : directive.axis === 'y' ? 1 : 2;
  const anchorKeys = new Set<string>();
  let c0: number;

  if (directive.from) {
    const prefix = `${directive.from}.`;
    const matched = targets.filter(
      (t) => t.name === directive.from || t.name.startsWith(prefix) || t.key === directive.from,
    );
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
): { changed: boolean; doc: StudioDoc; renderSpec?: BarocadRenderSpec } {
  if (!evalRes.ok) return { changed: false, doc, renderSpec };
  const targets = collectExplodeTargets(doc, evalRes.bodies);
  const shifts = computeExplodeShifts(directive, targets, errors);
  if (!shifts) return { changed: false, doc, renderSpec };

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

  for (const [id, rec] of emittedBodies) {
    const recSide: Side = rec.side ?? 'solid';
    const moved = movedByNodeSide.get(`${rec.nodeIdx}:${recSide}`);
    if (moved) {
      emittedBodies.set(id, { ...rec, nodeIdx: moved.newIdx, side: 'solid' });
    }
  }

  return { changed: true, doc: finalDoc, renderSpec: nextRenderSpec };
}

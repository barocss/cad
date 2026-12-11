// O24(b): a stored connector selects a point and frame on a persistent geometry reference. Only the
// options are stored. The frame is derived in part coordinates, then projected to the classic mate's rows.
import type { MateFace, MateRef } from './mates';
import { evaluatePathAtRatio } from './pathCurve';
import { add, cross, dot, len, scale, sub, unit, type Vec3 } from '../engine/vec3';
import { isRefusal, refusal } from '../engine/refusal';

import type { Connector, PathOrientation, ScrewHand } from '../doc/domainTypes';
export type { Connector } from '../doc/domainTypes';
export interface ConnectorFrame { kind: 'frame'; point: Vec3; normal: Vec3; x: Vec3 }
const POINTS = ['centre', 'start', 'mid', 'end', 'apex'];
const KEYS = ['point', 'offset', 'turn', 'flip'];
const PATH_ORIENTATIONS: readonly PathOrientation[] = ['free', 'tangent', 'up-locked'];
const SCREW_HANDS: readonly ScrewHand[] = ['right', 'left'];

function assertNoForbiddenKeys(o: Record<string, unknown>, keys: readonly string[], makeMessage: (key: string) => string): void {
  const forbidden = keys.find(key => Object.prototype.hasOwnProperty.call(o, key) && o[key] !== undefined);
  if (forbidden) throw refusal('VALUE', makeMessage(forbidden));
}

function assertPositiveNumber(value: unknown, message: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) throw refusal('VALUE', message);
}

function assertOptionalFiniteNumber(value: unknown, message: string): void {
  if (value !== undefined && value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
    throw refusal('VALUE', message);
  }
}

function assertOptionalHome(value: unknown): void {
  if (value === undefined || value === null) return;
  if (typeof value !== 'object' || Array.isArray(value)) throw refusal('VALUE', 'home must be an object with finite numbers a and b.');
  const h = value as Record<string, unknown>;
  if (typeof h.a !== 'number' || !Number.isFinite(h.a) || typeof h.b !== 'number' || !Number.isFinite(h.b)) {
    throw refusal('VALUE', 'home must contain finite numbers { a, b }.');
  }
}

/** Validate gear mate options (`ratio`, `teethA`, `teethB`, `reverse`, `driveAngle`, `home`). */
export function validateGearOptions(kind: unknown, value: object, requireRequired = false): void {
  if (kind !== 'gear') return;
  const o = value as Record<string, unknown>;
  assertNoForbiddenKeys(
    o,
    ['distance', 'angle', 'flip', 'pitch', 'pitchRadius', 'pitchMmPerRev', 'hand', 'driveDistance', 'pathDistance', 'pathRatio', 'orientation', 'upVector', 'rel', 'limits'],
    k => `A gear mate cannot carry ${k}; use ratio (teethA / teethB), teethA, teethB, reverse, or driveAngle.`
  );
  if ((o.teethA !== undefined) !== (o.teethB !== undefined)) {
    throw refusal('VALUE', 'Specify both teethA and teethB for a gear mate.');
  }
  if (o.ratio !== undefined) assertPositiveNumber(o.ratio, 'ratio must be a finite positive number.');
  if (o.teethA !== undefined) assertPositiveNumber(o.teethA, 'teethA must be a finite positive number.');
  if (o.teethB !== undefined) assertPositiveNumber(o.teethB, 'teethB must be a finite positive number.');
  if (o.ratio !== undefined && o.teethA !== undefined && o.teethB !== undefined) {
    const derived = (o.teethA as number) / (o.teethB as number);
    if (Math.abs((o.ratio as number) - derived) > 1e-6 * Math.max(1, derived)) {
      throw refusal('VALUE', 'Gear ratio must match teethA / teethB.');
    }
  }
  if (requireRequired && o.ratio === undefined && (o.teethA === undefined || o.teethB === undefined)) {
    throw refusal('VALUE', 'A gear mate requires a positive ratio or teethA and teethB.');
  }
  if (o.reverse !== undefined && typeof o.reverse !== 'boolean') {
    throw refusal('VALUE', 'reverse must be a boolean.');
  }
  assertOptionalFiniteNumber(o.driveAngle, 'driveAngle must be a finite number in degrees.');
  assertOptionalHome(o.home);
}

/** Validate rack-pinion mate options (`pitchRadius`, `reverse`, `driveAngle`, `driveDistance`, `home`). */
export function validateRackPinionOptions(kind: unknown, value: object, requireRequired = false): void {
  if (kind !== 'rack-pinion') return;
  const o = value as Record<string, unknown>;
  assertNoForbiddenKeys(
    o,
    ['distance', 'angle', 'flip', 'pitch', 'ratio', 'teethA', 'teethB', 'pitchMmPerRev', 'hand', 'pathDistance', 'pathRatio', 'orientation', 'upVector', 'rel', 'limits'],
    k => `A rack-pinion mate cannot carry ${k}; use pitchRadius (mm), reverse, driveAngle (deg), or driveDistance (mm).`
  );
  if (o.pitchRadius !== undefined) assertPositiveNumber(o.pitchRadius, 'pitchRadius must be a finite positive number in mm.');
  if (requireRequired && o.pitchRadius === undefined) {
    throw refusal('VALUE', 'A rack-pinion mate requires a positive pitchRadius in mm.');
  }
  if (o.reverse !== undefined && typeof o.reverse !== 'boolean') {
    throw refusal('VALUE', 'reverse must be a boolean.');
  }
  assertOptionalFiniteNumber(o.driveAngle, 'driveAngle must be a finite number in degrees.');
  assertOptionalFiniteNumber(o.driveDistance, 'driveDistance must be a finite number in mm.');
  if (o.driveAngle !== undefined && o.driveAngle !== null && o.driveDistance !== undefined && o.driveDistance !== null) {
    throw refusal('VALUE', 'Specify either driveAngle (deg) or driveDistance (mm), not both.');
  }
  assertOptionalHome(o.home);
}

/** Validate screw mate options (`pitchMmPerRev`, `hand`, `flip`, `driveAngle`, `driveDistance`, `home`). */
export function validateScrewOptions(kind: unknown, value: object, requireRequired = false): void {
  if (kind !== 'screw') return;
  const o = value as Record<string, unknown>;
  assertNoForbiddenKeys(
    o,
    ['distance', 'angle', 'pitch', 'ratio', 'teethA', 'teethB', 'reverse', 'pitchRadius', 'pathDistance', 'pathRatio', 'orientation', 'upVector', 'rel', 'limits'],
    k => `A screw mate cannot carry ${k}; use pitchMmPerRev (mm/rev), hand ('right' | 'left'), flip, driveAngle (deg), or driveDistance (mm).`
  );
  if (o.pitchMmPerRev !== undefined) assertPositiveNumber(o.pitchMmPerRev, 'pitchMmPerRev must be a finite positive number in mm/rev.');
  if (requireRequired && o.pitchMmPerRev === undefined) {
    throw refusal('VALUE', 'A screw mate requires a positive pitchMmPerRev in mm/rev.');
  }
  if (o.hand !== undefined && !SCREW_HANDS.includes(o.hand as ScrewHand)) {
    throw refusal('VALUE', 'Screw hand must be right or left.');
  }
  if (o.flip !== undefined && typeof o.flip !== 'boolean') {
    throw refusal('VALUE', 'flip must be a boolean.');
  }
  assertOptionalFiniteNumber(o.driveAngle, 'driveAngle must be a finite number in degrees.');
  assertOptionalFiniteNumber(o.driveDistance, 'driveDistance must be a finite number in mm.');
  if (o.driveAngle !== undefined && o.driveAngle !== null && o.driveDistance !== undefined && o.driveDistance !== null) {
    throw refusal('VALUE', 'Specify either driveAngle (deg) or driveDistance (mm), not both.');
  }
  assertOptionalHome(o.home);
}

const FORBIDDEN_PATH_MATE_KEYS = ['distance', 'angle', 'pitch', 'ratio', 'rel', 'limits'] as const;
const FORBIDDEN_SLOT_MATE_KEYS = ['distance', 'angle', 'pitch', 'ratio', 'rel', 'limits', 'orientation', 'upVector'] as const;
const FORBIDDEN_ORIENTED_MATE_KEYS = ['distance', 'angle', 'pitch', 'ratio', 'rel', 'limits', 'flip'] as const;

/** Validate path mate options (`pathDistance`, `pathRatio`, `orientation`, `upVector`). */
export function validatePathOptions(kind: unknown, value: object): void {
  if (kind !== 'path') return;
  const o = value as Record<string, unknown>;
  const forbidden = FORBIDDEN_PATH_MATE_KEYS.find(key => Object.prototype.hasOwnProperty.call(o, key) && o[key] !== undefined);
  if (forbidden) throw refusal('VALUE', `A path mate cannot carry ${forbidden}; use pathDistance (mm), pathRatio (0..1), orientation, upVector, or flip.`);
  if (o.pathDistance !== undefined && o.pathDistance !== null && (typeof o.pathDistance !== 'number' || !Number.isFinite(o.pathDistance))) {
    throw refusal('VALUE', 'pathDistance must be a finite number in mm.');
  }
  if (o.pathRatio !== undefined && o.pathRatio !== null && (typeof o.pathRatio !== 'number' || !Number.isFinite(o.pathRatio))) {
    throw refusal('VALUE', 'pathRatio must be a finite number in [0, 1].');
  }
  if (o.pathDistance !== undefined && o.pathDistance !== null && o.pathRatio !== undefined && o.pathRatio !== null) {
    throw refusal('VALUE', 'Specify either pathDistance (mm) or pathRatio (0..1), not both.');
  }
  if (o.orientation !== undefined && !PATH_ORIENTATIONS.includes(o.orientation as PathOrientation)) {
    throw refusal('VALUE', 'Path orientation must be free, tangent, or up-locked.');
  }
  if (o.upVector !== undefined) {
    const u = o.upVector;
    if (!Array.isArray(u) || u.length !== 3 || !u.every(v => typeof v === 'number' && Number.isFinite(v)) || len(u as Vec3) <= 1e-9) {
      throw refusal('VALUE', 'upVector must be a non-zero finite 3D vector [x, y, z].');
    }
  }
}

/** Validate slot mate options (`pathDistance`, `pathRatio`, `flip`). */
export function validateSlotOptions(kind: unknown, value: object): void {
  if (kind !== 'slot') return;
  const o = value as Record<string, unknown>;
  const forbidden = FORBIDDEN_SLOT_MATE_KEYS.find(key => Object.prototype.hasOwnProperty.call(o, key) && o[key] !== undefined);
  if (forbidden) throw refusal('VALUE', `A slot mate cannot carry ${forbidden}; use pathDistance (mm), pathRatio (0..1), or flip.`);
  if (o.pathDistance !== undefined && o.pathDistance !== null && (typeof o.pathDistance !== 'number' || !Number.isFinite(o.pathDistance))) {
    throw refusal('VALUE', 'pathDistance must be a finite number in mm.');
  }
  if (o.pathRatio !== undefined && o.pathRatio !== null && (typeof o.pathRatio !== 'number' || !Number.isFinite(o.pathRatio))) {
    throw refusal('VALUE', 'pathRatio must be a finite number in [0, 1].');
  }
  if (o.pathDistance !== undefined && o.pathDistance !== null && o.pathRatio !== undefined && o.pathRatio !== null) {
    throw refusal('VALUE', 'Specify either pathDistance (mm) or pathRatio (0..1), not both.');
  }
}

/** The fixed connector joint has no distance, angle, limits or captured relative pose. Check raw fields before projection. */
export function validateFastenedOptions(kind: unknown, value: object): void {
  if (kind !== 'fastened') return;
  const forbidden = FORBIDDEN_PATH_MATE_KEYS.find(key => Object.prototype.hasOwnProperty.call(value, key));
  if (forbidden) throw refusal('VALUE', `A fastened mate cannot carry ${forbidden}; its two connector frames fix all six motions.`);
}

/** Ball mates hold connector origins only; mate-level direction/limit options cannot be applied silently. */
export function validateBallOptions(kind: unknown, value: object): void {
  if (kind !== 'ball') return;
  const forbidden = FORBIDDEN_ORIENTED_MATE_KEYS.find(key => Object.prototype.hasOwnProperty.call(value, key));
  if (forbidden) throw refusal('VALUE', `A ball mate cannot carry ${forbidden}; its connector origins coincide and all three turns remain free.`);
}

/** Universal holds origins together and a.Z perpendicular to b.X. Limits/alternate angles are not implemented. */
export function validateUniversalOptions(kind: unknown, value: object): void {
  if (kind !== 'universal') return;
  const forbidden = FORBIDDEN_ORIENTED_MATE_KEYS.find(key => Object.prototype.hasOwnProperty.call(value, key));
  if (forbidden) throw refusal('VALUE', `A universal mate cannot carry ${forbidden}; its connector origins coincide and a.Z stays perpendicular to b.X, leaving two turns.`);
}

/** Cylindrical aligns connector Z axes; rotation and travel along Z have no mate-level limits in this slice. */
export function validateCylindricalOptions(kind: unknown, value: object): void {
  if (kind !== 'cylindrical') return;
  const forbidden = FORBIDDEN_ORIENTED_MATE_KEYS.find(key => Object.prototype.hasOwnProperty.call(value, key));
  if (forbidden) throw refusal('VALUE', `A cylindrical mate cannot carry ${forbidden}; its connector Z axes align with one free turn and one free axial slide.`);
}

/** Validate boundary data and return an owned JSON value; no coercion or unknown fields. */
export function readConnector(value: unknown): Connector {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw refusal('CONNECTOR_INVALID', 'A connector is an object with point, offset, turn and flip.');
  const o = value as Record<string, unknown>;
  if (Object.keys(o).some(k => !KEYS.includes(k))) throw refusal('CONNECTOR_INVALID', 'Unknown connector field. Use point, offset, turn or flip.');
  if (o.point !== undefined && !POINTS.includes(o.point as string)) throw refusal('CONNECTOR_INVALID', 'Connector point is centre, start, mid, end or apex.');
  if (o.offset !== undefined && (!Array.isArray(o.offset) || o.offset.length !== 3 || ![0, 1, 2].every(k => typeof (o.offset as unknown[])[k] === 'number' && Number.isFinite((o.offset as number[])[k])))) throw refusal('CONNECTOR_INVALID', 'Connector offset is three finite numbers in mm.');
  if (o.turn !== undefined && (typeof o.turn !== 'number' || !Number.isFinite(o.turn))) throw refusal('CONNECTOR_INVALID', 'Connector turn is a finite number in degrees.');
  if (o.flip !== undefined && typeof o.flip !== 'boolean') throw refusal('CONNECTOR_INVALID', 'Connector flip is a boolean.');
  return { ...(o.point !== undefined ? { point: o.point as Connector['point'] } : {}), ...(o.offset !== undefined ? { offset: [...o.offset as Vec3] as Vec3 } : {}), ...(o.turn !== undefined ? { turn: o.turn as number } : {}), ...(o.flip !== undefined ? { flip: o.flip as boolean } : {}) };
}

/** Set or remove a connector, keeping the reference's persistent name and signature. */
export function withConnector(ref: MateRef, at: Connector | null): MateRef {
  const next = { ...ref };
  if (at === null) delete next.at; else next.at = readConnector(at);
  return next;
}

/** Part X projected into the normal plane (part Y if X is parallel). */
function across(z: Vec3): Vec3 {
  const p: Vec3 = Math.abs(z[0]) < 1 - 1e-12 ? [1, 0, 0] : [0, 1, 0];
  return unit(sub(p, scale(z, dot(p, z))));
}
function unavailable(point: string, kind: string): never { throw refusal('CONNECTOR_POINT', `Point ${point} is not available on ${kind}.`); }

/** Resolve a reference's frame. Missing centroids/spans are refused, never replaced by arbitrary points. */
export function connectorOf(face: MateFace, options: { at: Connector; name?: string }): ConnectorFrame {
  const { name = '' } = options, at = readConnector(options.at), point = at.point ?? (face.kind === 'line' || face.kind === 'curve' ? 'mid' : 'centre');
  let p: Vec3, z: Vec3, x: Vec3;
  switch (face.kind) {
    case 'plane':
      if (point !== 'centre') unavailable(point, face.kind);
      if (!face.centre && !/^(origin:|datum:)/.test(name)) throw refusal('CONNECTOR_UNAVAILABLE', 'This face has no computed area centre.');
      p = face.centre ?? face.point; z = unit(face.normal); x = across(z); break;
    case 'sphere':
      if (point !== 'centre') unavailable(point, face.kind);
      p = face.point; z = [0, 0, 1]; x = [1, 0, 0]; break;
    case 'cylinder': case 'cone': {
      z = unit(face.axis); x = across(z);
      if (point === 'apex' && face.kind === 'cone') { p = face.point; break; }
      if (!['centre', 'start', 'end'].includes(point)) unavailable(point, face.kind);
      if (!face.span && point === 'centre' && name.startsWith('datum:')) { p = face.point; break; }
      if (!face.span || !face.span.every(Number.isFinite)) throw refusal('CONNECTOR_UNAVAILABLE', 'This face has no computed axis span.');
      const t = point === 'start' ? face.span[0] : point === 'end' ? face.span[1] : (face.span[0] + face.span[1]) / 2;
      p = add(face.point, scale(z, t)); break;
    }
    case 'line':
      if (!['start', 'mid', 'end'].includes(point)) unavailable(point, face.kind);
      z = unit(face.axis); x = across(z);
      p = add(face.point, scale(z, point === 'start' ? 0 : point === 'end' ? face.length : face.length / 2)); break;
    case 'circle': {
      z = unit(face.axis); x = face.ends ? unit(sub(face.ends[0], face.point)) : across(z);
      if (point === 'centre') { p = face.point; break; }
      if (!['start', 'mid', 'end'].includes(point) || !face.ends) unavailable(point, face.kind);
      if (point === 'start') p = face.ends[0];
      else if (point === 'end') p = face.ends[1];
      else {
        const v = unit(sub(face.ends[1], face.point));
        let sweep = Math.atan2(dot(z, cross(x, v)), dot(x, v));
        if (sweep <= 0) sweep += 2 * Math.PI;
        p = add(face.point, scale(add(scale(x, Math.cos(sweep / 2)), scale(cross(z, x), Math.sin(sweep / 2))), face.radius));
      }
      break;
    }
    case 'curve': {
      if (!['start', 'mid', 'end'].includes(point)) unavailable(point, face.kind);
      const u = point === 'start' ? 0 : point === 'end' ? 1 : 0.5;
      const sample = evaluatePathAtRatio(face.segments, u, 'tangent');
      p = sample.point; z = sample.normal; x = sample.tangent;
      break;
    }
    case 'slot': {
      if (!['centre', 'start', 'mid', 'end'].includes(point)) unavailable(point, face.kind);
      const u = point === 'start' ? 0 : point === 'end' ? 1 : 0.5;
      const segs = face.slotKind === 'arc' && face.center && face.arcRadius !== undefined && face.sweep !== undefined
        ? [{ kind: 'arc' as const, center: face.center, axis: face.axis, radius: face.arcRadius, start: face.point, end: face.end, sweep: face.sweep }]
        : [{ kind: 'line' as const, start: face.point, end: face.end }];
      const sample = evaluatePathAtRatio(segs, u, 'up-locked', face.axis);
      p = sample.point; z = unit(face.axis); x = sample.tangent;
      break;
    }
  }
  if (at.flip) z = scale(z, -1);
  const angle = ((at.turn ?? 0) % 360) * Math.PI / 180;
  x = add(scale(x, Math.cos(angle)), scale(cross(z, x), Math.sin(angle)));
  const y = cross(z, x), offset = at.offset ?? [0, 0, 0];
  p = add(p, add(add(scale(x, offset[0]), scale(y, offset[1])), scale(z, offset[2])));
  if (![...p, ...z, ...x].every(Number.isFinite) || len(z) < 0.5 || len(x) < 0.5 || p.some(v => Math.abs(v) > 1e6)) throw refusal('CONNECTOR_INVALID', 'Connector frame must be finite and within the coordinate domain (1000000 mm).');
  return { kind: 'frame', point: p, normal: z, x };
}

/** Validate connector data in saved documents, including nested and pending parts. Geometry is resolved later. */
export function documentConnectorError(doc: unknown): string | null {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return null;
  const d = doc as Record<string, unknown>;
  for (const item of Array.isArray(d.mates) ? d.mates : []) {
    if (!item || typeof item !== 'object') continue;
    try {
      validateFastenedOptions(item.kind, item);
      validateBallOptions(item.kind, item);
      validateUniversalOptions(item.kind, item);
      validateCylindricalOptions(item.kind, item);
      validatePathOptions(item.kind, item);
      validateSlotOptions(item.kind, item);
      validateGearOptions(item.kind, item, true);
      validateRackPinionOptions(item.kind, item, true);
      validateScrewOptions(item.kind, item, true);
    } catch (e) { if (isRefusal(e)) return e.message; throw e; }
    for (const side of ['a', 'b']) {
      const ref = item[side];
      if (!ref || typeof ref !== 'object' || ref.at === undefined) continue;
      try {
        readConnector(ref.at);
        if (item.kind === 'cam' || item.kind === 'lock') throw refusal('CONNECTOR_KIND', 'A cam or lock mate cannot carry connectors.');
      } catch (e) { if (isRefusal(e)) return e.message; throw e; }
    }
  }
  const children = [...(Array.isArray(d.instances) ? d.instances : []), ...(d.pendingParts && typeof d.pendingParts === 'object' ? Object.values(d.pendingParts) : [])];
  for (const child of children) { const error = documentConnectorError(child?.doc); if (error) return error; }
  return null;
}

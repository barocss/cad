// Persisted structural FEA simulation study setup: material, fixed B-Rep faces, force loads,
// target safety factor, and active 3D viewport scalar field. Validation fails closed without coercion
// and stored study data never alters B-Rep geometry, history, or export authority.
import type { SimulationStudyDoc } from '../doc/types';
import { problem, type Problem } from './refusal';
import { isObj as record, isFiniteNum as finite } from '../util/guards';

const MATERIALS = new Set(['aluminum-6061', 'steel-a36', 'stainless-304', 'titanium-ti6al4v', 'abs']);
const DISPLAY_FIELDS = new Set(['vonMises', 'safetyFactor', 'displacement']);
const LOAD_DIRECTIONS = new Set(['normal', '+x', '-x', '+y', '-y', '+z', '-z']);
const PROTOCOLS = new Set(['mqtt', 'websocket', 'opcua']);
const STUDY_FIELDS = new Set([
  'version', 'material', 'fixedFaces', 'loads', 'gravity',
  'targetSafetyFactor', 'displayField', 'meshDivisions', 'telemetryBindings',
]);
const TARGET_FIELDS = new Set(['bodyKey', 'face', 'centroid', 'normal']);
const LOAD_FIELDS = new Set(['id', 'target', 'magnitudeN', 'direction']);
const TELEMETRY_FIELDS = new Set([
  'id', 'label', 'protocol', 'topic', 'unit', 'target',
  'minValue', 'maxValue', 'warningThreshold', 'criticalThreshold',
]);

export function defaultSimulationStudy(): SimulationStudyDoc {
  return {
    version: 1,
    material: 'aluminum-6061',
    fixedFaces: [],
    loads: [],
    gravity: false,
    targetSafetyFactor: 2.0,
    displayField: 'vonMises',
    meshDivisions: 10,
  };
}

function checkVec3(value: unknown, where: string): Problem[] {
  if (!Array.isArray(value) || value.length !== 3
    || !finite(value[0]) || !finite(value[1]) || !finite(value[2])) {
    return [problem('BAD_VALUE', `${where}: expected [x, y, z] of three finite numbers`)];
  }
  return [];
}

function checkFaceTarget(value: unknown, where: string): Problem[] {
  const bad = (reason: string) => [problem('BAD_VALUE', `${where}: ${reason}`)];
  if (!record(value)) return bad('face target must be an object');
  const extra = Object.keys(value).find(k => !TARGET_FIELDS.has(k));
  if (extra !== undefined) return bad(`unknown target field ${extra}`);
  if (typeof value.bodyKey !== 'string' || !value.bodyKey.trim()) return bad('bodyKey must be a non-empty string');
  if (typeof value.face !== 'string' || !value.face.trim()) return bad('face must be a non-empty persistent face name');
  if (value.centroid !== undefined) {
    const p = checkVec3(value.centroid, `${where}.centroid`);
    if (p.length) return p;
  }
  if (value.normal !== undefined) {
    const p = checkVec3(value.normal, `${where}.normal`);
    if (p.length) return p;
  }
  return [];
}

/** Validate a persisted `StudioDoc.simulation` study: empty when valid or absent, else first problem. */
export function checkSimulationStudy(value: unknown, where = 'simulation'): Problem[] {
  if (value === undefined) return [];
  const bad = (reason: string) => [problem('BAD_VALUE', `${where}: ${reason}`)];
  if (!record(value)) return bad('expected a simulation study object');
  const extra = Object.keys(value).find(k => !STUDY_FIELDS.has(k));
  if (extra !== undefined) return bad(`unknown field ${extra}`);
  if (value.version !== 1) return bad('version must be 1');
  if (typeof value.material !== 'string' || !MATERIALS.has(value.material)) {
    return bad('material must be a known FEA material id');
  }
  if (!Array.isArray(value.fixedFaces) || value.fixedFaces.length > 64) {
    return bad('fixedFaces must be an array of up to 64 face targets');
  }
  for (let i = 0; i < value.fixedFaces.length; i++) {
    const p = checkFaceTarget(value.fixedFaces[i], `${where}.fixedFaces[${i}]`);
    if (p.length) return p;
  }
  if (!Array.isArray(value.loads) || value.loads.length > 64) {
    return bad('loads must be an array of up to 64 force loads');
  }
  for (let i = 0; i < value.loads.length; i++) {
    const item = value.loads[i];
    const at = `${where}.loads[${i}]`;
    if (!record(item)) return [problem('BAD_VALUE', `${at}: expected a force load object`)];
    const extraLoad = Object.keys(item).find(k => !LOAD_FIELDS.has(k));
    if (extraLoad !== undefined) return [problem('BAD_VALUE', `${at}: unknown load field ${extraLoad}`)];
    if (typeof item.id !== 'string' || !item.id.trim()) return [problem('BAD_VALUE', `${at}.id: non-empty string required`)];
    const tp = checkFaceTarget(item.target, `${at}.target`);
    if (tp.length) return tp;
    if (!finite(item.magnitudeN) || item.magnitudeN <= 0) {
      return [problem('BAD_VALUE', `${at}.magnitudeN: must be a positive finite number (N)`)];
    }
    if (typeof item.direction !== 'string' || !LOAD_DIRECTIONS.has(item.direction)) {
      return [problem('BAD_VALUE', `${at}.direction: must be normal, +x, -x, +y, -y, +z, or -z`)];
    }
  }
  if (value.gravity !== undefined && typeof value.gravity !== 'boolean') {
    return bad('gravity must be a boolean');
  }
  if (value.targetSafetyFactor !== undefined && (!finite(value.targetSafetyFactor) || value.targetSafetyFactor <= 0)) {
    return bad('targetSafetyFactor must be a positive finite number');
  }
  if (value.displayField !== undefined && (typeof value.displayField !== 'string' || !DISPLAY_FIELDS.has(value.displayField))) {
    return bad('displayField must be vonMises, safetyFactor, or displacement');
  }
  if (value.meshDivisions !== undefined && (!Number.isInteger(value.meshDivisions) || (value.meshDivisions as number) < 4 || (value.meshDivisions as number) > 24)) {
    return bad('meshDivisions must be an integer between 4 and 24');
  }
  if (value.telemetryBindings !== undefined) {
    if (!Array.isArray(value.telemetryBindings) || value.telemetryBindings.length > 64) {
      return bad('telemetryBindings must be an array of up to 64 sensor bindings');
    }
    for (let i = 0; i < value.telemetryBindings.length; i++) {
      const item = value.telemetryBindings[i];
      const at = `${where}.telemetryBindings[${i}]`;
      if (!record(item)) return [problem('BAD_VALUE', `${at}: expected a telemetry binding object`)];
      const extraField = Object.keys(item).find(k => !TELEMETRY_FIELDS.has(k));
      if (extraField !== undefined) return [problem('BAD_VALUE', `${at}: unknown field ${extraField}`)];
      if (typeof item.id !== 'string' || !item.id.trim()) return [problem('BAD_VALUE', `${at}.id: non-empty string required`)];
      if (typeof item.label !== 'string' || !item.label.trim()) return [problem('BAD_VALUE', `${at}.label: non-empty string required`)];
      if (typeof item.protocol !== 'string' || !PROTOCOLS.has(item.protocol)) return [problem('BAD_VALUE', `${at}.protocol: must be mqtt, websocket, or opcua`)];
      if (typeof item.topic !== 'string' || !item.topic.trim()) return [problem('BAD_VALUE', `${at}.topic: non-empty string required`)];
      if (typeof item.unit !== 'string' || !item.unit.trim()) return [problem('BAD_VALUE', `${at}.unit: non-empty string required`)];
      const tp = checkFaceTarget(item.target, `${at}.target`);
      if (tp.length) return tp;
      if (!finite(item.minValue) || !finite(item.maxValue) || item.maxValue <= item.minValue) {
        return [problem('BAD_VALUE', `${at}: maxValue must be greater than minValue`)];
      }
      if (item.warningThreshold !== undefined && !finite(item.warningThreshold)) {
        return [problem('BAD_VALUE', `${at}.warningThreshold: finite number required`)];
      }
      if (item.criticalThreshold !== undefined && !finite(item.criticalThreshold)) {
        return [problem('BAD_VALUE', `${at}.criticalThreshold: finite number required`)];
      }
    }
  }
  return [];
}

export function checkDocumentSimulation(raw: Record<string, unknown>): Problem[] {
  return checkSimulationStudy(raw.simulation);
}

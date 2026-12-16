import { readSurfaceColours } from './step-colours.js';
import {
  extractStepSchema,
  readFlatnessPmiFromData,
  readSemanticPmiFromData,
  verifyAp242FlatnessPmiBindings,
  verifyAp242SemanticPmiBindings,
  type Ap242FlatnessVerificationResult,
  type Ap242SemanticPmiVerificationResult,
  type ExpectedFlatnessPmiBinding,
  type ExpectedSemanticPmiVerification,
  type StepFlatnessPmiRecord,
  type StepPmiInspectionReport,
  type StepSemanticPmiReport,
} from './step-pmi.js';
import {
  readNamedCoordinateSystemsFromData,
  type StepNamedCoordinateSystemReport,
} from './step-ucs.js';
import { assertBoundaryBindings } from '../brep/brep-boundary-binding-internal.js';
import { healBrep, type HealBrepOptions, type HealBrepResult } from '../brep/brep-heal.js';
// STEP (ISO 10303-21) import of B-rep solids into the shared B-rep, where every face is a bounded
// NURBS patch without seams and every edge has two vertices.
//
//   surfaces   PLANE; CYLINDRICAL, CONICAL, SPHERICAL and TOROIDAL_SURFACE as exact rational patches of
//              revolution over the face's extent (the profile — line or arc — turned through the face's
//              angles); B-spline surfaces (rational or not) as they are; SURFACE_OF_LINEAR_EXTRUSION
//              (σ = C(u) + v·V) and SURFACE_OF_REVOLUTION (C(v) turned u about the axis, C in a plane
//              through it) of a B-spline curve or a conic, as exact patches over the face's extent
//   curves     LINE; CIRCLE and ELLIPSE as rational quadratic arcs; B-spline curves; SURFACE_CURVE,
//              SEAM_CURVE and TRIMMED_CURVE by their 3D curve
//   seams      a face going once round its axis (a cylinder's wall bounded by two circles and a seam
//              edge used twice) is cut in two at the opposite angle: the circles are split there (and
//              so in their other faces' loops too), and the halves meet along a new edge
//   closed     an edge starting and ending at one vertex is split in two
//
// A face once round with holes is cut where no hole is. Other entities (general offsets, vertex loops,
// holes across a seam) are refused by name.
import { BrepError, buildBrep, checkBrep, mergeBreps, type AnalyticSurfaceDescriptor, type Brep } from '../brep/brep-core.js';
import { kernelRefusal, type KernelDiagnostic } from '../core/barocss-error.js';
import { transformBrep } from '../brep/brep-transform.js';
import { analyticCone, analyticCylinder, analyticPlane, analyticSphere, analyticTorus } from '../brep/analytic-descriptor.js';
import { facetBrepFromTriangles, facetBrepsFromTriangles } from '../mesh/facet-brep.js';
import { reportStageProgress, throwIfCancelled, withOperationCancel, type CadAbortSignal, type CadOperationProgress } from '../core/cancel.js';
import { withCavities } from '../brep/brep-glue.js';
import { brepMassProperties } from '../brep/solid-mass.js';
import { classifyPointInFacets } from '../mesh/facet-bvh.js';
import { isMeshBrepError } from '../mesh/mesh-brep.js';
import { curveDomain, evaluateCurve, surfaceEvaluator, validateCurve, validateSurface } from '../core/math.js';
import { closestPointOnSurface, surfaceSeedGrid } from '../nurbs/surfaces/surface-closest.js';
import { CadNurbsLimits } from '../numeric-policy.js';
import { add, cross, dot, len, scale, sub, unit } from '../core/vec3.js';
import type { Curve, Point, Surface } from '../types.js';
import { SectionRationalContext, type SectionRational } from '../section-rational-internal.js';
import { checkOffsetBoundary, checkOffsetSourceEndpoints, checkSphereOffsetPatch, type ConeOffsetSupport, type OffsetSupport, type TorusOffsetSupport } from './step-offset-internal.js';
import { buildNurbsOffsetSurface, checkNurbsOffsetBoundary, type NurbsOffsetSurfaceResult } from './step-nurbs-offset-internal.js';
import { periodicCoords, periodicGapsOf, resolveCircularGap, trySplitPeriodicFace, validateVertexLoopOnSurface } from './step-periodic-internal.js';
import { buildStepBrepCheckDiagnostic, extractFailingEdgeIndices, verifyStepCavityShells } from './step-cavity-internal.js';
import { composeStepPlacement, hasStepAssemblyStructure, resolveStepAssemblyGraph, STEP_IDENTITY_PLACEMENT, type StepPlacement, type StepFrameLike } from './step-assembly-graph-internal.js';
import { chooseSplitParameter, rankSplitCandidates, splitClosedBipolarSurface, splitSurfaceAtParameterExact, surfaceIsoCurveExact, trimCurveDomainExact } from './step-nurbs-split.js';

// ---- Part 21 -----------------------------------------------------------------------------------------
const DERIVED = Object.freeze({ derived: true } as const);
type Value = number | string | { ref: number } | { enum: string } | null | typeof DERIVED | Value[] | { type: string; args: Value[] };
interface Entity { type: string; args: Value[]; parts?: { type: string; args: Value[] }[]; zeroOffsetDistance?: true }
const refuse = (detail: string): never => { throw new BrepError('INPUT', 'STEP: ' + detail); };
export type { Value as StepValue, Entity as StepEntity };
export { refuse as stepRefuse };

/** Whether a character is white space as /\s/ has it. */
function space(s: string, i: number): boolean {
  const c = s.charCodeAt(i);
  return c === 32 || (c >= 9 && c <= 13) || (c > 127 && (c === 0xa0 || /\s/.test(s[i])));
}
/** First DATA section, with real comments replaced by whitespace and all quoted bytes retained. */
function dataSection(source: string, singleSection: boolean): string {
  let clean = source;
  const srcLen = source.length;
  if (source.indexOf('/*') >= 0) {
    const chunks: string[] = [];
    let start = 0, quoted = false;
    for (let i = 0; i < srcLen; i++) {
      const ch = source.charCodeAt(i);
      if (ch === 39) { // '\''
        if (quoted && i + 1 < srcLen && source.charCodeAt(i + 1) === 39) { i++; continue; }
        quoted = !quoted;
      } else if (!quoted && ch === 47 && i + 1 < srcLen && source.charCodeAt(i + 1) === 42) { // '/*'
        const end = source.indexOf('*/', i + 2);
        if (end < 0) refuse('unterminated comment');
        chunks.push(source.slice(start, i), ' ');
        i = end + 1; start = end + 2;
      }
    }
    if (quoted) refuse('unterminated string');
    if (chunks.length) clean = chunks.join('') + source.slice(start);
  }
  const cleanLen = clean.length;
  // Scan statements only through the tiny HEADER section to find DATA;
  let statement = 0, dataStart = -1;
  for (let i = 0; i < cleanLen; i++) {
    const ch = clean.charCodeAt(i);
    if (ch === 39) { // '\''
      let closed = false;
      for (i++; i < cleanLen; i++) {
        if (clean.charCodeAt(i) !== 39) continue;
        if (i + 1 < cleanLen && clean.charCodeAt(i + 1) === 39) { i++; continue; }
        closed = true; break;
      }
      if (!closed) refuse('unterminated string');
    } else if (ch === 59) { // ';'
      let a = statement, b = i;
      while (a < b && space(clean, a)) a++;
      while (b > a && space(clean, b - 1)) b--;
      if (b - a === 4 && clean.charCodeAt(a) === 68 && clean.slice(a, b) === 'DATA') {
        dataStart = i + 1;
        statement = dataStart;
        break;
      }
      statement = i + 1;
    }
  }
  if (dataStart < 0) return refuse('no DATA section');
  // Fast path: locate the unique ENDSEC; via native C++ indexOf when no ENDSEC appears earlier in DATA.
  const firstEnd = clean.indexOf('ENDSEC', dataStart);
  if (firstEnd >= 0 && clean.indexOf('ENDSEC', firstEnd + 6) < 0) {
    let semi = firstEnd + 6;
    while (semi < cleanLen && space(clean, semi)) semi++;
    if (semi < cleanLen && clean.charCodeAt(semi) === 59) {
      // Find the ';' immediately before ENDSEC (or dataStart if empty DATA section).
      let prev = firstEnd - 1;
      while (prev >= dataStart && space(clean, prev)) prev--;
      if (prev < dataStart || clean.charCodeAt(prev) === 59) {
        const endStmt = prev < dataStart ? dataStart : prev + 1;
        if (singleSection && clean.slice(semi + 1).trim() !== 'END-ISO-10303-21;') refuse('expected one DATA section');
        return clean.slice(dataStart, endStmt);
      }
    }
  }
  // Fallback: multiple ENDSEC occurrences (e.g. quoted text or multi-section file) — exact quote-aware scan.
  for (let i = dataStart; i < cleanLen; i++) {
    const ch = clean.charCodeAt(i);
    if (ch === 39) {
      let closed = false;
      for (i++; i < cleanLen; i++) {
        if (clean.charCodeAt(i) !== 39) continue;
        if (i + 1 < cleanLen && clean.charCodeAt(i + 1) === 39) { i++; continue; }
        closed = true; break;
      }
      if (!closed) refuse('unterminated string');
    } else if (ch === 59) {
      let a = statement, b = i;
      while (a < b && space(clean, a)) a++;
      while (b > a && space(clean, b - 1)) b--;
      if (b - a === 6 && clean.charCodeAt(a) === 69 && clean.slice(a, b) === 'ENDSEC') {
        if (singleSection && clean.slice(i + 1).trim() !== 'END-ISO-10303-21;') refuse('expected one DATA section');
        return clean.slice(dataStart, statement);
      }
      statement = i + 1;
    }
  }
  return refuse('no DATA section');
}
/** Decode the ASCII writer profile once. An unsupported directive keeps the full string opaque. */
function decodeStepText(value: string): string {
  if (!value.includes('\\') || /[^\x20-\x7e]/.test(value)) return value;
  const parts: string[] = [];
  let cursor = 0;
  for (let slash = value.indexOf('\\'); slash >= 0; slash = value.indexOf('\\', cursor)) {
    parts.push(value.slice(cursor, slash));
    if (value[slash + 1] === '\\') {
      parts.push('\\');
      cursor = slash + 2;
      continue;
    }
    if (!value.startsWith('\\X4\\', slash)) return value;
    const start = slash + 4, end = value.indexOf('\\X0\\', start);
    if (end <= start || (end - start) % 8) return value;
    for (let i = start; i < end; i += 8) {
      const unit = value.slice(i, i + 8);
      if (!/^[0-9A-F]{8}$/.test(unit)) return value;
      const scalar = Number.parseInt(unit, 16);
      if (scalar < 0xa0 || scalar > 0x10ffff || (scalar >= 0xd800 && scalar <= 0xdfff)) return value;
      parts.push(String.fromCodePoint(scalar));
    }
    cursor = end + 4;
  }
  parts.push(value.slice(cursor));
  return parts.join('');
}
/** Called only on one scalar NUM token: an exponent cannot make a nonzero mantissa zero. */
function zeroMantissa(token: string): boolean {
  for (let i = 0; i < token.length && token[i] !== 'e' && token[i] !== 'E'; i++) {
    const c = token[i]; if (c !== '0' && c !== '+' && c !== '-' && c !== '.') return false;
  }
  return true;
}
/** The DATA section's instances: simple ones and complex ones (as their partial entities). */
export function parseStepData(source: string, strictRecords = false): Map<number, Entity> { return parseData(source, strictRecords); }
function parseData(source: string, strictRecords = false): Map<number, Entity> {
  const s = dataSection(source, strictRecords), out = new Map<number, Entity>();
  const sLen = s.length;
  const zeroOffsetArgs = new WeakSet<Value[]>();
  let i = 0;
  const isWsCode = (c: number) => c <= 32 || c > 127;
  const ws = () => {
    while (i < sLen) {
      const c = s.charCodeAt(i);
      if (c === 32 || (c >= 9 && c <= 13)) { i++; continue; }
      if (c > 127 && (c === 0xa0 || /\s/.test(s[i]))) { i++; continue; }
      break;
    }
  };
  const readDigits = (): number => {
    const start = i;
    let n = 0;
    while (i < sLen) {
      const d = s.charCodeAt(i) - 48;
      if (d < 0 || d > 9) break;
      n = n * 10 + d;
      i++;
    }
    if (i === start) return -1;
    return i - start <= 15 ? n : Number(s.slice(start, i));
  };
  const readWord = (): string | null => {
    if (i >= sLen) return null;
    const c0 = s.charCodeAt(i);
    if (!((c0 >= 65 && c0 <= 90) || c0 === 95)) return null;
    const start = i++;
    while (i < sLen) {
      const c = s.charCodeAt(i);
      if ((c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95) i++;
      else break;
    }
    return s.slice(start, i);
  };
  const enumCache = new Map<string, { readonly enum: string }>();
  const readNumber = (): number | undefined => {
    const start = i;
    let p = i;
    let neg = false;
    if (p < sLen) {
      const c0 = s.charCodeAt(p);
      if (c0 === 45) { neg = true; p++; }
      else if (c0 === 43) p++;
    }
    let hasDigits = false, intVal = 0, intDigits = 0;
    while (p < sLen) {
      const c = s.charCodeAt(p);
      if (c >= 48 && c <= 57) {
        hasDigits = true;
        intVal = intVal * 10 + (c - 48);
        intDigits++;
        p++;
      } else break;
    }
    let isFloat = false;
    if (p < sLen && s.charCodeAt(p) === 46) {
      p++;
      const fracStart = p;
      while (p < sLen) {
        const c = s.charCodeAt(p);
        if (c >= 48 && c <= 57) { hasDigits = true; p++; }
        else break;
      }
      if (p > fracStart) isFloat = true;
    }
    if (!hasDigits) return undefined;
    if (p < sLen && (s.charCodeAt(p) === 101 || s.charCodeAt(p) === 69)) {
      let ep = p + 1;
      if (ep < sLen && (s.charCodeAt(ep) === 43 || s.charCodeAt(ep) === 45)) ep++;
      const edStart = ep;
      while (ep < sLen) {
        const c = s.charCodeAt(ep);
        if (c >= 48 && c <= 57) ep++;
        else break;
      }
      if (ep > edStart) { p = ep; isFloat = true; }
    }
    i = p;
    if (!isFloat && intDigits > 0 && intDigits <= 15) return neg ? (intVal === 0 ? -0 : -intVal) : intVal;
    return Number(s.slice(start, p));
  };
  const MAX_STEP_VALUE_DEPTH = 128;
  const value = (offsetArgs = false, depth = 0): Value => {
    if (depth > MAX_STEP_VALUE_DEPTH) refuse(`nesting depth exceeds ${MAX_STEP_VALUE_DEPTH}`);
    if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
    const ch = s.charCodeAt(i);
    if (ch === 40) { // '('
      i++; const list: Value[] = [];
      if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
      if (s.charCodeAt(i) === 41) { i++; return list; }
      for (;;) {
        if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
        const start = i, item = value(false, depth + 1);
        if (offsetArgs && list.length === 2 && typeof item === 'number' && zeroMantissa(s.slice(start, i))) zeroOffsetArgs.add(list);
        list.push(item);
        if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
        const sep = s.charCodeAt(i);
        if (sep === 44) { i++; continue; } // ','
        if (sep === 41) { i++; return list; } // ')'
        refuse(`bad list near ${s.slice(i, i + 20)}`);
      }
    }
    if (ch === 39) { // '\''
      i++;
      if (i < sLen && s.charCodeAt(i) === 39 && (i + 1 >= sLen || s.charCodeAt(i + 1) !== 39)) {
        i++; return '';
      }
      const q0 = s.indexOf("'", i);
      if (q0 < 0) refuse('unterminated string');
      if (q0 + 1 >= sLen || s.charCodeAt(q0 + 1) !== 39) {
        const raw = s.slice(i, q0);
        i = q0 + 1;
        return decodeStepText(raw);
      }
      // A doubled quote is one quote; decode backslashes and Unicode in one pass.
      let t = s.slice(i, q0) + "'";
      i = q0 + 2;
      for (;;) {
        const q = s.indexOf("'", i);
        if (q < 0) refuse('unterminated string');
        t += s.slice(i, q);
        if (q + 1 < sLen && s.charCodeAt(q + 1) === 39) { t += "'"; i = q + 2; continue; }
        i = q + 1;
        return decodeStepText(t);
      }
    }
    if (ch === 35) { // '#'
      i++;
      const refNum = readDigits();
      if (refNum < 0) return refuse('bad instance reference');
      return { ref: refNum };
    }
    if (ch === 46) { // '.' (could be .ENUM. or .123 number)
      let p = i + 1;
      const eStart = p;
      while (p < sLen) {
        const c = s.charCodeAt(p);
        if ((c >= 65 && c <= 90) || (c >= 48 && c <= 57) || c === 95) p++;
        else break;
      }
      if (p > eStart && p < sLen && s.charCodeAt(p) === 46) {
        const label = s.slice(eStart, p);
        i = p + 1;
        let cached = enumCache.get(label);
        if (!cached) { cached = { enum: label }; enumCache.set(label, cached); }
        return cached;
      }
      const num = readNumber();
      if (num !== undefined) return num;
      return refuse('bad enumeration');
    }
    if (ch === 36) { i++; return null; } // '$'
    if (ch === 42) { i++; return DERIVED; } // '*'
    const num = readNumber();
    if (num !== undefined) return num;
    const word = readWord();
    if (word !== null) { if (i < sLen && isWsCode(s.charCodeAt(i))) ws(); const args = value(false, depth + 1); return { type: word, args: args as Value[] }; } // a typed parameter (LENGTH_MEASURE(…))
    return refuse(`unexpected ${s.slice(i, i + 20)}`);
  };
  const tryFastVec3 = (): Value[] | null => {
    const saved = i;
    if (i + 5 < sLen
      && s.charCodeAt(i) === 40 && s.charCodeAt(i + 1) === 39 && s.charCodeAt(i + 2) === 39
      && s.charCodeAt(i + 3) === 44 && s.charCodeAt(i + 4) === 40) {
      i += 5;
      const x = readNumber();
      if (x !== undefined && s.charCodeAt(i) === 44) {
        i++;
        const y = readNumber();
        if (y !== undefined && s.charCodeAt(i) === 44) {
          i++;
          const z = readNumber();
          if (z !== undefined && s.charCodeAt(i) === 41 && s.charCodeAt(i + 1) === 41) {
            i += 2;
            return ['', [x, y, z]];
          }
        }
      }
    }
    i = saved;
    return null;
  };
  let parsedEntities = 0;
  while (i < sLen) {
    if ((parsedEntities++ & 255) === 0) {
      throwIfCancelled();
      reportStageProgress('Parsing STEP', i, Math.max(1, sLen));
    }
    if (isWsCode(s.charCodeAt(i))) ws();
    if (i >= sLen) break;
    if (s.charCodeAt(i) !== 35) refuse(`expected an instance near ${s.slice(i, i + 30)}`);
    const headStart = i++;
    const entId = readDigits();
    if (entId < 0) refuse(`expected an instance near ${s.slice(headStart, headStart + 30)}`);
    if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
    if (s.charCodeAt(i) !== 61) refuse(`expected an instance near ${s.slice(headStart, headStart + 30)}`);
    i++;
    if (strictRecords && out.has(entId)) refuse('duplicate instance number');
    if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
    if (s.charCodeAt(i) === 40) { // '('
      i++; const parts: { type: string; args: Value[] }[] = [];
      for (;;) {
        if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
        if (s.charCodeAt(i) === 41) { i++; break; }
        const w = readWord(); if (w === null) refuse('bad complex instance');
        parts.push({ type: w!, args: value() as Value[] });
      }
      out.set(entId, { type: 'COMPLEX', args: [], parts });
    } else {
      const w = readWord(); if (w === null) refuse('expected an entity name');
      if (w === 'CARTESIAN_POINT' || w === 'DIRECTION') {
        const fast = tryFastVec3();
        if (fast !== null) {
          out.set(entId, { type: w, args: fast });
          if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
          if (s.charCodeAt(i) === 59) i++;
          else if (strictRecords) refuse('expected an instance terminator');
          continue;
        }
      }
      const args = value(w === 'OFFSET_SURFACE') as Value[];
      out.set(entId, { type: w!, args, ...(zeroOffsetArgs.has(args) ? { zeroOffsetDistance: true as const } : {}) });
    }
    if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
    if (s.charCodeAt(i) === 59) i++; // ';'
    else if (strictRecords) refuse('expected an instance terminator');
  }
  return out;
}

const recipeMetadata = new Set([
  'APPLICATION_CONTEXT', 'APPLICATION_PROTOCOL_DEFINITION', 'PRODUCT_CONTEXT', 'PRODUCT',
  'PRODUCT_RELATED_PRODUCT_CATEGORY', 'PRODUCT_DEFINITION_FORMATION', 'PRODUCT_DEFINITION_CONTEXT',
  'PRODUCT_DEFINITION', 'PRODUCT_DEFINITION_SHAPE', 'SHAPE_DEFINITION_REPRESENTATION',
  'DERIVED_UNIT_ELEMENT', 'DERIVED_UNIT', 'MEASURE_REPRESENTATION_ITEM', 'REPRESENTATION',
  'PROPERTY_DEFINITION', 'PROPERTY_DEFINITION_REPRESENTATION', 'CARTESIAN_POINT',
]);

type RecipeLengthUnit = 'cm' | 'in';
const recipeReference = (value: Value | undefined) => value && typeof value === 'object' && 'ref' in value ? value.ref : undefined;
const recipeEnum = (value: Value | undefined, label: string) =>
  value != null && typeof value === 'object' && 'enum' in value && value.enum === label;

function recipeSiLengthUnit(entity: Entity | undefined, prefix: 'CENTI' | 'MILLI'): boolean {
  const parts = entity?.parts;
  if (parts?.length !== 3) return false;
  const [length, named, si] = parts;
  return length.type === 'LENGTH_UNIT' && length.args.length === 0
    && named.type === 'NAMED_UNIT' && named.args.length === 1 && named.args[0] === DERIVED
    && si.type === 'SI_UNIT' && si.args.length === 2 && recipeEnum(si.args[0], prefix) && recipeEnum(si.args[1], 'METRE');
}

function inchRecipeUnit(data: Map<number, Entity>, unit: Entity | undefined) {
  const parts = unit?.parts;
  if (parts?.length !== 3) return refuse('expected an INCH conversion-based length unit');
  const [conversion, length, named] = parts;
  if (conversion.type !== 'CONVERSION_BASED_UNIT' || conversion.args.length !== 2 || conversion.args[0] !== 'INCH'
    || length.type !== 'LENGTH_UNIT' || length.args.length !== 0 || named.type !== 'NAMED_UNIT' || named.args.length !== 1)
    return refuse('expected an INCH conversion-based length unit');
  const measureId = recipeReference(conversion.args[1]) ?? -1, dimensionId = recipeReference(named.args[0]) ?? -1;
  const measure = data.get(measureId), dimensions = data.get(dimensionId);
  const dimensionArgs = dimensions?.args;
  if (dimensions?.type !== 'DIMENSIONAL_EXPONENTS' || dimensionArgs?.length !== 7
    || dimensionArgs.some((value, index) => value !== (index === 0 ? 1 : 0)))
    return refuse('INCH must have length dimensions');
  const value = measure?.args[0], basisId = recipeReference(measure?.args[1]) ?? -1, basis = data.get(basisId);
  if (measure?.type !== 'LENGTH_MEASURE_WITH_UNIT' || measure.args.length !== 2 || !value || typeof value !== 'object'
    || !('type' in value) || value.type !== 'LENGTH_MEASURE' || value.args.length !== 1 || value.args[0] !== 25.4
    || !basis || !recipeSiLengthUnit(basis, 'MILLI')) return refuse('INCH must use a 25.4 millimetre conversion measure');
  return { millimetreUnit: basis, auxiliary: new Set([measureId, dimensionId, basisId]) };
}

function recipeRecordsInMillimetres(data: Map<number, Entity>, contextValue: Value, from: RecipeLengthUnit) {
  const context = data.get(recipeReference(contextValue) ?? -1);
  const sets = context?.parts?.filter(part => part.type === 'GLOBAL_UNIT_ASSIGNED_CONTEXT');
  const units = sets?.length === 1 ? sets[0].args[0] : undefined;
  if (!Array.isArray(units)) return refuse('expected an active STEP unit context');
  const lengths = units.map(recipeReference).filter((id): id is number => id !== undefined
    && !!data.get(id)?.parts?.some(part => part.type === 'LENGTH_UNIT'));
  if (lengths.length !== 1) return refuse('expected one active STEP length unit');
  const id = lengths[0], unit = data.get(id);
  let canonicalUnit: Entity, auxiliary = new Set<number>();
  if (from === 'cm') {
    if (!unit || !recipeSiLengthUnit(unit, 'CENTI')) return refuse('expected the active SI centimetre length unit');
    canonicalUnit = { ...unit, parts: unit.parts?.map(part => part.type === 'SI_UNIT'
      ? { ...part, args: [{ enum: 'MILLI' }, part.args[1]] } : part) };
  } else {
    const conversion = inchRecipeUnit(data, unit);
    canonicalUnit = conversion.millimetreUnit;
    auxiliary = conversion.auxiliary;
  }
  const factor = from === 'cm' ? 10 : 25.4, sourceLengths = new Map<number, number>();
  const mm = (value: Value) => {
    if (typeof value !== 'number' || !Number.isFinite(value * factor)) return refuse('invalid STEP length');
    const converted = value * factor, prior = sourceLengths.get(converted);
    if (prior !== undefined && prior !== value) return refuse('distinct STEP lengths collapse in millimetres');
    sourceLengths.set(converted, value);
    return converted;
  };
  const record = (number: number, entity: Entity): Entity => {
    if (number === id) return canonicalUnit;
    const args = entity.args.slice();
    if (entity.type === 'CARTESIAN_POINT') {
      if (!Array.isArray(args[1]) || args[1].length !== 3) return refuse('expected a three-dimensional STEP point');
      args[1] = args[1].map(mm);
    } else if (entity.type === 'VECTOR') args[2] = mm(args[2]);
    else if (entity.type === 'UNCERTAINTY_MEASURE_WITH_UNIT') {
      const measure = args[0];
      if (recipeReference(args[1]) !== id || !measure || typeof measure !== 'object' || !('type' in measure)
        || measure.type !== 'LENGTH_MEASURE' || measure.args.length !== 1) return refuse('expected an uncertainty in the active length unit');
      args[0] = { ...measure, args: [mm(measure.args[0])] };
    } else return entity;
    return { ...entity, args };
  };
  return { record, auxiliary };
}

/** @internal Compare the submitted writer-profile geometry before import normalizes it. */
export function stepGeometryRecipeKey(source: string, normalize?: RecipeLengthUnit): string {
  const data = parseData(source, true);
  const representations = [...data].filter(([, entity]) => entity.type === 'ADVANCED_BREP_SHAPE_REPRESENTATION');
  if (representations.length !== 1) return refuse('expected one advanced B-rep representation');
  const root = representations[0][0];
  const definitions = [...data.values()].filter(entity => entity.type === 'SHAPE_DEFINITION_REPRESENTATION');
  const represented = definitions[0]?.args[1];
  if (definitions.length !== 1 || !represented || typeof represented !== 'object' || !('ref' in represented) || represented.ref !== root)
    return refuse('expected one product shape linked to the B-rep representation');
  const normalized = normalize ? recipeRecordsInMillimetres(data, representations[0][1].args[2], normalize) : undefined;

  // Preserve reference sharing and every geometric argument. Record numbers and descriptive strings can change.
  const ids = new Map<number, number>(), records: unknown[] = [];
  const valueKey = (value: Value): unknown => {
    if (typeof value === 'string') return '';
    if (typeof value === 'number' && !Number.isFinite(value)) return refuse('non-finite recipe coordinate');
    if (Array.isArray(value)) return value.map(valueKey);
    if (value && typeof value === 'object') {
      if ('ref' in value) return { ref: visit(value.ref) };
      if ('type' in value) return { type: value.type, args: value.args.map(valueKey) };
    }
    return value;
  };
  function visit(id: number): number {
    const previous = ids.get(id);
    if (previous !== undefined) return previous;
    const raw = data.get(id);
    if (!raw) return refuse('missing recipe geometry instance');
    const entity = normalized?.record(id, raw) ?? raw;
    const ordinal = ids.size;
    ids.set(id, ordinal);
    records[ordinal] = [entity.type, entity.args.map(valueKey), entity.parts?.map(part => [part.type, part.args.map(valueKey)])];
    return ordinal;
  }
  visit(root);
  for (const [id, entity] of data) {
    if (!ids.has(id) && !normalized?.auxiliary.has(id) && !recipeMetadata.has(entity.type)) refuse('extra geometry or units outside the recipe representation');
  }
  return JSON.stringify(records);
}
const MAX_STEP_BSPLINE_KNOTS = 200_000;
const expand = (
  values: readonly number[],
  mults: readonly number[],
  degree: number,
  cpCount: number,
): number[] => {
  if (!Number.isInteger(degree) || degree < 1 || cpCount < degree + 1) {
    refuse(`B-spline degree (${degree}) and control point count (${cpCount}) are invalid`);
  }
  if (values.length === 0 || values.length !== mults.length) {
    refuse(`B-spline knot values (${values.length}) and multiplicities (${mults.length}) must have matching non-empty lengths`);
  }
  const expectedTotal = cpCount + degree + 1;
  if (!Number.isSafeInteger(expectedTotal) || expectedTotal > MAX_STEP_BSPLINE_KNOTS) {
    refuse(`B-spline knot count (${expectedTotal}) exceeds maximum safe limit (${MAX_STEP_BSPLINE_KNOTS})`);
  }
  let total = 0;
  for (let k = 0; k < mults.length; k++) {
    const m = mults[k];
    if (!Number.isInteger(m) || m < 1 || m > expectedTotal) {
      refuse(`B-spline knot multiplicity ${m} at index ${k} must be an integer in [1, ${expectedTotal}]`);
    }
    total += m;
    if (total > expectedTotal) {
      refuse(`B-spline knot multiplicity sum exceeds expected knot count (${expectedTotal})`);
    }
  }
  if (total !== expectedTotal) {
    refuse(`B-spline knot multiplicity sum (${total}) does not match controlPoints + degree + 1 (${expectedTotal})`);
  }
  const out = new Array<number>(total);
  let pos = 0;
  for (let k = 0; k < values.length; k++) {
    const v = values[k];
    const m = mults[k];
    for (let j = 0; j < m; j++) out[pos++] = v;
  }
  return out;
};
const TAU = 2 * Math.PI;
const wrap = (a: number) => ((a % TAU) + TAU) % TAU;
/** Deduplicate periodic angles in `[0, 2π)` with angular tolerance so sub-`1e-7` rad wrap-around seam slivers merge cleanly. */
function dedupPeriodicAngles(rawAngles: readonly number[], tol = 1e-7): number[] {
  const sorted = rawAngles.map(wrap).sort((a, b) => a - b);
  const merged: number[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const a = sorted[i];
    if (merged.length === 0 || a - merged[merged.length - 1] > tol) merged.push(a);
  }
  if (merged.length > 1 && merged[0] + TAU - merged[merged.length - 1] <= tol) {
    merged.pop();
  }
  return merged;
}

// ---- geometry ----------------------------------------------------------------------------------------
type Frame = StepFrameLike;
/** An edge's geometry, in its own direction: a line, a conic over an angle range, or a B-spline. */
type Geo = { kind: 'line'; p: Point; q: Point } | { kind: 'conic'; f: Frame; a: number; b: number; t0: number; sweep: number } | { kind: 'curve'; c: Curve };
/** A swept curve: a B-spline over its whole domain, or a conic (param: its angle). */
type Swept = { kind: 'curve'; c: Curve } | { kind: 'conic'; f: Frame; a: number; b: number };
type SurfDef = { kind: 'plane'; f: Frame } | { kind: 'cylinder'; f: Frame; r: number } | { kind: 'cone'; f: Frame; r: number; tan: number } | { kind: 'sphere'; f: Frame; r: number } | { kind: 'torus'; f: Frame; R: number; r: number } | { kind: 'bspline'; s: Surface }
  /** σ(u, v) = C(u) + v·d. */
  | { kind: 'extrusion'; swept: Swept; d: Point }
  /** C(v) turned u about f.z through f.o; C lies in the half-plane of f.x (and f.z). */
  | { kind: 'revolution'; swept: Swept; f: Frame };
type Analytic = Exclude<SurfDef, { kind: 'plane' } | { kind: 'bspline' } | { kind: 'extrusion' } | { kind: 'revolution' }>;

const conicAt = (g: Extract<Geo, { kind: 'conic' }>, t: number): Point => add(g.f.o, add(scale(g.f.x, g.a * Math.cos(t)), scale(g.f.y, g.b * Math.sin(t))));
function geoAt(g: Geo, u: number): Point {
  if (g.kind === 'line') return add(g.p, scale(sub(g.q, g.p), u));
  if (g.kind === 'conic') return conicAt(g, g.t0 + g.sweep * u);
  const [t0, t1] = curveDomain(g.c); return evaluateCurve(g.c, t0 + (t1 - t0) * u);
}
/** The part of an edge's geometry from fraction u0 to u1. */
function geoPart(g: Geo, u0: number, u1: number, p: Point, q: Point): Geo {
  if (g.kind === 'line') return { kind: 'line', p, q };
  if (g.kind === 'conic') return { ...g, t0: g.t0 + g.sweep * u0, sweep: g.sweep * (u1 - u0) };
  const [t0, t1] = curveDomain(g.c);
  const a = Math.max(t0, Math.min(t1, t0 + (t1 - t0) * u0));
  const b = Math.max(t0, Math.min(t1, t0 + (t1 - t0) * u1));
  if (!(b - a > 1e-13 * (t1 - t0))) refuse('cannot split a B-spline edge at a zero-length interval');
  const trimmed = trimCurveDomainExact(g.c, a, b, `${g.c.id}_p`);
  trimmed.controlPoints[0] = [p[0], p[1], p[2]];
  trimmed.controlPoints[trimmed.controlPoints.length - 1] = [q[0], q[1], q[2]];
  return { kind: 'curve', c: trimmed };
}
/** Rational quadratic arc points of a conic from t0 through sweep (spans of at most a quarter turn). */
function conicCurve(g: Extract<Geo, { kind: 'conic' }>, id: string): Curve {
  const spans = Math.max(1, Math.ceil(Math.abs(g.sweep) / (Math.PI / 2) - 1e-12)), dt = g.sweep / spans, w = Math.cos(dt / 2), cps: Point[] = [], ws: number[] = [], knots = [0, 0, 0];
  const at = (t: number, k: number): Point => add(g.f.o, add(scale(g.f.x, g.a * k * Math.cos(t)), scale(g.f.y, g.b * k * Math.sin(t))));
  for (let s = 0; s < spans; s++) { const ta = g.t0 + dt * s; if (!s) { cps.push(at(ta, 1)); ws.push(1); } cps.push(at(ta + dt / 2, 1 / w), at(ta + dt, 1)); ws.push(w, 1); if (s < spans - 1) knots.push((s + 1) / spans, (s + 1) / spans); }
  knots.push(1, 1, 1);
  return { kind: 'curve', id, degree: 2, controlPoints: cps, knots, weights: ws };
}
function toCurve(g: Geo, id: string): Curve {
  if (g.kind === 'line') return { kind: 'curve', id, degree: 1, knots: [0, 0, 1, 1], controlPoints: [g.p, g.q], weights: [1, 1] };
  if (g.kind === 'conic') return conicCurve(g, id);
  return {
    ...g.c,
    id,
    knots: [...g.c.knots],
    controlPoints: g.c.controlPoints.map(pt => [pt[0], pt[1], pt[2]] as Point),
    weights: [...g.c.weights],
  };
}
function reverseCurve(c: Curve): Curve {
  const [t0, t1] = curveDomain(c);
  return { ...c, controlPoints: [...c.controlPoints].reverse(), weights: [...c.weights].reverse(), knots: [...c.knots].reverse().map(k => t0 + t1 - k) };
}

/** A surface's natural coordinates of a point (u: angle about the axis; v: height or latitude). */
const natural = (sd: SurfDef, p: Point, overrideFrame?: Frame): [number, number] => periodicCoords(sd, p, overrideFrame);
/** On (within round-off of) the axis of frame f, where an angle about it is undefined: a pole, an apex. */
const onAxis = (f: Frame, p: Point): boolean => {
  const d = sub(p, f.o);
  return Math.hypot(dot(d, f.x), dot(d, f.y)) <= 1e-9 * Math.max(1, Math.abs(dot(d, f.z)), len(f.o));
};
/** `flat` (the rings' samples in order) cut back into rings; undefined when the counts disagree. */
function ringSlices<T>(flat: readonly T[], rings: readonly (readonly unknown[])[]): T[][] | undefined {
  let k = 0;
  const out = rings.map(r => { const s = flat.slice(k, k + r.length); k += r.length; return s; });
  return k === flat.length ? out : undefined;
}

// Swept curves.
const sweptAt = (w: Swept, t: number): Point => w.kind === 'curve' ? evaluateCurve(w.c, t) : add(w.f.o, add(scale(w.f.x, w.a * Math.cos(t)), scale(w.f.y, w.b * Math.sin(t))));
/** The swept curve as NURBS: a B-spline whole, a conic from angle t0 to t1. */
const sweptCurve = (w: Swept, t0: number, t1: number): Curve => w.kind === 'curve' ? w.c : conicCurve({ kind: 'conic', f: w.f, a: w.a, b: w.b, t0, sweep: t1 - t0 }, 'w');
const GOLDEN_INV = (Math.sqrt(5) - 1) / 2;
const GOLDEN_COMP = 1 - GOLDEN_INV;

/** The parameter of the swept curve's point nearest by `dist` (sampled, then refined by golden sections). */
function nearestOn(w: Swept, dist: (x: Point) => number): number {
  const [t0, t1] = w.kind === 'curve' ? curveDomain(w.c) : [-Math.PI, Math.PI], N = 128;
  let best = t0, d = Infinity;
  for (let k = 0; k <= N; k++) { const t = t0 + (t1 - t0) * k / N, e = dist(sweptAt(w, t)); if (e < d) { d = e; best = t; } }
  let lo = best - (t1 - t0) / N, hi = best + (t1 - t0) / N;
  if (w.kind === 'curve') { lo = Math.max(t0, lo); hi = Math.min(t1, hi); }
  let a = lo + (hi - lo) * GOLDEN_COMP, b = lo + (hi - lo) * GOLDEN_INV;
  let fa = dist(sweptAt(w, a)), fb = dist(sweptAt(w, b));
  for (let it = 0; it < 80; it++) {
    if (fa < fb) {
      hi = b; b = a; fb = fa;
      a = lo + (hi - lo) * GOLDEN_COMP;
      fa = dist(sweptAt(w, a));
    } else {
      lo = a; a = b; fa = fb;
      b = lo + (hi - lo) * GOLDEN_INV;
      fb = dist(sweptAt(w, b));
    }
  }
  return (lo + hi) / 2;
}
/** Where a point of a surface swept by a curve lies: the curve's parameter there and the sweep's (height along d, or angle). */
function sweptCoords(sd: Extract<SurfDef, { kind: 'extrusion' } | { kind: 'revolution' }>, p: Point): [number, number] {
  if (sd.kind === 'extrusion') {
    const d = sd.d, t = nearestOn(sd.swept, x => { const w = sub(p, x); return len(sub(w, scale(d, dot(w, d)))); });
    return [t, dot(sub(p, sweptAt(sd.swept, t)), d)];
  }
  const f = sd.f, q = sub(p, f.o), h = dot(q, f.z), rho = Math.hypot(dot(q, f.x), dot(q, f.y)), m = add(f.o, add(scale(f.x, rho), scale(f.z, h)));
  return [nearestOn(sd.swept, x => len(sub(x, m))), Math.atan2(dot(q, f.y), dot(q, f.x))];
}
/** A surface swept by a curve over the face's extent (its points `pts`), parametrized as STEP has it. */
function sweptPatch(
  sd: Extract<SurfDef, { kind: 'extrusion' } | { kind: 'revolution' }>,
  pts: readonly Point[],
  rings: readonly (readonly Point[])[],
  same: boolean,
  id: string,
  name: string,
): Surface {
  const coords = pts.map(p => sweptCoords(sd, p)), w = sd.swept;
  // The boundary's samples ring by ring (pts is the rings in order), so the angular extent is read from what the loops
  // cover rather than from the gaps between their samples (#30287).
  const ringCoords = ringSlices(coords, rings);
  // The swept curve: a B-spline whole; a conic over the arc holding the face (a little more).
  let K: Curve;
  if (w.kind === 'curve') K = w.c;
  else {
    const h = resolveCircularGap(coords.map(c => c[0]), rings, same, (start, span) => {
      const mid = start + span / 2;
      const dx = add(scale(w.f.x, -w.a * Math.sin(mid)), scale(w.f.y, w.b * Math.cos(mid)));
      if (sd.kind === 'extrusion') return unit(cross(dx, sd.d));
      const p = sweptAt(w, mid), q = sub(p, sd.f.o);
      const revU = cross(sd.f.z, sub(q, scale(sd.f.z, dot(q, sd.f.z))));
      return len(revU) > 1e-12 ? unit(cross(revU, dx)) : unit(dx);
    }, ringCoords?.map(r => r.map(c => c[0])));
    const m = Math.min(1e-3, (TAU - h.span) / 4);
    if (h.span > TAU - 1e-6) refuse(`a face once round a swept circle is not supported yet (${name})`);
    K = sweptCurve(w, h.start - m, h.start + h.span + m);
  }
  const cps = K.controlPoints as Point[];
  if (sd.kind === 'extrusion') {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < coords.length; i++) {
      const v = coords[i][1];
      if (v < lo) lo = v;
      if (v > hi) hi = v;
    }
    const pad = Math.max(1e-6, 0.01 * (hi - lo)), v0 = lo - pad, v1 = hi + pad;
    return { kind: 'surface', id, degreeU: K.degree, degreeV: 1, knotsU: [...K.knots], knotsV: [0, 0, 1, 1], controlPoints: cps.map(P => [add(P, scale(sd.d, v0)), add(P, scale(sd.d, v1))]), weights: K.weights.map(x => [x, x]) };
  }
  const f = sd.f;
  const h = resolveCircularGap(coords.map(c => c[1]), rings, same, (start, span) => {
    const midAngle = start + span / 2;
    const [k0, k1] = curveDomain(K), km = (k0 + k1) / 2, eps = 1e-4 * Math.max(1, k1 - k0);
    const pMid = evaluateCurve(K, km), dv = sub(evaluateCurve(K, Math.min(k1, km + eps)), evaluateCurve(K, Math.max(k0, km - eps)));
    const rad = sub(pMid, f.o), rhoVec = add(scale(f.x, Math.cos(midAngle)), scale(f.y, Math.sin(midAngle)));
    const pOn = add(f.o, add(scale(f.z, dot(rad, f.z)), scale(rhoVec, dot(rad, f.x))));
    const du = cross(f.z, sub(pOn, f.o));
    const dvRot = add(scale(f.z, dot(dv, f.z)), scale(rhoVec, dot(dv, f.x)));
    const nVec = cross(du, dvRot);
    return len(nVec) > 1e-12 ? unit(nVec) : [0, 0, 0];
  }, ringCoords && rings.map((r, i) => r.map((p, j) => (onAxis(f, p) ? null : ringCoords[i][j][1]))));
  if (h.span > TAU - 1e-6) refuse(`a face of revolution going once round without a seam is not supported (${name})`);
  const m = Math.min(1e-3, (TAU - h.span) / 4);
  const ring = conicCurve({ kind: 'conic', f: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, a: 1, b: 1, t0: h.start - m, sweep: h.span + 2 * m }, 'r');
  // Each control point turns on its own circle: its radial part along the ring's (cos, sin)/w points.
  const at = (r: Point, P: Point): Point => { const q = sub(P, f.o), x = dot(q, f.x), z = dot(q, f.z); return add(f.o, add(scale(f.z, z), add(scale(f.x, x * r[0]), scale(f.y, x * r[1])))); };
  return { kind: 'surface', id, degreeU: 2, degreeV: K.degree, knotsU: ring.knots, knotsV: [...K.knots], controlPoints: ring.controlPoints.map(r => cps.map(P => at(r as Point, P))), weights: ring.weights.map(wu => K.weights.map(wv => wu * wv)) };
}
/** A geometry turned by `angle` about the axis through o along z. */
function turned(g: Geo, o: Point, z: Point, angle: number): Geo {
  const c = Math.cos(angle), sn = Math.sin(angle);
  const vec = (v: Point): Point => add(add(scale(v, c), scale(cross(z, v), sn)), scale(z, dot(z, v) * (1 - c)));
  const pt = (p: Point): Point => add(o, vec(sub(p, o)));
  if (g.kind === 'line') return { kind: 'line', p: pt(g.p), q: pt(g.q) };
  if (g.kind === 'conic') return { ...g, f: { o: pt(g.f.o), x: vec(g.f.x), y: vec(g.f.y), z: vec(g.f.z) } };
  return { kind: 'curve', c: { ...g.c, controlPoints: g.c.controlPoints.map(p => pt(p as Point)) } };
}

/** The profile of a surface of revolution between v0 and v1, as (ρ, h) control points, weights and knots. */
function profileOf(sd: Analytic, v0: number, v1: number): { pts: [number, number][]; w: number[]; knots: number[]; degree: number } {
  if (sd.kind === 'cylinder') return { pts: [[sd.r, v0], [sd.r, v1]], w: [1, 1], knots: [0, 0, 1, 1], degree: 1 };
  if (sd.kind === 'cone') return { pts: [[sd.r + v0 * sd.tan, v0], [sd.r + v1 * sd.tan, v1]], w: [1, 1], knots: [0, 0, 1, 1], degree: 1 };
  const [c, r] = sd.kind === 'sphere' ? [0, sd.r] : [sd.R, sd.r];
  const arc = conicCurve({ kind: 'conic', f: { o: [c, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, a: r, b: r, t0: v0, sweep: v1 - v0 }, 'p');
  return { pts: arc.controlPoints.map(p => [p[0], p[1]] as [number, number]), w: arc.weights, knots: arc.knots, degree: 2 };
}
/** The patch of a surface of revolution over angles [u0, u1] and profile [v0, v1]. */
function revolutionPatch(sd: Analytic, u0: number, u1: number, v0: number, v1: number, id: string): Surface {
  const ring = conicCurve({ kind: 'conic', f: { o: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] }, a: 1, b: 1, t0: u0, sweep: u1 - u0 }, 'r'), prof = profileOf(sd, v0, v1), f = sd.f;
  const at = (ring2: Point, rho: number, h: number): Point => add(f.o, add(scale(f.x, rho * ring2[0]), add(scale(f.y, rho * ring2[1]), scale(f.z, h))));
  return { kind: 'surface', id, degreeU: 2, degreeV: prof.degree, knotsU: ring.knots, knotsV: prof.knots,
    controlPoints: ring.controlPoints.map(rp => prof.pts.map(([rho, h]) => at(rp, rho, h))), weights: ring.weights.map(wu => prof.w.map(wv => wu * wv)) };
}
/** The surface's own outward normal at a point (for the face's sense). */
function naturalNormal(sd: SurfDef, p: Point): Point {
  if (sd.kind === 'plane') return sd.f.z;
  if (sd.kind === 'bspline' || sd.kind === 'extrusion' || sd.kind === 'revolution') return [0, 0, 0];
  const d = sub(p, sd.f.o), h = dot(d, sd.f.z), radial = unit(sub(d, scale(sd.f.z, h)));
  if (sd.kind === 'cylinder') return radial;
  if (sd.kind === 'cone') return unit(sub(radial, scale(sd.f.z, sd.tan)));
  if (sd.kind === 'sphere') return unit(d);
  return unit(sub(d, scale(radial, sd.R)));
}

/** A sphere patch cannot retain a two-dimensional spherical image in a plane. */
function spherePrecisionUnavailable(): never {
  return refuse('SPHERICAL_SURFACE patch precision is not supported at its stored coordinates (the sphere would lose its three-dimensional shape)');
}
function sphereControlDelta(q: SectionRationalContext, p: readonly number[], origin: readonly SectionRational[]): SectionRational[] {
  return [q.sub(q.from(p[0]), origin[0]), q.sub(q.from(p[1]), origin[1]), q.sub(q.from(p[2]), origin[2])];
}
function sphereControlCross(q: SectionRationalContext, a: readonly SectionRational[], b: readonly SectionRational[]): SectionRational[] {
  return [q.sub(q.mul(a[1], b[2]), q.mul(a[2], b[1])), q.sub(q.mul(a[2], b[0]), q.mul(a[0], b[2])), q.sub(q.mul(a[0], b[1]), q.mul(a[1], b[0]))];
}
function assertSphereRepresentation(surface: Surface): void {
  const q = new SectionRationalContext(spherePrecisionUnavailable), anchor = surface.controlPoints[0][0];
  const origin = [q.from(anchor[0]), q.from(anchor[1]), q.from(anchor[2])], zero = q.integer(0);
  let line: SectionRational[] | undefined, normal: SectionRational[] | undefined;
  for (const row of surface.controlPoints) for (const p of row) {
    const v = sphereControlDelta(q, p, origin);
    if (!line) {
      if (q.compare(v[0], zero) !== 0 || q.compare(v[1], zero) !== 0 || q.compare(v[2], zero) !== 0) line = v;
      continue;
    }
    if (!normal) {
      const n = sphereControlCross(q, line, v);
      if (q.compare(n[0], zero) !== 0 || q.compare(n[1], zero) !== 0 || q.compare(n[2], zero) !== 0) normal = n;
      continue;
    }
    const triple = q.add(q.add(q.mul(normal[0], v[0]), q.mul(normal[1], v[1])), q.mul(normal[2], v[2]));
    if (q.compare(triple, zero) !== 0) return;
  }
  spherePrecisionUnavailable();
}

// Exact-zero cone identity is a separate, regular-frustum profile, not a cone offset construction.
type EntityLookup = (value: Value | undefined) => Entity;
function coneIdentityUnsupported(detail: string): never { return refuse(`OFFSET_SURFACE exact-zero cone is not supported yet (${detail})`); }
function coneIdentityPrecisionUnavailable(): never { return coneIdentityUnsupported('the frustum would lose its three-dimensional shape or cannot be certified at its stored coordinates'); }
function coneRecord(e: Entity, type: string, count: number): void {
  if (e.type !== type || e.args.length !== count || typeof e.args[0] !== 'string') refuse(`OFFSET_SURFACE exact-zero cone requires ${type} with a name and ${count} attributes`);
}
function coneBoolean(value: Value): void {
  if (!value || typeof value !== 'object' || !('enum' in value) || value.enum !== 'T' && value.enum !== 'F') refuse('OFFSET_SURFACE exact-zero cone orientation must be BOOLEAN T or F');
}

/** A cone semi-angle is in radians. Consult only contexts that own the imported solid directly. */
function checkConeAngleUnits(data: ReadonlyMap<number, Entity>): (solid: number) => void {
  let contexts: Map<number, Set<number | undefined>> | undefined;
  const checked = new Set<number>();
  const ambiguous = () => refuse('CONICAL_SURFACE plane-angle unit declaration is missing or ambiguous in its representation context');
  return solid => {
    if (checked.has(solid)) return;
    if (!contexts) {
      contexts = new Map();
      for (const entity of data.values()) {
        const representation = entity.parts?.find(part => part.type === 'REPRESENTATION') ?? entity;
        if (representation.type !== 'REPRESENTATION' && representation.type !== 'SHAPE_REPRESENTATION' &&
            !representation.type.endsWith('_SHAPE_REPRESENTATION')) continue;
        const [, items, context] = representation.args;
        if (!Array.isArray(items)) continue;
        for (const item of items) {
          const number = recipeReference(item);
          if (number === undefined) continue;
          const type = data.get(number)?.type;
          if (type !== 'MANIFOLD_SOLID_BREP' && type !== 'BREP_WITH_VOIDS' && type !== 'SHELL_BASED_SURFACE_MODEL') continue;
          const owners = contexts.get(number) ?? new Set();
          owners.add(recipeReference(context));
          contexts.set(number, owners);
        }
      }
    }
    for (const owner of contexts.get(solid) ?? []) {
      const context = data.get(owner ?? -1);
      if (!context) return ambiguous();
      const contextParts = context.parts ?? [context];
      if (!contextParts.some(part => ['REPRESENTATION_CONTEXT', 'GEOMETRIC_REPRESENTATION_CONTEXT',
        'GLOBAL_UNIT_ASSIGNED_CONTEXT'].includes(part.type))) return ambiguous();
      const assignments = contextParts.filter(part => part.type === 'GLOBAL_UNIT_ASSIGNED_CONTEXT');
      if (!assignments.length) continue;
      const units = assignments[0].args[0];
      if (assignments.length !== 1 || assignments[0].args.length !== 1 || !Array.isArray(units)) return ambiguous();
      let declared = false;
      for (const ref of units) {
        const unit = data.get(recipeReference(ref) ?? -1);
        if (!unit) return ambiguous();
        const parts = unit.parts ?? [unit];
        const angles = parts.filter(part => part.type === 'PLANE_ANGLE_UNIT');
        if (!angles.length) continue;
        if (declared || angles.length !== 1 || angles[0].args.length !== 0 ||
            parts.some(part => part.type === 'LENGTH_UNIT' || part.type === 'SOLID_ANGLE_UNIT')) return ambiguous();
        declared = true;
        const si = parts.filter(part => part.type === 'SI_UNIT');
        if (si.length !== 1 || si[0].args.length !== 2 || si[0].args[0] !== null ||
            !recipeEnum(si[0].args[1], 'RADIAN') || parts.some(part => part.type === 'CONVERSION_BASED_UNIT'))
          return refuse('CONICAL_SURFACE plane-angle unit is not supported. Use radians for the cone semi-angle');
      }
    }
    checked.add(solid);
  };
}
function conePoint(e: Entity, direction = false): void {
  coneRecord(e, direction ? 'DIRECTION' : 'CARTESIAN_POINT', 2);
  const p = e.args[1];
  if (!Array.isArray(p) || p.length !== 3) refuse('OFFSET_SURFACE exact-zero cone requires finite three-dimensional frame values');
  for (const v of p as Value[]) if (typeof v !== 'number' || !Number.isFinite(v)) refuse('OFFSET_SURFACE exact-zero cone requires finite three-dimensional frame values');
  if (direction && (!(len(p as Point) > 0) || !Number.isFinite(len(p as Point)))) refuse('OFFSET_SURFACE exact-zero cone direction must be finite and nonzero');
}
function coneFrame(value: Value, get: EntityLookup): void {
  const e = get(value); coneRecord(e, 'AXIS2_PLACEMENT_3D', 4); conePoint(get(e.args[1]));
  for (const v of [e.args[2], e.args[3]]) if (v !== null) conePoint(get(v), true);
}
function coneEdge(e: Entity, get: EntityLookup): void {
  coneRecord(e, 'EDGE_CURVE', 5); coneBoolean(e.args[4]);
  for (const value of [e.args[1], e.args[2]]) { const vertex = get(value); coneRecord(vertex, 'VERTEX_POINT', 2); conePoint(get(vertex.args[1])); }
}
function conePrimitive(e: Entity, get: EntityLookup): void {
  if (e.type === 'LINE') {
    coneRecord(e, 'LINE', 3); conePoint(get(e.args[1]));
    const v = get(e.args[2]); coneRecord(v, 'VECTOR', 3); conePoint(get(v.args[1]), true);
  } else if (e.type === 'CIRCLE') { coneRecord(e, 'CIRCLE', 3); coneFrame(e.args[1], get); }
  else coneIdentityUnsupported(`boundary ${e.type}`);
}
function coneWrapper(e: Entity): void {
  coneRecord(e, e.type, e.type === 'TRIMMED_CURVE' ? 6 : 4);
  const enumAt = e.args[e.type === 'TRIMMED_CURVE' ? 5 : 3];
  if (!enumAt || typeof enumAt !== 'object' || !('enum' in enumAt)) refuse('OFFSET_SURFACE exact-zero cone curve representation must be an enumeration');
  if (e.type === 'TRIMMED_CURVE') {
    coneBoolean(e.args[4]);
    if (!Array.isArray(e.args[2]) || !Array.isArray(e.args[3]) || !['CARTESIAN', 'PARAMETER', 'UNSPECIFIED'].includes((enumAt as { enum: string }).enum)) refuse('OFFSET_SURFACE exact-zero cone trimmed curve requires trim lists and a master representation');
  } else if (!Array.isArray(e.args[2]) || !['CURVE_3D', 'PCURVE_S1', 'PCURVE_S2'].includes((enumAt as { enum: string }).enum)) refuse('OFFSET_SURFACE exact-zero cone surface curve requires an associated geometry list and representation');
}
function coneFrustumLoop(loops: IFace['loops'], edges: ReadonlyMap<string, IEdge>): void {
  if (loops.length !== 1 || !loops[0].outer || loops[0].uses.length !== 4) coneIdentityUnsupported('one outer loop with two circular rims and one seam is required');
  const uses = loops[0].uses, ids: string[] = [], counts = new Map<string, number>();
  for (let i = 0; i < uses.length; i++) {
    const use = uses[i], next = uses[(i + 1) % uses.length], a = edges.get(use.edge)!, b = edges.get(next.edge)!;
    if (a.v[use.fwd ? 1 : 0] !== b.v[next.fwd ? 0 : 1]) coneIdentityUnsupported('the frustum loop must be cyclically connected');
  }
  for (const use of uses) { if (!counts.has(use.edge)) ids.push(use.edge); counts.set(use.edge, (counts.get(use.edge) ?? 0) + 1); }
  if (ids.length !== 3) coneIdentityUnsupported('two distinct circular rims and one seam are required');
  let seamId: string | undefined; for (const id of ids) if (counts.get(id) === 2) seamId = id;
  if (!seamId) coneIdentityUnsupported('the seam must be used twice');
  const seam = edges.get(seamId)!, seamUses: IUse[] = []; for (const use of uses) if (use.edge === seamId) seamUses.push(use);
  if (seam.geo.kind !== 'line' || seam.v[0] === seam.v[1] || seamUses[0].fwd === seamUses[1].fwd) coneIdentityUnsupported('a nonzero LINE seam must be used in opposite directions');
  const rims: IEdge[] = []; for (const id of ids) if (id !== seamId) rims.push(edges.get(id)!);
  for (const rim of rims) if (rim.geo.kind !== 'conic' || rim.geo.a !== rim.geo.b || rim.v[0] !== rim.v[1]) coneIdentityUnsupported('both rims must be closed CIRCLE edges');
  if (rims[0].v[0] === rims[1].v[0]) coneIdentityUnsupported('the seam must connect the two rim vertices');
  for (const rim of rims) if (!seam.v.includes(rim.v[0])) coneIdentityUnsupported('the seam must connect the two rim vertices');
}
function coneProfile(sd: Extract<SurfDef, { kind: 'cone' }>, u0: number, u1: number, v0: number, v1: number): void {
  if (![u0, u1, v0, v1].every(Number.isFinite) || !(u1 > u0) || !(v1 > v0)) coneIdentityUnsupported('the stored patch must have nonzero finite parameter spans');
  const q = new SectionRationalContext(coneIdentityPrecisionUnavailable), r = q.from(sd.r), t = q.from(sd.tan);
  for (const v of [v0, v1]) {
    const stored = sd.r + v * sd.tan;
    if (!Number.isFinite(stored) || !(stored > 0) || q.add(r, q.mul(q.from(v), t)).n <= 0n) coneIdentityUnsupported('the padded patch reaches the apex or another nappe');
  }
}
/** Necessary affine-rank witness only; no immersion, trim or accuracy theorem. */
function assertConeIdentityRepresentation(surface: Surface): void {
  for (let i = 0; i < surface.controlPoints.length; i++) {
    if (surface.weights[i]?.length !== surface.controlPoints[i].length) coneIdentityPrecisionUnavailable();
    for (let j = 0; j < surface.controlPoints[i].length; j++) {
      const p = surface.controlPoints[i][j], weight = surface.weights[i][j];
      if (!p.every(Number.isFinite) || !Number.isFinite(weight) || !(weight > 0)) coneIdentityPrecisionUnavailable();
    }
  }
  const q = new SectionRationalContext(coneIdentityPrecisionUnavailable), anchor = surface.controlPoints[0][0];
  const origin = [q.from(anchor[0]), q.from(anchor[1]), q.from(anchor[2])];
  let line: SectionRational[] | undefined, normal: SectionRational[] | undefined;
  for (let i = 0; i < surface.controlPoints.length; i++) for (let j = 0; j < surface.controlPoints[i].length; j++) {
    const p = surface.controlPoints[i][j];
    const v = sphereControlDelta(q, p, origin);
    if (!line) { if (v[0].n !== 0n || v[1].n !== 0n || v[2].n !== 0n) line = v; continue; }
    if (!normal) { const n = sphereControlCross(q, line, v); if (n[0].n !== 0n || n[1].n !== 0n || n[2].n !== 0n) normal = n; continue; }
    const triple = q.add(q.add(q.mul(normal[0], v[0]), q.mul(normal[1], v[1])), q.mul(normal[2], v[2]));
    if (triple.n !== 0n) return;
  }
  coneIdentityPrecisionUnavailable();
}

// ---- import ------------------------------------------------------------------------------------------
interface IEdge { id: string; geo: Geo; v: [string, string]; name?: string }
interface IUse { edge: string; fwd: boolean }
interface ILoop { outer: boolean; uses: IUse[] }
interface IFace { color?: string; id: string; sd: SurfDef; same: boolean; loops: ILoop[]; vertexPoles?: string[]; bsplinePoles?: string[]; effectiveFrame?: Frame; name?: string }

/** Read an AXIS2_PLACEMENT_3D reference into a right-handed orthonormal frame. */
export function stepFrameOf(data: ReadonlyMap<number, Entity>, v: unknown): Frame {
  const get = (val: unknown): Entity => {
    if (!val || typeof val !== 'object' || !('ref' in val)) refuse('expected a reference');
    const e = data.get((val as { ref: number }).ref);
    if (!e) refuse(`#${(val as { ref: number }).ref} is missing`);
    return e!;
  };
  const pointOf = (val: unknown): Point => {
    const e = get(val);
    if (e.type !== 'CARTESIAN_POINT') refuse(`expected a point, found ${e.type}`);
    return (e.args[1] as number[]) as Point;
  };
  const dirOf = (val: unknown): Point => unit((get(val).args[1] as number[]) as Point);
  const e = get(v);
  if (e.type !== 'AXIS2_PLACEMENT_3D') refuse(`expected AXIS2_PLACEMENT_3D, found ${e.type}`);
  const a = e.args;
  const z = a[2] === null ? [0, 0, 1] as Point : dirOf(a[2]);
  let x = a[3] === null || a[3] === undefined ? (Math.abs(z[0]) < 0.9 ? [1, 0, 0] as Point : [0, 1, 0] as Point) : dirOf(a[3]);
  x = unit(sub(x, scale(z, dot(x, z))));
  return { o: pointOf(a[1]), x, y: cross(z, x), z };
}

/** Prefix every internal topology id of a B-rep so repeated occurrences of a shared definition stay disjoint in mergeBreps. */
function prefixBrepIds(brep: Brep, prefix: string): Brep {
  const p = (s: string) => `${prefix}${s}`;
  let lineage = brep.lineage;
  if (lineage?.entries.length) {
    const unnamedFaces = new Set<string>();
    const unnamedEdges = new Set<string>();
    for (const f of brep.faces) if (f.name === undefined) unnamedFaces.add(f.id);
    for (const e of brep.edges) if (e.name === undefined) unnamedEdges.add(e.id);
    if (unnamedFaces.size > 0 || unnamedEdges.size > 0) {
      const mapId = (id: string, kind?: 'face' | 'edge') => {
        if (kind === 'face') return unnamedFaces.has(id) ? p(id) : id;
        if (kind === 'edge') return unnamedEdges.has(id) ? p(id) : id;
        return unnamedFaces.has(id) || unnamedEdges.has(id) ? p(id) : id;
      };
      lineage = {
        version: 1,
        entries: lineage.entries.map(entry => ({
          ...entry,
          sourceEntityIds: entry.sourceEntityIds.map(id => mapId(id, entry.entityKind)),
          targetEntityIds: entry.targetEntityIds.map(id => mapId(id, entry.entityKind)),
        })),
      };
    }
  }
  return {
    ...brep,
    bodies: brep.bodies.map(b => ({ ...b, id: p(b.id), shells: b.shells.map(p) })),
    shells: brep.shells.map(s => ({ ...s, id: p(s.id), body: p(s.body), faces: s.faces.map(p) })),
    faces: brep.faces.map(f => ({
      ...f,
      id: p(f.id),
      shell: p(f.shell),
      loops: f.loops.map(p),
      surface: { ...f.surface, id: p(f.surface.id) },
    })),
    loops: brep.loops.map(l => ({ ...l, id: p(l.id), face: p(l.face), coedges: l.coedges.map(p) })),
    coedges: brep.coedges.map(c => ({
      ...c,
      id: p(c.id),
      loop: p(c.loop),
      edge: p(c.edge),
      next: p(c.next),
      prev: p(c.prev),
      twin: c.twin === null ? null : p(c.twin),
      pcurve: c.pcurve === null ? null : { ...c.pcurve, id: p(c.pcurve.id) },
    })),
    edges: brep.edges.map(e => ({ ...e, id: p(e.id), vertices: [p(e.vertices[0]), p(e.vertices[1])] as [string, string], curve: { ...e.curve, id: p(e.curve.id) } })),
    vertices: brep.vertices.map(v => ({ ...v, id: p(v.id) })),
    ...(lineage !== undefined ? { lineage } : {}),
  };
}

/** Disambiguate repeated persistent face and edge names across merged bodies without colliding with existing names. */
function renumberDuplicateNames(brep: Brep): Brep {
  const faceNames = renumbered(brep.faces.map(f => f.name));
  const edgeNames = renumbered(brep.edges.map(e => e.name));
  const facesChanged = brep.faces.some((f, i) => faceNames[i] !== f.name);
  const edgesChanged = brep.edges.some((e, i) => edgeNames[i] !== e.name);
  if (!facesChanged && !edgesChanged) return brep;
  return {
    ...brep,
    ...(facesChanged ? { faces: brep.faces.map((f, i) => (faceNames[i] === f.name ? f : { ...f, name: faceNames[i] })) } : {}),
    ...(edgesChanged ? { edges: brep.edges.map((e, i) => (edgeNames[i] === e.name ? e : { ...e, name: edgeNames[i] })) } : {}),
  };
}

export interface StepPatchSplitProfile {
  readonly maxDegree?: number;
  readonly maxPolesPerDirection?: number;
  readonly maxCurvePoles?: number;
  readonly maxSurfacePoles?: number;
}
export interface StepPatchSplitEntry {
  readonly kind: 'surface' | 'curve';
  readonly id: string;
  readonly name?: string;
  readonly axis?: 'u' | 'v';
  readonly parameter: number;
  readonly beforePoles: number | readonly [number, number];
  readonly leftPoles: number | readonly [number, number];
  readonly rightPoles: number | readonly [number, number];
  readonly resultIds: readonly [string, string];
}
export interface StepPatchSplitReport {
  readonly profile: 'gpu' | 'viewer' | 'custom';
  readonly maxDegree: number;
  readonly maxPolesPerDirection: number;
  readonly maxCurvePoles: number;
  readonly maxSurfacePoles: number;
  readonly splits: readonly StepPatchSplitEntry[];
}
export interface StepOffsetApproximationEntry {
  readonly faceId: string;
  readonly faceName?: string;
  readonly basisType: string;
  readonly distance: number;
  readonly maxDeviationMM: number;
  readonly targetMM: number;
  readonly polesU: number;
  readonly polesV: number;
  readonly exact: false;
}
/** A scoped Part 21 metadata record not applied to the returned B-rep. The entity number belongs to the input file. */
export interface StepPresentationLossEntry {
  readonly kind: 'presentation-layer' | 'semantic-pmi';
  readonly entity: number;
  readonly type: string;
}

// Disclose only explicit metadata record families, never infer PMI from an entity name string or a
// SHAPE_ASPECT (also used for non-PMI geometry). This is not a validation or exhaustive loss inventory.
const STEP_PMI_LOSS_TYPES = new Set([
  'DIMENSIONAL_SIZE', 'DIMENSIONAL_SIZE_WITH_PATH', 'DIMENSIONAL_LOCATION', 'DIMENSIONAL_LOCATION_WITH_PATH',
  'ANGULAR_SIZE', 'ANGULAR_LOCATION', 'GEOMETRIC_TOLERANCE', 'PLUS_MINUS_TOLERANCE',
  'ANGULARITY_TOLERANCE', 'CIRCULAR_RUNOUT_TOLERANCE', 'COAXIALITY_TOLERANCE', 'CONCENTRICITY_TOLERANCE',
  'CYLINDRICITY_TOLERANCE', 'FLATNESS_TOLERANCE', 'LINE_PROFILE_TOLERANCE', 'PARALLELISM_TOLERANCE',
  'PERPENDICULARITY_TOLERANCE', 'POSITION_TOLERANCE', 'ROUNDNESS_TOLERANCE', 'STRAIGHTNESS_TOLERANCE',
  'SURFACE_PROFILE_TOLERANCE', 'SYMMETRY_TOLERANCE', 'TOTAL_RUNOUT_TOLERANCE',
]);

function stepPresentationLosses(data: Map<number, Entity>): StepPresentationLossEntry[] {
  const losses: StepPresentationLossEntry[] = [];
  for (const [id, entity] of data) {
    const type = entity.parts?.find(part => part.type === 'PRESENTATION_LAYER_ASSIGNMENT' ||
      STEP_PMI_LOSS_TYPES.has(part.type))?.type ?? entity.type;
    if (type === 'PRESENTATION_LAYER_ASSIGNMENT') losses.push({ kind: 'presentation-layer', entity: id, type });
    else if (STEP_PMI_LOSS_TYPES.has(type)) losses.push({ kind: 'semantic-pmi', entity: id, type });
  }
  return losses;
}

export interface StepPresentationLossSummary {
  readonly layers: number;
  readonly semanticPmi: number;
}

const stepPresentationCandidates = new RegExp(
  `\\b(?:PRESENTATION_LAYER_ASSIGNMENT|${[...STEP_PMI_LOSS_TYPES].join('|')})\\s*(?:\\(|/\\*)`, 'i',
);

/** Scan explicit unapplied metadata without evaluating geometry. Counts are records, not numbers of features. */
export function inspectStepPresentationLosses(source: string): StepPresentationLossSummary {
  let layers = 0, semanticPmi = 0;
  // A Part 21 comment can separate the name from its arguments. The screen stays permissive;
  // only parsed entity types count.
  if (stepPresentationCandidates.test(source)) for (const entry of stepPresentationLosses(parseData(source))) {
    if (entry.kind === 'presentation-layer') layers++;
    else semanticPmi++;
  }
  return { layers, semanticPmi };
}

/** Independently inspects ISO 10303-242 FLATNESS_TOLERANCE entities and face links via Part 21 parsing. */
export function inspectStepFlatnessPmi(source: string): StepPmiInspectionReport {
  return readFlatnessPmiFromData(parseData(source), extractStepSchema(source));
}

/** Independently inspects full ISO 10303-242 Semantic PMI (datums, GD&T tolerances, dimensions, material, colors). */
export function inspectStepSemanticPmi(source: string): StepSemanticPmiReport {
  return readSemanticPmiFromData(parseData(source), extractStepSchema(source));
}

/** Independently inspects semantic named coordinate systems (UCS) from CONSTRUCTIVE_GEOMETRY_REPRESENTATION entities (#205). */
export function inspectStepNamedCoordinateSystems(source: string): StepNamedCoordinateSystemReport {
  return readNamedCoordinateSystemsFromData(parseData(source));
}

/** Independently verifies expected AP242 flatness tolerances and face bindings against parsed Part 21 entities. */
export function verifyAp242FlatnessPmi(
  source: string,
  expected: readonly ExpectedFlatnessPmiBinding[],
  options?: { readonly allowUnsupportedPmi?: boolean; readonly toleranceEpsMM?: number },
): Ap242FlatnessVerificationResult {
  return verifyAp242FlatnessPmiBindings(inspectStepFlatnessPmi(source), expected, options);
}

/** Independently verifies expected AP242 semantic PMI (datums, GD&T tolerances, dimensions, material, face colors). */
export function verifyAp242SemanticPmi(
  source: string,
  expected: ExpectedSemanticPmiVerification,
  options?: { readonly toleranceEpsMM?: number },
): Ap242SemanticPmiVerificationResult {
  return verifyAp242SemanticPmiBindings(inspectStepSemanticPmi(source), expected, options);
}

export interface StepImportOptions {
  readonly id?: string;
  readonly signal?: CadAbortSignal;
  readonly onProgress?: (progress: CadOperationProgress) => void;
  readonly splitPatches?: 'gpu' | 'viewer' | StepPatchSplitProfile;
  readonly onPatchSplit?: (split: StepPatchSplitEntry) => void;
  readonly onPatchSplitReport?: (report: StepPatchSplitReport) => void;
  /** Maximum STEP input byte length accepted (default: 128 MiB — the part layer's tessellated cap, D49, #30836). */
  readonly maxBytes?: number;
  /** Maximum Part 21 entity instances accepted (default: 2,000,000 — room for a 32 MiB B-rep file, D49, #30836). */
  readonly maxEntities?: number;
  /** Optional automated B-Rep healing & analytic surface simplification pass on import (#3494). */
  readonly autoHeal?: boolean | HealBrepOptions;
}
// The importer's own ceilings must never be stricter than the part layer's owner caps (CadPartLimits, D49): a mesh
// file reads up to `stepTessellatedBytes` (128 MiB), a B-rep file up to `stepBytes` (32 MiB) of ~17+ byte entities.
const DEFAULT_STEP_MAX_BYTES = 128 * 1024 * 1024;
const DEFAULT_STEP_MAX_ENTITIES = 2_000_000;
interface ResolvedPatchSplitProfile {
  readonly profile: 'gpu' | 'viewer' | 'custom';
  readonly maxDegree: number;
  readonly maxPolesPerDirection: number;
  readonly maxCurvePoles: number;
  readonly maxSurfacePoles: number;
}
interface SplitCollector {
  readonly profile: ResolvedPatchSplitProfile;
  readonly splits: StepPatchSplitEntry[];
  readonly onPatchSplit?: (split: StepPatchSplitEntry) => void;
}

function resolveSplitProfile(option: NonNullable<StepImportOptions['splitPatches']>): ResolvedPatchSplitProfile {
  const { minDegree, maxDegree, minPoles, maxAxisPoles, maxCurvePoles, maxSurfacePoles } = CadNurbsLimits;
  const profile: 'gpu' | 'viewer' | 'custom' = option === 'gpu' || option === 'viewer' ? option : 'custom';
  const raw: StepPatchSplitProfile =
    option === 'gpu'
      ? { maxDegree: 5, maxPolesPerDirection: 16, maxCurvePoles: 64, maxSurfacePoles: 256 }
      : option === 'viewer'
        ? { maxDegree, maxPolesPerDirection: 16, maxCurvePoles: 64, maxSurfacePoles: 256 }
        : option;
  const degree = raw.maxDegree ?? maxDegree;
  const perDir = raw.maxPolesPerDirection ?? 16;
  const curvePoles = raw.maxCurvePoles ?? 64;
  const surfacePoles = raw.maxSurfacePoles ?? 256;
  if (!Number.isInteger(degree) || degree < minDegree || degree > maxDegree) {
    refuse(`splitPatches maxDegree must be an integer in ${minDegree}..${maxDegree}`);
  }
  if (!Number.isInteger(perDir) || perDir < minPoles || perDir > maxAxisPoles) {
    refuse(`splitPatches maxPolesPerDirection must be an integer in ${minPoles}..${maxAxisPoles}`);
  }
  if (!Number.isInteger(curvePoles) || curvePoles < minPoles || curvePoles > maxCurvePoles) {
    refuse(`splitPatches maxCurvePoles must be an integer in ${minPoles}..${maxCurvePoles}`);
  }
  if (!Number.isInteger(surfacePoles) || surfacePoles < 4 || surfacePoles > maxSurfacePoles) {
    refuse(`splitPatches maxSurfacePoles must be an integer in 4..${maxSurfacePoles}`);
  }
  return { profile, maxDegree: degree, maxPolesPerDirection: perDir, maxCurvePoles: curvePoles, maxSurfacePoles: surfacePoles };
}

/** Reads the solids of a STEP file as one B-rep. */
export function importStep(
  source: string,
  options: StepImportOptions = {},
): Brep {
  return importStepWithReport(source, options).brep;
}

export interface StepImportValidationReport {
  readonly valid: boolean;
  readonly issues: readonly string[];
  readonly failingEdgeIndices: readonly number[];
  readonly diagnostic: KernelDiagnostic | null;
}

export { buildStepBrepCheckDiagnostic, extractFailingEdgeIndices } from './step-cavity-internal.js';

/** Reads the solids of a STEP file together with optional knot-insertion patch splits, offset approximations, and scoped unapplied presentation metadata. */
export function importStepWithReport(
  source: string,
  options: StepImportOptions = {},
): {
  readonly brep: Brep;
  readonly splitReport: StepPatchSplitReport | null;
  readonly offsetApproximations: readonly StepOffsetApproximationEntry[];
  readonly presentationLosses: readonly StepPresentationLossEntry[];
  readonly flatnessPmi: readonly StepFlatnessPmiRecord[];
  readonly pmiReport: StepPmiInspectionReport;
  readonly semanticPmi: StepSemanticPmiReport;
  readonly validation: StepImportValidationReport;
  readonly healReport: HealBrepResult | null;
} {
  const maxBytes = options.maxBytes ?? DEFAULT_STEP_MAX_BYTES;
  const maxEntities = options.maxEntities ?? DEFAULT_STEP_MAX_ENTITIES;
  if (!Number.isInteger(maxBytes) || maxBytes < 1) {
    throw kernelRefusal('step-import', 'BUDGET', `STEP maxBytes must be a positive integer (got ${maxBytes}).`, undefined, {
      diagnosticCode: 'STEP_BUDGET_EXCEEDED',
      limit: 1,
      unit: 'count',
      recoveryHint: 'Pass a positive integer maxBytes option to importStep / importStepWithReport.',
      context: { howToRaise: 'Pass { maxBytes: <bytes> } in StepImportOptions.' },
    });
  }
  if (!Number.isInteger(maxEntities) || maxEntities < 1) {
    throw kernelRefusal('step-import', 'BUDGET', `STEP maxEntities must be a positive integer (got ${maxEntities}).`, undefined, {
      diagnosticCode: 'STEP_BUDGET_EXCEEDED',
      limit: 1,
      unit: 'count',
      recoveryHint: 'Pass a positive integer maxEntities option to importStep / importStepWithReport.',
      context: { howToRaise: 'Pass { maxEntities: <count> } in StepImportOptions.' },
    });
  }
  const sourceBytes = typeof source === 'string' ? source.length : 0;
  if (sourceBytes > maxBytes) {
    throw kernelRefusal('step-import', 'BUDGET', `STEP input size ${sourceBytes} bytes exceeds limit ${maxBytes} bytes.`, undefined, {
      diagnosticCode: 'STEP_BUDGET_EXCEEDED',
      measured: sourceBytes,
      limit: maxBytes,
      unit: 'count',
      recoveryHint: `Reduce STEP payload size or raise maxBytes above ${sourceBytes}.`,
      context: { howToRaise: `Pass { maxBytes: ${sourceBytes} } in StepImportOptions.` },
    });
  }
  const resolved = options.splitPatches !== undefined ? resolveSplitProfile(options.splitPatches) : undefined;
  const splits: StepPatchSplitEntry[] = [];
  const offsetApproximations: StepOffsetApproximationEntry[] = [];
  let presentationLosses: StepPresentationLossEntry[] = [];
  const extractedSchema = extractStepSchema(source);
  let pmiReport: StepPmiInspectionReport = {
    schema: extractedSchema,
    isAp242: false,
    supportedTypes: ['FLATNESS_TOLERANCE'],
    flatness: [],
    unsupportedPmi: [],
    invalidFlatness: [],
  };
  let semanticPmi: StepSemanticPmiReport = {
    schema: extractedSchema,
    isAp242: false,
    datums: [],
    tolerances: [],
    dimensions: [],
    threads: [],
    material: null,
    faceColors: {},
    bodyColors: [],
    invalidEntries: [],
  };
  const faceIdByStepEntity = new Map<number, string>();
  const collector: SplitCollector | undefined = resolved ? { profile: resolved, splits, onPatchSplit: options.onPatchSplit } : undefined;
  const brep = withOperationCancel({ signal: options.signal, onProgress: options.onProgress }, () => {
    const data = parseData(source), id = options.id ?? 'step';
    if (data.size > maxEntities) {
      throw kernelRefusal('step-import', 'BUDGET', `STEP entity count ${data.size} exceeds limit ${maxEntities}.`, undefined, {
        diagnosticCode: 'STEP_BUDGET_EXCEEDED',
        measured: data.size,
        limit: maxEntities,
        unit: 'count',
        recoveryHint: `Reduce STEP entity count or raise maxEntities above ${data.size}.`,
        context: { howToRaise: `Pass { maxEntities: ${data.size} } in StepImportOptions.` },
      });
    }
    presentationLosses = stepPresentationLosses(data);
    if (hasStepAssemblyStructure(data)) {
      const graph = resolveStepAssemblyGraph(data, v => stepFrameOf(data, v), refuse);
      const cache = new Map<number, { brep: Brep; approx: StepOffsetApproximationEntry[] } | null>();
      const defBrep = (key: number): { brep: Brep; approx: StepOffsetApproximationEntry[] } | null => {
        throwIfCancelled();
        if (cache.has(key)) return cache.get(key)!;
        const node = graph.nodes.get(key)!;
        if (!node.solidRefs.length && !node.meshRefs.length) { cache.set(key, null); return null; }
        const approx: StepOffsetApproximationEntry[] = [];
        const b = importStepSolidsFromData(data, `${id}_d${key}`, { solids: new Set(node.solidRefs), meshes: new Set(node.meshRefs) }, collector, approx, faceIdByStepEntity);
        const entry = { brep: b, approx };
        cache.set(key, entry);
        return entry;
      };
      const placed: Brep[] = [];
      let occIndex = 0;
      const totalDefs = Math.max(1, graph.order.length);
      let visited = 0;
      const visit = (key: number, world: StepPlacement) => {
        throwIfCancelled();
        reportStageProgress('Importing STEP assembly', visited++, totalDefs);
        const node = graph.nodes.get(key)!;
        const own = defBrep(key);
        if (own) {
          const suffix = occIndex++;
          const moved = transformBrep(own.brep, { matrix: world.matrix, offset: world.offset });
          if (suffix === 0) {
            placed.push(moved);
            offsetApproximations.push(...own.approx);
          } else {
            const pfx = `i${suffix}_`;
            placed.push(prefixBrepIds(moved, pfx));
            for (const item of own.approx) offsetApproximations.push({ ...item, faceId: `${pfx}${item.faceId}` });
          }
        }
        for (const occ of node.occurrences) visit(occ.childKey, composeStepPlacement(world, occ.placement));
      };
      visit(graph.rootKey, STEP_IDENTITY_PLACEMENT);
      if (!placed.length) refuse('no solid (MANIFOLD_SOLID_BREP, TESSELLATED_SOLID) in the file');
      pmiReport = readFlatnessPmiFromData(data, extractedSchema, faceIdByStepEntity);
      semanticPmi = readSemanticPmiFromData(data, extractedSchema, faceIdByStepEntity);
      reportStageProgress('Complete', totalDefs, totalDefs);
      return placed.length === 1 ? placed[0] : renumberDuplicateNames(mergeBreps(placed, { family: 'step', id }));
    }
    const result = importStepSolidsFromData(data, id, undefined, collector, offsetApproximations, faceIdByStepEntity);
    pmiReport = readFlatnessPmiFromData(data, extractedSchema, faceIdByStepEntity);
    semanticPmi = readSemanticPmiFromData(data, extractedSchema, faceIdByStepEntity);
    reportStageProgress('Complete', 1, 1);
    return result;
  });
  const splitReport: StepPatchSplitReport | null = resolved ? { ...resolved, splits: [...splits] } : null;
  if (splitReport) options.onPatchSplitReport?.(splitReport);
  const healReport: HealBrepResult | null = options.autoHeal
    ? healBrep(brep, options.autoHeal === true ? {} : options.autoHeal)
    : null;
  const finalBrep = healReport ? healReport.brep : brep;
  const checkReport = healReport ? healReport.checkReport : checkBrep(finalBrep);
  const failingEdgeIndices = extractFailingEdgeIndices(finalBrep, checkReport, 8);
  const validation: StepImportValidationReport = {
    valid: checkReport.valid,
    issues: checkReport.issues,
    failingEdgeIndices,
    diagnostic: buildStepBrepCheckDiagnostic(finalBrep, checkReport),
  };
  return { brep: finalBrep, splitReport, offsetApproximations, presentationLosses, flatnessPmi: pmiReport.flatness, pmiReport, semanticPmi, validation, healReport };
}

/** Internal solid/mesh importer for a whole STEP file or a specific product definition's solid/mesh subset. */
export function importStepSolidsFromData(
  data: Map<number, Entity>,
  id: string,
  filter?: { readonly solids?: ReadonlySet<number>; readonly meshes?: ReadonlySet<number> },
  splitCollector?: SplitCollector,
  offsetApproximations?: StepOffsetApproximationEntry[],
  faceIdByStepEntity?: Map<number, string>,
): Brep {
  const requireRadianCone = checkConeAngleUnits(data);
  let trackOffsets = false; for (const entity of data.values()) if (entity.type === 'OFFSET_SURFACE') { trackOffsets = true; break; }
  const get = (v: Value | undefined): Entity => { if (!v || typeof v !== 'object' || !('ref' in v)) refuse('expected a reference'); const e = data.get((v as { ref: number }).ref); if (!e) refuse(`#${(v as { ref: number }).ref} is missing`); return e!; };
  const refNo = (v: Value | undefined): number => {
    if (!v || typeof v !== 'object' || !('ref' in v) || typeof (v as { ref: unknown }).ref !== 'number') return refuse('expected an entity reference');
    return (v as { ref: number }).ref;
  };
  const num = (v: Value | undefined): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return refuse('expected a finite numeric attribute');
    return v;
  };
  const list = (v: Value | undefined): Value[] => {
    if (!Array.isArray(v)) return refuse('expected a list attribute');
    return v;
  };
  const flag = (v: Value | undefined): boolean => {
    if (!v || typeof v !== 'object' || !('enum' in v) || ((v as { enum: unknown }).enum !== 'T' && (v as { enum: unknown }).enum !== 'F')) {
      return refuse('expected a STEP boolean (.T. or .F.)');
    }
    return (v as { enum: string }).enum === 'T';
  };
  const splineParts = (e: Entity, kind: 'CURVE' | 'SURFACE') => {
    if (!e.parts) return null;
    const baseType = `B_SPLINE_${kind}`, explicitType = `${baseType}_WITH_KNOTS`, rationalType = `RATIONAL_${baseType}`;
    const base = e.parts.filter(p => p.type === baseType);
    const knots = e.parts.filter(p => p.type === explicitType || p.type === `QUASI_UNIFORM_${kind}`
      || p.type === `UNIFORM_${kind}` || p.type === `BEZIER_${kind}`);
    const rational = e.parts.filter(p => p.type === rationalType);
    if (!base.length && !knots.length && !rational.length) return null;
    const subject = () => {
      for (const [number, entity] of data) if (entity === e) return `complex B-spline ${kind.toLowerCase()} #${number}`;
      return `complex B-spline ${kind.toLowerCase()}`;
    };
    if (!base.length) refuse(`${subject()} is missing its ${baseType} component`);
    if (base.length > 1 || rational.length > 1) refuse(`${subject()} has duplicate B-spline components`);
    if (!knots.length) refuse(`${subject()} is missing a knot-form component`);
    if (knots.length > 1) refuse(`${subject()} has conflicting or duplicate knot-form components`);
    const form = knots[0];
    if (form.type !== explicitType) {
      if (form.args.length) refuse(`${subject()} has malformed ${form.type} component attributes`);
      refuse(`${subject()} knot form ${form.type} is not supported yet`);
    }
    return { base: base[0].args, knots: form.args, weights: rational[0] };
  };
  const pointOf = (v: Value): Point => {
    const e = get(v);
    if (e.type !== 'CARTESIAN_POINT') refuse(`expected a point, found ${e.type}`);
    const p = list(e.args[1]);
    if (p.length !== 3) refuse(`CARTESIAN_POINT requires 3 coordinates, found ${p.length}`);
    return [num(p[0]), num(p[1]), num(p[2])];
  };
  const dirOf = (v: Value): Point => {
    const e = get(v);
    if (e.type !== 'DIRECTION') refuse(`expected a direction, found ${e.type}`);
    const p = list(e.args[1]);
    if (p.length !== 3) refuse(`DIRECTION requires 3 components, found ${p.length}`);
    const q: Point = [num(p[0]), num(p[1]), num(p[2])];
    if (!(len(q) > 0)) refuse('DIRECTION vector must be nonzero');
    return unit(q);
  };
  const frameOf = (v: Value): Frame => { const a = get(v).args; const z = a[2] === null ? [0, 0, 1] as Point : dirOf(a[2]); let x = a[3] === null || a[3] === undefined ? (Math.abs(z[0]) < 0.9 ? [1, 0, 0] as Point : [0, 1, 0] as Point) : dirOf(a[3]); x = unit(sub(x, scale(z, dot(x, z)))); return { o: pointOf(a[1]), x, y: cross(z, x), z }; };
  const offsetPoint = (v: Value, direction = false): Point => {
    const e = get(v), p = e.args[1];
    if (e.type !== (direction ? 'DIRECTION' : 'CARTESIAN_POINT') || !Array.isArray(p) || p.length !== 3) refuse('OFFSET_SURFACE requires finite three-dimensional frame values');
    for (const x of p as Value[]) if (typeof x !== 'number' || !Number.isFinite(x)) refuse('OFFSET_SURFACE requires finite three-dimensional frame values');
    const q = p as Point;
    if (direction && (!(len(q) > 0) || !Number.isFinite(len(q)))) refuse('OFFSET_SURFACE frame direction must be finite and nonzero');
    return q;
  };
  const offsetAxes = new WeakMap<Frame, Point>();
  const offsetFrameOf = (v: Value): Frame => {
    const e = get(v), a = e.args;
    if (e.type !== 'AXIS2_PLACEMENT_3D' || a.length !== 4) refuse('OFFSET_SURFACE requires AXIS2_PLACEMENT_3D');
    const o = offsetPoint(a[1]), rawAxis = a[2] === null ? [0, 0, 1] as Point : offsetPoint(a[2], true), z = unit(rawAxis);
    const rawX = a[3] === null ? (Math.abs(z[0]) < 0.9 ? [1, 0, 0] as Point : [0, 1, 0] as Point) : offsetPoint(a[3], true);
    const perpendicular = sub(rawX, scale(z, dot(rawX, z)));
    if (!(len(perpendicular) > 0) || !Number.isFinite(len(perpendicular))) refuse('OFFSET_SURFACE frame directions must not be parallel');
    const x = unit(perpendicular), y = cross(z, x);
    if (!(len(y) > 0) || !Number.isFinite(len(y))) refuse('OFFSET_SURFACE frame is degenerate');
    if (Math.abs(dot(x, z)) > 1e-12) refuse('OFFSET_SURFACE nearly parallel frame directions are not supported yet');
    const f = { o, x, y, z }; offsetAxes.set(f, rawAxis); return f;
  };

  // Vertices.
  const points = new Map<string, Point>();
  const vertexOf = (v: Value) => { const n = refNo(v), vid = `${id}_v${n}`; if (!points.has(vid)) points.set(vid, pointOf(get(v).args[1])); return vid; };

  // Edges, in their own direction (first vertex to second).
  const edges = new Map<string, IEdge>();
  const sourceCurves = new Map<string, Entity>();
  const sourceSenses = new Map<string, boolean>();
  const generatedEdges = new Set<string>();
  const isCurveWrapper = (e: Entity): boolean =>
    e.type === 'SURFACE_CURVE' || e.type === 'SEAM_CURVE' || e.type === 'TRIMMED_CURVE';
  const unwrapChain = (source: Value): { e: Entity; trimmed?: Entity } => {
    let ref = source, e = get(ref), trimmed: Entity | undefined;
    let seen: Set<Entity> | undefined;
    while (isCurveWrapper(e)) {
      seen ??= new Set();
      if (seen.has(e)) refuse(`cyclic curve wrapper #${refNo(ref)} (${e.type})`);
      seen.add(e);
      if (e.type === 'TRIMMED_CURVE') trimmed = e;
      ref = e.args[1];
      e = get(ref);
    }
    return { e, trimmed };
  };
  const offsetCurveChain = (raw: Entity, coneIdentity = false): { e: Entity; trimmed?: Entity } => {
    const seen = new Set<Entity>();
    let e = raw, trimmed: Entity | undefined;
    while (isCurveWrapper(e)) {
      if (seen.has(e) || seen.size >= 32) refuse('OFFSET_SURFACE boundary wrapper cycle or depth is not supported yet');
      if (coneIdentity) coneWrapper(e);
      if (e.type === 'TRIMMED_CURVE') trimmed = e;
      seen.add(e);
      e = get(e.args[1]);
    }
    return { e, trimmed };
  };
  const offsetCurveEntity = (raw: Entity, coneIdentity = false): Entity => offsetCurveChain(raw, coneIdentity).e;
  const trimParam = (trimList: Value): number | undefined => {
    if (!Array.isArray(trimList)) return undefined;
    for (const item of trimList) {
      if (item && typeof item === 'object' && 'type' in item && item.type === 'PARAMETER_VALUE' && Array.isArray(item.args) && typeof item.args[0] === 'number' && Number.isFinite(item.args[0])) {
        return item.args[0];
      }
    }
    return undefined;
  };
  const applyBsplineTrim = (c: Curve, trimmed: Entity | undefined, a?: Point, b?: Point): Curve => {
    if (!trimmed || trimmed.args.length < 5) return c;
    const t1 = trimParam(trimmed.args[2]), t2 = trimParam(trimmed.args[3]);
    if (t1 === undefined || t2 === undefined || Math.abs(t2 - t1) <= 1e-13) return c;
    const [dom0, dom1] = curveDomain(c), tLo = Math.min(t1, t2), tHi = Math.max(t1, t2), eps = 1e-12 * (dom1 - dom0);
    if (tLo < dom0 - eps || tHi > dom1 + eps) return c;
    const senseAgree = trimmed.args[4] && typeof trimmed.args[4] === 'object' && 'enum' in trimmed.args[4] ? (trimmed.args[4] as { enum: string }).enum !== 'F' : true;
    const pLo = Math.max(dom0, tLo), pHi = Math.min(dom1, tHi);
    const subCurve = (pLo <= dom0 + eps && pHi >= dom1 - eps) ? c : trimCurveDomainExact(c, pLo, pHi, `${c.id}_tr`);
    const forwardInDir = (t2 >= t1) === senseAgree;
    const oriented = forwardInDir ? subCurve : reverseCurve(subCurve);
    if (a && b) {
      const [o0, o1] = curveDomain(oriented);
      const errTrim = len(sub(evaluateCurve(oriented, o0), a)) + len(sub(evaluateCurve(oriented, o1), b));
      const errFull = len(sub(evaluateCurve(c, dom0), a)) + len(sub(evaluateCurve(c, dom1), b));
      if (errFull < 1e-6 && errTrim > errFull + 1e-6) return c;
    }
    return oriented;
  };
  const geoOf = (source: Value, a: Point, b: Point, same: boolean): Geo => {
    const { e, trimmed } = trackOffsets ? offsetCurveChain(get(source)) : unwrapChain(source);
    if (e.type === 'LINE') return { kind: 'line', p: a, q: b };
    if (e.type === 'CIRCLE' || e.type === 'ELLIPSE') {
      const f = frameOf(e.args[1]), ra = num(e.args[2]), rb = e.type === 'ELLIPSE' ? num(e.args[3]) : ra;
      if (!(ra > 0 && rb > 0)) refuse(`${e.type} radius must be positive`);
      const ang = (p: Point) => { const d = sub(p, f.o); return Math.atan2(dot(d, f.y) / rb, dot(d, f.x) / ra); };
      // The curve runs counter-clockwise about its axis; the edge with it (same) or against it.
      const t0 = ang(a); let sweep = same ? wrap(ang(b) - t0) : -wrap(t0 - ang(b));
      if (Math.abs(sweep) <= 1e-12) sweep = same ? TAU : -TAU; // a closed edge goes once round
      return { kind: 'conic', f, a: ra, b: rb, t0, sweep };
    }
    const rawCurve = bsplineOf(e);
    if (!rawCurve) return refuse(`${e.type} curves are not supported yet`);
    const c = same ? applyBsplineTrim(rawCurve, trimmed, a, b) : reverseCurve(applyBsplineTrim(rawCurve, trimmed, b, a));
    return { kind: 'curve', c };
  };
  function bsplineOf(e: Entity): Curve | null {
    let c: Curve | null = null;
    if (e.type === 'B_SPLINE_CURVE_WITH_KNOTS') {
      const g = e.args, degree = num(g[1]), controlPoints = list(g[2]).map(pointOf);
      c = { kind: 'curve', id: 'c', degree, controlPoints, knots: expand(list(g[7]).map(num), list(g[6]).map(num), degree, controlPoints.length), weights: controlPoints.map(() => 1) };
    } else {
      const parts = splineParts(e, 'CURVE');
      if (parts) {
        const { base: bc, knots: kn, weights: w } = parts, degree = num(bc[0]), controlPoints = list(bc[1]).map(pointOf);
        c = { kind: 'curve', id: 'c', degree, controlPoints, knots: expand(list(kn[1]).map(num), list(kn[0]).map(num), degree, controlPoints.length), weights: w ? list(w.args[0]).map(num) : controlPoints.map(() => 1) };
      }
    }
    if (c) {
      try { validateCurve(c); } catch (err) { refuse((err as Error).message); }
    }
    return c;
  }
  /** A swept curve; a line gives an analytic surface instead (a plane, cylinder or cone). */
  const sweptOf = (source: Value): Swept | { line: Point; dir: Point } => {
    const { e, trimmed } = unwrapChain(source);
    if (e.type === 'LINE') return { line: pointOf(e.args[1]), dir: dirOf(get(e.args[2]).args[1]) };
    if (e.type === 'CIRCLE' || e.type === 'ELLIPSE') {
      const ra = num(e.args[2]), rb = e.type === 'ELLIPSE' ? num(e.args[3]) : ra;
      if (!(ra > 0 && rb > 0)) refuse(`${e.type} radius must be positive`);
      return { kind: 'conic', f: frameOf(e.args[1]), a: ra, b: rb };
    }
    const rawCurve = bsplineOf(e);
    if (!rawCurve) return refuse(`surfaces swept by ${e.type} curves are not supported yet`);
    return { kind: 'curve', c: applyBsplineTrim(rawCurve, trimmed) };
  };
  type OffsetBasisKind = 'plane' | 'cylinder' | 'sphere' | 'cone' | 'torus' | 'bspline';
  const offsetPrimitive = (edge: Entity, basisKind: OffsetBasisKind, coneIdentity = false): void => {
    if (coneIdentity) coneEdge(edge, get);
    if (edge.args.length !== 5) refuse('OFFSET_SURFACE source EDGE_CURVE requires five attributes');
    for (let i = 1; i <= 2; i++) {
      const vertex = get(edge.args[i]);
      if (vertex.type !== 'VERTEX_POINT' || vertex.args.length !== 2) refuse('OFFSET_SURFACE source edge requires VERTEX_POINT endpoints');
      offsetPoint(vertex.args[1]);
    }
    const raw = offsetCurveEntity(get(edge.args[3]), coneIdentity), sense = edge.args[4];
    if (coneIdentity) conePrimitive(raw, get);
    if ((basisKind === 'sphere' || basisKind === 'torus') && raw.type !== 'CIRCLE') refuse(`OFFSET_SURFACE ${basisKind === 'sphere' ? 'spherical' : 'toroidal'} boundary ${raw.type} is not supported yet`);
    if (basisKind === 'cone' && raw.type !== 'LINE' && raw.type !== 'CIRCLE') refuse(`OFFSET_SURFACE conical boundary ${raw.type} is not supported yet`);
    if (!sense || typeof sense !== 'object' || !('enum' in sense) || sense.enum !== 'T' && sense.enum !== 'F') refuse('OFFSET_SURFACE source EDGE_CURVE same_sense must be BOOLEAN');
    if (raw.type === 'LINE') {
      offsetPoint(raw.args[1]); const v = get(raw.args[2]);
      if (v.type !== 'VECTOR' || typeof v.args[2] !== 'number' || !Number.isFinite(v.args[2]) || !(v.args[2] > 0)) refuse('OFFSET_SURFACE source LINE requires a finite positive vector');
      offsetPoint(v.args[1], true);
    } else if (raw.type === 'CIRCLE' || raw.type === 'ELLIPSE') {
      offsetFrameOf(raw.args[1]);
      for (let i = 2; i < (raw.type === 'CIRCLE' ? 3 : 4); i++) if (typeof raw.args[i] !== 'number' || !Number.isFinite(raw.args[i]) || !(raw.args[i] as number > 0)) refuse('OFFSET_SURFACE source conic requires finite positive radii');
    } else if (!(basisKind === 'bspline' && bsplineOf(raw) !== null)) {
      refuse(`OFFSET_SURFACE boundary ${raw.type} is not supported yet`);
    }
  };
  const edgeOf = (v: Value, offsetBasis?: OffsetBasisKind, coneIdentity = false): IEdge => {
    const n = refNo(v), eid = `${id}_e${n}`; let x = edges.get(eid);
    const e = get(v); if (e.type !== 'EDGE_CURVE') refuse(`${e.type} edges are not supported`);
    if (offsetBasis) offsetPrimitive(e, offsetBasis, coneIdentity);
    if (x) return x;
    const a = vertexOf(e.args[1]), b = vertexOf(e.args[2]);
    x = { id: eid, geo: geoOf(e.args[3], points.get(a)!, points.get(b)!, flag(e.args[4])), v: [a, b], ...(e.args[0] ? { name: e.args[0] as string } : {}) };
    if (trackOffsets) { sourceCurves.set(eid, offsetCurveEntity(get(e.args[3]))); sourceSenses.set(eid, flag(e.args[4])); }
    edges.set(eid, x); return x;
  };

  // Surfaces.
  // File distance accuracy is scanned upfront so NURBS offset fitting uses declared model precision when present.
  let accuracy = 0;
  for (const e of data.values()) {
    if (e.type === 'UNCERTAINTY_MEASURE_WITH_UNIT' && e.args[2] === 'distance_accuracy_value') {
      const m = e.args[0] as { type?: string; args?: Value[] } | number;
      const x = typeof m === 'number' ? m : Array.isArray(m?.args) ? m.args[0] as number : NaN;
      if (Number.isFinite(x)) accuracy = Math.max(accuracy, x);
    }
  }
  interface NurbsOffsetMeta { readonly result: NurbsOffsetSurfaceResult; readonly basisType: string; readonly distance: number }
  const offsetDefinitions = new Set<SurfDef>(), offsetPatches = new Map<Surface, OffsetSupport>();
  const offsetBasisKinds = new Map<SurfDef, OffsetBasisKind>();
  const nurbsOffsets = new Map<SurfDef, NurbsOffsetMeta>(), nurbsOffsetPatches = new Map<Surface, NurbsOffsetMeta>();
  const coneIdentities = new Set<SurfDef>(), coneIdentityPatches = new WeakSet<Surface>();
  const bsplineSurfaceOf = (e: Entity): Surface | null => {
    let s: Surface | null = null;
    if (e.type === 'B_SPLINE_SURFACE_WITH_KNOTS') {
      const g = e.args, degreeU = num(g[1]), degreeV = num(g[2]), rows = list(g[3]).map(r => list(r).map(pointOf));
      const cpU = rows.length, cpV = rows[0]?.length ?? 0;
      s = { kind: 'surface', id: 's', degreeU, degreeV, controlPoints: rows, knotsU: expand(list(g[10]).map(num), list(g[8]).map(num), degreeU, cpU), knotsV: expand(list(g[11]).map(num), list(g[9]).map(num), degreeV, cpV), weights: rows.map(r => r.map(() => 1)) };
    } else {
      const spline = splineParts(e, 'SURFACE');
      if (spline) {
        const { base: bs, knots: kn, weights: w } = spline, degreeU = num(bs[0]), degreeV = num(bs[1]), rows = list(bs[2]).map(r => list(r).map(pointOf));
        const cpU = rows.length, cpV = rows[0]?.length ?? 0;
        s = { kind: 'surface', id: 's', degreeU, degreeV, controlPoints: rows, knotsU: expand(list(kn[2]).map(num), list(kn[0]).map(num), degreeU, cpU), knotsV: expand(list(kn[3]).map(num), list(kn[1]).map(num), degreeV, cpV), weights: w ? list(w.args[0]).map(r => list(r).map(num)) : rows.map(r => r.map(() => 1)) };
      }
    }
    if (s) {
      try { validateSurface(s); } catch (err) { refuse((err as Error).message); }
    }
    return s;
  };
  const surfDefOf = (e: Entity, solid: number): SurfDef => {
    if (e.type === 'OFFSET_SURFACE') {
      if (e.args.length !== 4 || typeof e.args[0] !== 'string' || typeof e.args[2] !== 'number' || !Number.isFinite(e.args[2])) refuse('OFFSET_SURFACE requires a string name, finite numeric distance and four attributes');
      const logical = e.args[3];
      if (!logical || typeof logical !== 'object' || !('enum' in logical) || !['T', 'F', 'U'].includes(logical.enum)) refuse('OFFSET_SURFACE self_intersect must be LOGICAL T, F or U');
      const base = get(e.args[1]);
      if (base.type === 'CONICAL_SURFACE' && e.zeroOffsetDistance) {
        requireRadianCone(solid);
        coneRecord(base, 'CONICAL_SURFACE', 4); coneFrame(base.args[1], get);
        const r = base.args[2], angle = base.args[3];
        if (typeof r !== 'number' || !Number.isFinite(r) || typeof angle !== 'number' || !Number.isFinite(angle)) refuse('OFFSET_SURFACE exact-zero cone requires finite radius and semi-angle');
        const radius = r as number, semi = angle as number;
        if (!(radius > 0) || !(semi > 0 && semi < Math.PI / 2)) coneIdentityUnsupported('a positive reference radius and semi-angle between zero and pi/2 are required');
        offsetFrameOf(base.args[1]); // Validate, but retain the legacy construction's normalization order.
        const sd: Extract<SurfDef, { kind: 'cone' }> = { kind: 'cone', f: frameOf(base.args[1]), r: num(base.args[2]), tan: Math.tan(num(base.args[3])) };
        if (!Number.isFinite(sd.tan) || !(sd.tan > 0)) coneIdentityUnsupported('the cone slope is not finite and positive');
        offsetDefinitions.add(sd); offsetBasisKinds.set(sd, 'cone'); coneIdentities.add(sd); return sd;
      }
      const distance = e.args[2] as number;
      if (base.type === 'CONICAL_SURFACE') {
        if (distance === 0) refuse('OFFSET_SURFACE basis CONICAL_SURFACE is not supported yet (nonzero distance underflowed to zero in binary64)');
        requireRadianCone(solid);
        if (base.args.length !== 4) refuse('OFFSET_SURFACE basis has invalid attributes');
        const f = offsetFrameOf(base.args[1]), radiusVal = base.args[2], angleVal = base.args[3];
        if (typeof radiusVal !== 'number' || !Number.isFinite(radiusVal) || !(radiusVal > 0)) return refuse('OFFSET_SURFACE cone basis radius must be finite and positive');
        if (typeof angleVal !== 'number' || !Number.isFinite(angleVal) || !(angleVal > 0 && angleVal < Math.PI / 2)) return refuse('OFFSET_SURFACE cone basis semi-angle must lie in (0, pi/2)');
        const radius = radiusVal, angle = angleVal;
        const tan = Math.tan(angle), result = radius + distance / Math.cos(angle);
        if (!Number.isFinite(tan) || !(tan > 0) || !Number.isFinite(result)) refuse('OFFSET_SURFACE cone offset geometry is not finite');
        const sd: ConeOffsetSupport = { kind: 'cone', f, r: result, tan, input: { origin: f.o, axis: offsetAxes.get(f)!, distance, radius, angle } };
        offsetDefinitions.add(sd); offsetBasisKinds.set(sd, 'cone'); return sd;
      }
      if (base.type === 'TOROIDAL_SURFACE') {
        if (base.args.length !== 4) refuse('OFFSET_SURFACE basis has invalid attributes');
        const f = offsetFrameOf(base.args[1]), majorVal = base.args[2], minorVal = base.args[3];
        if (typeof majorVal !== 'number' || !Number.isFinite(majorVal) || !(majorVal > 0) || typeof minorVal !== 'number' || !Number.isFinite(minorVal) || !(minorVal > 0)) return refuse('OFFSET_SURFACE torus basis radii must be finite and positive');
        const majorRadius = majorVal, minorRadius = minorVal;
        if (!(majorRadius > minorRadius)) refuse('OFFSET_SURFACE torus basis requires major radius larger than minor radius (not supported yet)');
        const result = minorRadius + distance;
        if (!Number.isFinite(result) || !(result > 0)) refuse('OFFSET_SURFACE torus minor radius at or beyond collapse is not supported yet');
        if (!(majorRadius > result)) refuse('OFFSET_SURFACE torus offset reaches spindle self-intersection (not supported yet)');
        const sd: TorusOffsetSupport = { kind: 'torus', f, R: majorRadius, r: result, input: { origin: f.o, axis: offsetAxes.get(f)!, distance, majorRadius, minorRadius } };
        offsetDefinitions.add(sd); offsetBasisKinds.set(sd, 'torus'); return sd;
      }
      if (base.type === 'PLANE' || base.type === 'CYLINDRICAL_SURFACE' || base.type === 'SPHERICAL_SURFACE') {
        if (base.args.length !== (base.type === 'PLANE' ? 2 : 3)) refuse('OFFSET_SURFACE basis has invalid attributes');
        const f = offsetFrameOf(base.args[1]);
        const input = { origin: f.o, axis: offsetAxes.get(f)!, distance }; let sd: OffsetSupport;
        if (base.type === 'PLANE') {
          const o = add(f.o, scale(f.z, distance));
          if (!o.every(Number.isFinite)) refuse('OFFSET_SURFACE plane origin is not finite');
          sd = { kind: 'plane', f: { ...f, o }, input };
          offsetBasisKinds.set(sd, 'plane');
        } else if (base.type === 'SPHERICAL_SURFACE') {
          const value = base.args[2];
          if (typeof value !== 'number' || !Number.isFinite(value) || !(value > 0)) refuse('OFFSET_SURFACE sphere basis radius must be finite and positive');
          const r = value as number, result = r + distance;
          if (!Number.isFinite(result) || !(result > 0)) refuse('OFFSET_SURFACE sphere radius at or beyond collapse is not supported yet');
          sd = { kind: 'sphere', f, r: result, input: { ...input, radius: r } };
          offsetBasisKinds.set(sd, 'sphere');
        } else {
          const value = base.args[2];
          if (typeof value !== 'number' || !Number.isFinite(value) || !(value > 0)) refuse('OFFSET_SURFACE cylinder basis radius must be finite and positive');
          const r = value as number, result = r + distance;
          if (!Number.isFinite(result) || !(result > 0)) refuse('OFFSET_SURFACE cylinder radius at or beyond collapse is not supported yet');
          sd = { kind: 'cylinder', f, r: result, input: { ...input, radius: r } };
          offsetBasisKinds.set(sd, 'cylinder');
        }
        // self_intersect is advisory; ADVANCED_FACE.same_sense does not change the offset sign.
        offsetDefinitions.add(sd); return sd;
      }
      const baseSurface = bsplineSurfaceOf(base);
      if (baseSurface) {
        const result = buildNurbsOffsetSurface(baseSurface, distance, (e.args[0] as string) || base.type, accuracy > 0 ? accuracy : undefined);
        const sd: SurfDef = { kind: 'bspline', s: result.surface };
        nurbsOffsets.set(sd, { result, basisType: base.type, distance });
        offsetDefinitions.add(sd); offsetBasisKinds.set(sd, 'bspline'); return sd;
      }
      refuse(`OFFSET_SURFACE basis ${base.type} is not supported yet`);
    }
    if (e.type === 'PLANE') return { kind: 'plane', f: frameOf(e.args[1]) };
    if (e.type === 'CYLINDRICAL_SURFACE') {
      const r = num(e.args[2]);
      if (!(r > 0)) refuse('CYLINDRICAL_SURFACE radius must be positive');
      return { kind: 'cylinder', f: frameOf(e.args[1]), r };
    }
    if (e.type === 'CONICAL_SURFACE') {
      requireRadianCone(solid);
      const r = num(e.args[2]), semiAngle = num(e.args[3]), tan = Math.tan(semiAngle);
      if (!(r >= 0) || !Number.isFinite(tan) || Math.abs(semiAngle) <= 0 || Math.abs(semiAngle) >= Math.PI / 2) {
        refuse('CONICAL_SURFACE radius or semi-angle is invalid');
      }
      return { kind: 'cone', f: frameOf(e.args[1]), r, tan };
    }
    if (e.type === 'SPHERICAL_SURFACE') {
      const r = num(e.args[2]);
      if (!(r > 0)) refuse('SPHERICAL_SURFACE radius must be positive');
      return { kind: 'sphere', f: frameOf(e.args[1]), r };
    }
    if (e.type === 'TOROIDAL_SURFACE') {
      const R = num(e.args[2]), r = num(e.args[3]);
      if (!(R > 0 && r > 0)) refuse('TOROIDAL_SURFACE radii must be positive');
      return { kind: 'torus', f: frameOf(e.args[1]), R, r };
    }
    const bspline = bsplineSurfaceOf(e);
    if (bspline) return { kind: 'bspline', s: bspline };
    if (e.type === 'SURFACE_OF_LINEAR_EXTRUSION') {
      const vec = get(e.args[2]), d = scale(dirOf(vec.args[1]), 1), w = sweptOf(e.args[1]);
      // σ = C(u) + v·V with V the vector (its magnitude scales v only: the patch spans the face).
      if ('line' in w) { const x = unit(w.dir), z = unit(cross(x, d)); if (!(len(cross(x, d)) > 1e-9)) refuse('an extrusion of a line along itself'); return { kind: 'plane', f: { o: w.line, x, y: cross(z, x), z } }; }
      return { kind: 'extrusion', swept: w, d };
    }
    if (e.type === 'SURFACE_OF_REVOLUTION') {
      const ax = get(e.args[2]), o = pointOf(ax.args[1]), z = ax.args[2] === null ? [0, 0, 1] as Point : dirOf(ax.args[2]), w = sweptOf(e.args[1]);
      // The meridian the curve lies in: from its points off the axis.
      const probe: Point[] = 'line' in w ? [w.line, add(w.line, w.dir)] : w.kind === 'curve' ? w.c.controlPoints as Point[] : [0, 1, 2, 3].map(k => sweptAt(w, k * Math.PI / 2));
      const radial = (p: Point) => { const q = sub(p, o); return sub(q, scale(z, dot(q, z))); };
      const far = probe.map(radial).reduce((m, r) => len(r) > len(m) ? r : m, [0, 0, 0] as Point);
      if (!(len(far) > 1e-9)) refuse('a surface of revolution of a curve on its axis');
      const x = unit(far), y = cross(z, x), size = Math.max(1, ...probe.map(p => len(sub(p, o))));
      if (probe.some(p => Math.abs(dot(radial(p), y)) > 1e-7 * size)) refuse('a surface of revolution of a curve off a plane through its axis is not supported yet');
      const f: Frame = { o, x, y, z };
      if ('line' in w) {
        // A line turned about the axis: a cylinder (parallel) or a cone.
        const dir = dot(w.dir, z) < 0 ? scale(w.dir, -1) : w.dir, along = dot(dir, z), q = sub(w.line, o);
        if (Math.abs(along) < 1e-9) refuse('a surface of revolution of a line square to its axis (a plane ring) is not supported yet');
        const t = -dot(q, z) / along, foot = add(w.line, scale(dir, t)), r = dot(sub(foot, o), x), slope = dot(dir, x) / along;
        const fr: Frame = { o, x, y, z };
        return Math.abs(slope) < 1e-12 ? { kind: 'cylinder', f: fr, r } : { kind: 'cone', f: fr, r, tan: slope };
      }
      return { kind: 'revolution', swept: w, f };
    }
    return refuse(`${e.type} surfaces are not supported yet`);
  };

  // Faces and bodies.
  const faces: IFace[] = [];
  const colours = readSurfaceColours(data);
  const faceOf = (v: Value, k: number, solid: number): IFace => {
    const e = get(v); if (e.type !== 'ADVANCED_FACE' && e.type !== 'FACE_SURFACE') refuse(`${e.type} faces are not supported`);
    const sd = surfDefOf(get(e.args[2]), solid), offset = offsetDefinitions.has(sd), coneIdentity = coneIdentities.has(sd);
    const offsetBasis = offset ? offsetBasisKinds.get(sd) : undefined;
    if (coneIdentity) { coneRecord(e, e.type, 4); if (!Array.isArray(e.args[1])) refuse('OFFSET_SURFACE exact-zero cone face requires a bound list'); }
    if (offset) {
      const sense = e.args[3];
      if (!sense || typeof sense !== 'object' || !('enum' in sense) || sense.enum !== 'T' && sense.enum !== 'F') refuse('OFFSET_SURFACE face same_sense must be BOOLEAN T or F');
    }
    const loops: ILoop[] = [];
    const vertexLoopInfos: { vid: string; outer: boolean }[] = [];
    for (const bv of list(e.args[1])) {
      const b = get(bv), loop = get(b.args[1]);
      if (coneIdentity) {
        if (b.type !== 'FACE_OUTER_BOUND' || loop.type !== 'EDGE_LOOP') coneIdentityUnsupported('one FACE_OUTER_BOUND with an EDGE_LOOP is required');
        coneRecord(b, 'FACE_OUTER_BOUND', 3); coneBoolean(b.args[2]); coneRecord(loop, 'EDGE_LOOP', 2);
        if (!Array.isArray(loop.args[1])) refuse('OFFSET_SURFACE exact-zero cone loop requires an oriented edge list');
      }
      if (loop.type === 'VERTEX_LOOP') {
        if (loop.args.length !== 2) refuse('VERTEX_LOOP requires a name and a VERTEX_POINT');
        vertexLoopInfos.push({ vid: vertexOf(loop.args[1]), outer: b.type === 'FACE_OUTER_BOUND' });
        continue;
      }
      if (loop.type !== 'EDGE_LOOP') refuse(`${loop.type} bounds are not supported yet`);
      let uses = list(loop.args[1]).map(ov => { const o = get(ov); if (coneIdentity) { coneRecord(o, 'ORIENTED_EDGE', 5); coneBoolean(o.args[4]); if (o.args[1] !== DERIVED || o.args[2] !== DERIVED) refuse('OFFSET_SURFACE exact-zero cone ORIENTED_EDGE endpoints must be derived'); } return { edge: edgeOf(o.args[3], offsetBasis, coneIdentity).id, fwd: flag(o.args[4]) }; });
      if (!flag(b.args[2])) uses = [...uses].reverse().map(u => ({ edge: u.edge, fwd: !u.fwd }));
      loops.push({ outer: b.type === 'FACE_OUTER_BOUND', uses });
    }
    const vertexPoles: string[] = [], bsplinePoles: string[] = [];
    for (const info of vertexLoopInfos) {
      // A VERTEX_LOOP may carry the FACE_OUTER_BOUND role (OCCT writes one for closed bi-polar B-spline
      // ellipsoids): on a singular carrier the outer/inner label of a point bound is not meaningful, and the
      // validator below still refuses a VERTEX_LOOP that is not a true surface singularity.
      const { keepPole } = validateVertexLoopOnSurface(
        sd,
        points.get(info.vid)!,
        info.vid,
        loops,
        edges,
        accuracy > 1e-6 ? accuracy : 1e-6,
        (e.args[0] as string) || `face_${k}`,
      );
      if (keepPole && !vertexPoles.includes(info.vid)) vertexPoles.push(info.vid);
      if (sd.kind === 'bspline' && !bsplinePoles.includes(info.vid)) bsplinePoles.push(info.vid);
    }
    if (coneIdentity) coneFrustumLoop(loops, edges);
    if (loops.length && !loops.some(l => l.outer)) loops[0].outer = true;
    const faceEntityRef = refNo(v);
    const faceId = `${id}_f${k}_${faceEntityRef}`;
    return {
      color: colours.get(faceEntityRef),
      id: faceId,
      sd,
      same: flag(e.args[3]),
      loops,
      ...(vertexPoles.length ? { vertexPoles } : {}),
      ...(bsplinePoles.length && !loops.length ? { bsplinePoles } : {}),
      ...(e.args[0] ? { name: e.args[0] as string } : {}),
    };
  };
  const bodies: { color?: string; id: string; kind: 'solid' | 'sheet'; shells: { id: string; ref: number; closed: boolean; voidShell: boolean; flip: boolean; faces: IFace[] }[] }[] = [];
  let k = 0;
  let solidIdx = 0;
  let totalSolids = 0;
  const isBrepShapeType = (t: string) => t === 'MANIFOLD_SOLID_BREP' || t === 'BREP_WITH_VOIDS' || t === 'SHELL_BASED_SURFACE_MODEL';
  for (const [n, e] of data) {
    if (isBrepShapeType(e.type) && (!filter?.solids || filter.solids.has(n))) totalSolids++;
  }
  for (const [n, e] of data) {
    if (!isBrepShapeType(e.type)) continue;
    if (filter?.solids && !filter.solids.has(n)) continue;
    throwIfCancelled();
    reportStageProgress('Importing STEP solids', solidIdx++, Math.max(1, totalSolids));
    if (e.type === 'SHELL_BASED_SURFACE_MODEL') {
      const shellRefs = e.args[1];
      if (!Array.isArray(shellRefs) || shellRefs.length === 0) refuse(`SHELL_BASED_SURFACE_MODEL #${n} requires at least one shell`);
      const usedShells = new Set<number>(), usedFaces = new Set<number>();
      const shells = list(shellRefs).map((sv, si) => {
        let raw = sv, shell = get(sv), flip = false;
        if (shell.type === 'ORIENTED_OPEN_SHELL' || shell.type === 'ORIENTED_CLOSED_SHELL') {
          const expectedBase = shell.type === 'ORIENTED_OPEN_SHELL' ? 'OPEN_SHELL' : 'CLOSED_SHELL';
          const orientation = shell.args[3];
          if (shell.args.length !== 4 || shell.args[1] !== DERIVED || !orientation || typeof orientation !== 'object' || !('enum' in orientation) || (orientation.enum !== 'T' && orientation.enum !== 'F')) {
            return refuse(`${shell.type} #${refNo(sv)} requires a derived face set and boolean orientation`);
          }
          flip = orientation.enum === 'F';
          raw = shell.args[2];
          shell = get(raw);
          if (shell.type !== expectedBase) refuse(`oriented shell #${refNo(sv)} must reference a plain ${expectedBase}; nested wrappers are not supported`);
        }
        if (shell.type !== 'OPEN_SHELL' && shell.type !== 'CLOSED_SHELL') refuse(`${shell.type} is not supported in SHELL_BASED_SURFACE_MODEL #${n}`);
        const closed = shell.type === 'CLOSED_SHELL';
        const ref = refNo(raw), shellFaces = shell.args[1];
        if (usedShells.has(ref)) refuse(`SHELL_BASED_SURFACE_MODEL #${n} references ${shell.type} #${ref} more than once`);
        usedShells.add(ref);
        if (!Array.isArray(shellFaces) || shellFaces.length === 0) return refuse(`${shell.type} #${ref} requires a non-empty face set`);
        const fs = shellFaces.map(fv => {
          const f = faceOf(fv, k++, n);
          if (usedFaces.has(refNo(fv))) refuse(`SHELL_BASED_SURFACE_MODEL #${n} references face #${refNo(fv)} more than once`);
          usedFaces.add(refNo(fv));
          faces.push(f);
          return f;
        });
        return { id: `${id}_sh${n}_${si}`, ref, closed, voidShell: false, flip, faces: fs };
      });
      bodies.push({ color: colours.get(n), id: `${id}_b${n}`, kind: 'sheet', shells });
      continue;
    }
    const hasVoids = e.type === 'BREP_WITH_VOIDS';
    const voids = e.args[2];
    if (hasVoids && (!Array.isArray(voids) || voids.length === 0)) refuse(`BREP_WITH_VOIDS #${n} requires at least one void shell`);
    const usedShells = new Set<number>(), usedFaces = new Set<number>();
    const shells = [e.args[1], ...(hasVoids ? list(voids) : [])].map((sv, si) => {
      const voidShell = si !== 0;
      let raw = sv, shell = get(sv);
      if (voidShell) {
        if (shell.type !== 'ORIENTED_CLOSED_SHELL') refuse(`BREP_WITH_VOIDS #${n} requires ORIENTED_CLOSED_SHELL for each void`);
        const orientation = shell.args[3];
        if (shell.args.length !== 4 || shell.args[1] !== DERIVED || !orientation || typeof orientation !== 'object' || !('enum' in orientation) || orientation.enum !== 'F') {
          refuse(`ORIENTED_CLOSED_SHELL #${refNo(sv)} void requires a derived face set and orientation .F.`);
        }
        raw = shell.args[2];
        shell = get(raw);
        if (shell.type !== 'CLOSED_SHELL') refuse(`ORIENTED_CLOSED_SHELL #${refNo(sv)} must reference a plain CLOSED_SHELL; nested wrappers are not supported`);
      }
      if (shell.type !== 'CLOSED_SHELL') refuse(`${shell.type} is not supported for an outer shell`);
      const ref = refNo(raw), shellFaces = shell.args[1];
      if (usedShells.has(ref)) refuse(`BREP_WITH_VOIDS #${n} references CLOSED_SHELL #${ref} more than once`);
      usedShells.add(ref);
      if (!Array.isArray(shellFaces) || shellFaces.length === 0) return refuse(`CLOSED_SHELL #${ref} requires a non-empty face set`);
      // (One at a time: a big file's faces spread into one call would overflow the stack.)
      const fs = shellFaces.map(fv => {
        const f = faceOf(fv, k++, n);
        if (hasVoids && usedFaces.has(refNo(fv))) refuse(`BREP_WITH_VOIDS #${n} references face #${refNo(fv)} more than once`);
        if (hasVoids) usedFaces.add(refNo(fv));
        faces.push(f);
        return f;
      });
      return { id: `${id}_sh${n}_${si}`, ref, closed: true, voidShell, flip: voidShell, faces: fs };
    });
    bodies.push({ color: colours.get(n), id: `${id}_b${n}`, kind: 'solid', shells });
  }
  // AP242 tessellated bodies (R3.5): facet faces, beside the B-rep solids (a convergent file holds both).
  const meshes = tessellatedBreps(data, id, filter?.meshes);
  if (!bodies.length) { if (meshes.length) return meshes.length === 1 ? meshes[0] : renumberDuplicateNames(mergeBreps(meshes, { family: 'step', id })); refuse('no solid (MANIFOLD_SOLID_BREP, TESSELLATED_SOLID) in the file'); }

  // Map each edge id to the live loops referencing it so splitEdge updates only affected loops in O(1) amortized time.
  const edgeToLoops = new Map<string, Set<ILoop>>();
  const indexLoop = (l: ILoop) => {
    for (const us of l.uses) {
      let set = edgeToLoops.get(us.edge);
      if (!set) { set = new Set(); edgeToLoops.set(us.edge, set); }
      set.add(l);
    }
  };
  const unindexLoop = (l: ILoop) => {
    for (const us of l.uses) {
      const set = edgeToLoops.get(us.edge);
      if (set) { set.delete(l); if (set.size === 0) edgeToLoops.delete(us.edge); }
    }
  };
  for (const f of faces) for (const l of f.loops) indexLoop(l);

  // Splitting an edge at a fraction: a new vertex, two edges, every use replaced in loop order.
  let fresh = 0;
  const splitEdge = (eid: string, u: number): string => {
    const e = edges.get(eid)!, x = geoAt(e.geo, u), vid = `${id}_sv${fresh++}`;
    points.set(vid, x);
    const a: IEdge = { id: `${eid}_a${fresh}`, geo: geoPart(e.geo, 0, u, points.get(e.v[0])!, x), v: [e.v[0], vid], ...(e.name ? { name: e.name } : {}) };
    const b: IEdge = { id: `${eid}_b${fresh}`, geo: geoPart(e.geo, u, 1, x, points.get(e.v[1])!), v: [vid, e.v[1]], ...(e.name ? { name: e.name } : {}) };
    edges.delete(eid); edges.set(a.id, a); edges.set(b.id, b);
    const source = sourceCurves.get(eid);
    if (source) { sourceCurves.set(a.id, source); sourceCurves.set(b.id, source); sourceSenses.set(a.id, sourceSenses.get(eid)!); sourceSenses.set(b.id, sourceSenses.get(eid)!); }
    if (generatedEdges.has(eid)) { generatedEdges.add(a.id); generatedEdges.add(b.id); }
    const affected = edgeToLoops.get(eid);
    if (affected) {
      edgeToLoops.delete(eid);
      const aLoops = new Set<ILoop>(), bLoops = new Set<ILoop>();
      for (const l of affected) {
        const nextUses: IUse[] = [];
        for (const us of l.uses) {
          if (us.edge !== eid) nextUses.push(us);
          else if (us.fwd) nextUses.push({ edge: a.id, fwd: true }, { edge: b.id, fwd: true });
          else nextUses.push({ edge: b.id, fwd: false }, { edge: a.id, fwd: false });
        }
        l.uses = nextUses;
        aLoops.add(l);
        bLoops.add(l);
      }
      edgeToLoops.set(a.id, aLoops);
      edgeToLoops.set(b.id, bLoops);
    }
    return vid;
  };



  const replaceFaces = (replacements: ReadonlyMap<IFace, readonly IFace[]>): void => {
    if (!replacements.size) return;
    const nextFaces: IFace[] = [];
    for (const f of faces) {
      const rep = replacements.get(f);
      if (rep) nextFaces.push(...rep);
      else nextFaces.push(f);
    }
    faces.length = 0;
    for (const f of nextFaces) faces.push(f);
    for (const b of bodies) {
      for (const sh of b.shells) {
        if (!sh.faces.some(f => replacements.has(f))) continue;
        const nextShellFaces: IFace[] = [];
        for (const f of sh.faces) {
          const rep = replacements.get(f);
          if (rep) nextShellFaces.push(...rep);
          else nextShellFaces.push(f);
        }
        sh.faces = nextShellFaces;
      }
    }
  };

  // Closed bi-polar B-spline faces bounded only by VERTEX_LOOPs (OCCT ellipsoids, ovoids, spheroids): two exact
  // seam-free halves joined along two meridians, the poles as shared vertices.
  {
    const bipolarReplacements = new Map<IFace, IFace[]>();
    for (const f of faces) {
      if (f.sd.kind !== 'bspline' || f.loops.length || !f.bsplinePoles?.length) continue;
      const S = f.sd.s;
      let size = 1;
      for (const row of S.controlPoints) for (const p of row) size = Math.max(size, Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]));
      const tol = Math.max(accuracy > 1e-6 ? accuracy : 1e-6, 1e-7 * size);
      const split = splitClosedBipolarSurface(S, tol, `${f.id}_bp`);
      if (!split) { refuse(`B_SPLINE_SURFACE face ${f.name ?? f.id} bounded only by VERTEX_LOOPs must close in one direction and collapse to a pole at both ends of the other`); continue; }
      const poleVertex = (p: Point, k: number): string => {
        const hit = f.bsplinePoles!.find(vid => len(sub(points.get(vid)!, p)) <= tol * 10);
        if (hit) return hit;
        const vid = `${f.id}_pole${k}`;
        points.set(vid, p);
        return vid;
      };
      const v0 = poleVertex(split.poles[0], 0), v1 = poleVertex(split.poles[1], 1);
      if (v0 === v1) refuse(`B_SPLINE_SURFACE face ${f.name ?? f.id} has coincident poles`);
      const e0 = `${f.id}_bpm0`, e1 = `${f.id}_bpm1`;
      edges.set(e0, { id: e0, geo: { kind: 'curve', c: split.meridians[0] }, v: [v0, v1] });
      edges.set(e1, { id: e1, geo: { kind: 'curve', c: split.meridians[1] }, v: [v0, v1] });
      if (trackOffsets) { generatedEdges.add(e0); generatedEdges.add(e1); }
      // Counter-clockwise in (u, v) about Su × Sv: half A runs up its um meridian and down u0; half B up u1 (≡ u0) and
      // down um. A transposed patch reverses Su × Sv, and same_sense .F. reverses the face against it.
      const same = split.transposed ? !f.same : f.same;
      const halfFace = (k: 0 | 1, uses: IUse[]): IFace => {
        const res: IFace = {
          ...f,
          id: `${f.id}_${k ? 'b' : 'a'}`,
          sd: { kind: 'bspline', s: split.halves[k] },
          same,
          loops: [{ outer: true, uses }],
          ...(f.name ? { name: `${f.name}#${k + 1}` } : {}),
        };
        delete res.bsplinePoles;
        return res;
      };
      const A = halfFace(0, same ? [{ edge: e1, fwd: true }, { edge: e0, fwd: false }] : [{ edge: e0, fwd: true }, { edge: e1, fwd: false }]);
      const B = halfFace(1, same ? [{ edge: e0, fwd: true }, { edge: e1, fwd: false }] : [{ edge: e1, fwd: true }, { edge: e0, fwd: false }]);
      for (const l of [...A.loops, ...B.loops]) indexLoop(l);
      bipolarReplacements.set(f, [A, B]);
    }
    replaceFaces(bipolarReplacements);
  }

  // Seams and periodic closed carriers (seamed faces, seam holes, two-pole/cap faces, multi-seam toruses).
  const periodicCtx = {
    edges,
    points,
    trackOffsets,
    generatedEdges,
    edgeToLoops,
    indexLoop,
    unindexLoop,
    splitEdge,
    turnedGeo: turned,
    reverseCurve,
    sweptAt,
    sweptCurve,
    nextId: (prefix: string) => (!edges.has(prefix) ? prefix : `${prefix}_${fresh++}`),
  };
  const periodicQueue: { face: IFace; depth: number }[] = faces.map(face => ({ face, depth: 0 }));
  while (periodicQueue.length > 0) {
    const { face: cur, depth } = periodicQueue.shift()!;
    if (depth >= 4) refuse(`periodic carrier split exceeded maximum recursion depth on ${cur.name || cur.id}`);
    const split = trySplitPeriodicFace(cur, periodicCtx) as readonly [IFace, IFace] | null;
    if (!split) continue;
    const [A, B] = split;
    replaceFaces(new Map([[cur, [A, B]]]));
    periodicQueue.push({ face: A, depth: depth + 1 }, { face: B, depth: depth + 1 });
  }
  // Closed edges (one vertex at both ends) are split in two.
  for (const e of [...edges.values()]) if (e.v[0] === e.v[1]) splitEdge(e.id, 0.5);

  // Optional knot-insertion patch/curve splitting for bounded profiles (Increment 2).
  if (splitCollector) {
    const profile = splitCollector.profile;
    const emitSplit = (entry: StepPatchSplitEntry): void => {
      splitCollector.splits.push(entry);
      splitCollector.onPatchSplit?.(entry);
    };
    const queue = [...faces];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur.sd.kind !== 'bspline') continue;
      const S = cur.sd.s;
      const nu = S.controlPoints.length, nv = S.controlPoints[0].length;
      if (S.degreeU > profile.maxDegree || S.degreeV > profile.maxDegree) {
        refuse(`surface ${cur.name ?? cur.id} degree ${S.degreeU}x${S.degreeV} exceeds maxDegree ${profile.maxDegree}`);
      }
      if (nu <= profile.maxPolesPerDirection && nv <= profile.maxPolesPerDirection && nu * nv <= profile.maxSurfacePoles) continue;
      const axesOrder: ('u' | 'v')[] =
        nu > profile.maxPolesPerDirection && nv <= profile.maxPolesPerDirection
          ? (S.degreeU + 1 < nu ? ['u'] : ['v'])
          : nv > profile.maxPolesPerDirection && nu <= profile.maxPolesPerDirection
            ? (S.degreeV + 1 < nv ? ['v'] : ['u'])
            : nu >= nv ? ['u', 'v'] : ['v', 'u'];
      const grid = surfaceSeedGrid(S, Math.min(48, Math.max(24, Math.max(nu, nv))));
      const uvCache = new Map<string, readonly [number, number]>();
      const uvOfPoint = (pt: Point): readonly [number, number] => {
        const key = `${pt[0]},${pt[1]},${pt[2]}`;
        let cached = uvCache.get(key);
        if (!cached) {
          const q = closestPointOnSurface(S, pt, { grid });
          cached = [q.u, q.v];
          uvCache.set(key, cached);
        }
        return cached;
      };
      const outerIdx = cur.loops.findIndex(l => l.outer);
      if (outerIdx < 0) refuse(`B-spline face ${cur.name ?? cur.id} has no outer loop`);
      const outerLoop = cur.loops[outerIdx];
      const holes = cur.loops.filter((_, li) => li !== outerIdx);
      const loopRanges = (loop: ILoop, axisIdx: 0 | 1): readonly [number, number] => {
        let minC = Infinity, maxC = -Infinity;
        for (const us of loop.uses) {
          const e = edges.get(us.edge)!;
          for (let s = 0; s <= 4; s++) {
            const pt = s === 0 ? points.get(e.v[0])! : s === 4 ? points.get(e.v[1])! : geoAt(e.geo, s / 4);
            const c = uvOfPoint(pt)[axisIdx];
            if (c < minC) minC = c;
            if (c > maxC) maxC = c;
          }
        }
        return [minC, maxC];
      };
      let chosenAxis: 'u' | 'v' | null = null;
      let cut = 0;
      let holeRanges: readonly (readonly [number, number])[] = [];
      let outerRange: readonly [number, number] = [0, 0];
      let snap = 0;
      for (const axis of axesOrder) {
        const axisIdx: 0 | 1 = axis === 'u' ? 0 : 1;
        const deg = axis === 'u' ? S.degreeU : S.degreeV;
        const knots = axis === 'u' ? S.knotsU : S.knotsV;
        const count = axis === 'u' ? nu : nv;
        const domSpan = knots[count] - knots[deg];
        const axisSnap = 1e-9 * domSpan;
        const cands = rankSplitCandidates(knots, deg, count);
        if (!cands.length) continue;
        const hRanges = holes.map(h => loopRanges(h, axisIdx));
        const pick = cands.find(c => hRanges.every(([lo, hi]) => !(lo < c.parameter - axisSnap && hi > c.parameter + axisSnap)));
        if (!pick) continue;
        chosenAxis = axis;
        cut = pick.parameter;
        holeRanges = hRanges;
        outerRange = loopRanges(outerLoop, axisIdx);
        snap = axisSnap;
        break;
      }
      if (!chosenAxis) {
        throw refuse(`surface ${cur.name ?? cur.id} (${nu}x${nv}, degree ${S.degreeU}x${S.degreeV}) cannot be split within maxPolesPerDirection ${profile.maxPolesPerDirection} / maxSurfacePoles ${profile.maxSurfacePoles}`);
      }
      const axis = chosenAxis;
      const axisIdx: 0 | 1 = axis === 'u' ? 0 : 1;
      const otherIdx: 0 | 1 = axis === 'u' ? 1 : 0;
      // Fast path when a trimmed face lies wholly on one side of `cut`.
      if (outerRange[1] <= cut + snap || outerRange[0] >= cut - snap) {
        const [leftS, rightS] = splitSurfaceAtParameterExact(S, axis, cut, `${cur.id}_a_s`, `${cur.id}_b_s`);
        const keepLeft = outerRange[1] <= cut + snap;
        const kept = keepLeft ? leftS : rightS;
        const trimmedFace: IFace = { ...cur, sd: { kind: 'bspline', s: kept } };
        const nurbsMeta = nurbsOffsets.get(cur.sd);
        if (nurbsMeta) nurbsOffsets.set(trimmedFace.sd, nurbsMeta);
        replaceFaces(new Map([[cur, [trimmedFace]]]));
        emitSplit({
          kind: 'surface',
          id: cur.id,
          ...(cur.name ? { name: cur.name } : {}),
          axis,
          parameter: cut,
          beforePoles: [nu, nv],
          leftPoles: [leftS.controlPoints.length, leftS.controlPoints[0].length],
          rightPoles: [rightS.controlPoints.length, rightS.controlPoints[0].length],
          resultIds: [trimmedFace.id, trimmedFace.id],
        });
        queue.push(trimmedFace);
        continue;
      }
      // Split every boundary edge crossing `cut`.
      for (;;) {
        let didSplit = false;
        for (const us of [...outerLoop.uses]) {
          const e = edges.get(us.edge)!;
          const N = 16;
          const vals = new Array<number>(N + 1);
          for (let s = 0; s <= N; s++) {
            const pt = s === 0 ? points.get(e.v[0])! : s === N ? points.get(e.v[1])! : geoAt(e.geo, s / N);
            vals[s] = uvOfPoint(pt)[axisIdx] - cut;
          }
          let splitU: number | null = null;
          let i = 0;
          while (i < N) {
            if (Math.abs(vals[i]) <= snap) { i++; continue; }
            let j = i + 1;
            while (j <= N && Math.abs(vals[j]) <= snap) j++;
            if (j <= N && Math.sign(vals[i]) !== Math.sign(vals[j])) {
              let lo = i / N, hi = j / N, fl = vals[i];
              for (let it = 0; it < 80; it++) {
                const m = (lo + hi) / 2;
                const fm = uvOfPoint(geoAt(e.geo, m))[axisIdx] - cut;
                if (fm === 0 || (hi - lo) <= 1e-14) { lo = hi = m; break; }
                if (Math.sign(fm) === Math.sign(fl)) { lo = m; fl = fm; }
                else hi = m;
              }
              const uMid = (lo + hi) / 2;
              if (uMid > 1e-12 && uMid < 1 - 1e-12) { splitU = uMid; break; }
            }
            i = j;
          }
          if (splitU !== null) {
            splitEdge(e.id, splitU);
            didSplit = true;
            break;
          }
          if (didSplit) break;
        }
        if (!didSplit) break;
      }
      const startVertex = (us: IUse): string => { const e = edges.get(us.edge)!; return us.fwd ? e.v[0] : e.v[1]; };
      const cutIndices: number[] = [];
      for (let i = 0; i < outerLoop.uses.length; i++) {
        const vid = startVertex(outerLoop.uses[i]);
        if (Math.abs(uvOfPoint(points.get(vid)!)[axisIdx] - cut) <= snap * 10) {
          cutIndices.push(i);
        }
      }
      if (cutIndices.length !== 2) {
        refuse(`surface ${cur.name ?? cur.id} cut along ${axis}=${cut} crossed outer loop ${cutIndices.length} times (expected 2)`);
      }
      const [i1, i2] = cutIndices;
      const rot = [...outerLoop.uses.slice(i1), ...outerLoop.uses.slice(0, i1)];
      const splitAt = i2 - i1;
      const chain1 = rot.slice(0, splitAt);
      const chain2 = rot.slice(splitAt);
      const P1 = startVertex(outerLoop.uses[i1]), P2 = startVertex(outerLoop.uses[i2]);
      const avgOffset = (chain: readonly IUse[]): number => {
        let sum = 0, cnt = 0;
        for (const us of chain) {
          const e = edges.get(us.edge)!;
          sum += uvOfPoint(geoAt(e.geo, 0.5))[axisIdx] - cut;
          cnt++;
        }
        return cnt ? sum / cnt : 0;
      };
      const leftIsChain1 = avgOffset(chain1) <= avgOffset(chain2);
      const chainLeft = leftIsChain1 ? chain1 : chain2;
      const chainRight = leftIsChain1 ? chain2 : chain1;
      const cutEdgeId = `${id}_ps${fresh++}`;
      const isoCurve = surfaceIsoCurveExact(S, axis, cut, `${cutEdgeId}_iso`);
      const [wMin, wMax] = curveDomain(isoCurve);
      const w1 = Math.max(wMin, Math.min(wMax, uvOfPoint(points.get(P1)!)[otherIdx]));
      const w2 = Math.max(wMin, Math.min(wMax, uvOfPoint(points.get(P2)!)[otherIdx]));
      if (!(Math.abs(w2 - w1) > 1e-12 * (wMax - wMin))) {
        refuse(`surface ${cur.name ?? cur.id} cut along ${axis}=${cut} produced a degenerate isoparametric edge`);
      }
      let isoSegment = trimCurveDomainExact(isoCurve, Math.min(w1, w2), Math.max(w1, w2), cutEdgeId);
      if (w1 > w2) isoSegment = reverseCurve(isoSegment);
      const p1Coord = points.get(P1)!, p2Coord = points.get(P2)!;
      isoSegment.controlPoints[0] = [p1Coord[0], p1Coord[1], p1Coord[2]];
      isoSegment.controlPoints[isoSegment.controlPoints.length - 1] = [p2Coord[0], p2Coord[1], p2Coord[2]];
      edges.set(cutEdgeId, { id: cutEdgeId, geo: { kind: 'curve', c: isoSegment }, v: [P1, P2] });
      if (trackOffsets) generatedEdges.add(cutEdgeId);
      const [leftS, rightS] = splitSurfaceAtParameterExact(S, axis, cut, `${cur.id}_a_s`, `${cur.id}_b_s`);
      const A: IFace = {
        ...cur,
        id: `${cur.id}_a`,
        sd: { kind: 'bspline', s: leftS },
        loops: [{ outer: true, uses: [...chainLeft, { edge: cutEdgeId, fwd: !leftIsChain1 }] }],
      };
      const B: IFace = {
        ...cur,
        id: `${cur.id}_b`,
        sd: { kind: 'bspline', s: rightS },
        loops: [{ outer: true, uses: [...chainRight, { edge: cutEdgeId, fwd: leftIsChain1 }] }],
      };
      const nurbsMeta = nurbsOffsets.get(cur.sd);
      if (nurbsMeta) { nurbsOffsets.set(A.sd, nurbsMeta); nurbsOffsets.set(B.sd, nurbsMeta); }
      holes.forEach((h, hi) => {
        const [lo, hiVal] = holeRanges[hi];
        const mid = (lo + hiVal) / 2;
        (mid <= cut ? A : B).loops.push({ outer: false, uses: h.uses });
      });
      for (const l of cur.loops) unindexLoop(l);
      for (const l of A.loops) indexLoop(l);
      for (const l of B.loops) indexLoop(l);
      replaceFaces(new Map([[cur, [A, B]]]));
      emitSplit({
        kind: 'surface',
        id: cur.id,
        ...(cur.name ? { name: cur.name } : {}),
        axis,
        parameter: cut,
        beforePoles: [nu, nv],
        leftPoles: [leftS.controlPoints.length, leftS.controlPoints[0].length],
        rightPoles: [rightS.controlPoints.length, rightS.controlPoints[0].length],
        resultIds: [A.id, B.id],
      });
      queue.push(A, B);
    }
    const edgeQueue = [...edges.keys()];
    while (edgeQueue.length > 0) {
      const eid = edgeQueue.shift()!;
      const e = edges.get(eid);
      if (!e || e.geo.kind !== 'curve') continue;
      const c = e.geo.c;
      if (c.degree > profile.maxDegree) {
        refuse(`edge ${e.name ?? e.id} degree ${c.degree} exceeds maxDegree ${profile.maxDegree}`);
      }
      if (c.controlPoints.length <= profile.maxCurvePoles) continue;
      const cand = chooseSplitParameter(c.knots, c.degree, c.controlPoints.length);
      if (!cand) {
        throw refuse(`edge ${e.name ?? e.id} (${c.controlPoints.length} poles, degree ${c.degree}) cannot be split within maxCurvePoles ${profile.maxCurvePoles}`);
      }
      const [t0, t1] = curveDomain(c);
      const u = (cand.parameter - t0) / (t1 - t0);
      const expectedBefore = c.controlPoints.length;
      const prevIds = new Set(edges.keys());
      splitEdge(e.id, u);
      const created: IEdge[] = [];
      for (const [kEdge, edgeObj] of edges) {
        if (!prevIds.has(kEdge)) created.push(edgeObj);
      }
      const leftEdge = created[0], rightEdge = created[1];
      emitSplit({
        kind: 'curve',
        id: e.id,
        ...(e.name ? { name: e.name } : {}),
        parameter: cand.parameter,
        beforePoles: expectedBefore,
        leftPoles: leftEdge?.geo.kind === 'curve' ? leftEdge.geo.c.controlPoints.length : cand.leftPoles,
        rightPoles: rightEdge?.geo.kind === 'curve' ? rightEdge.geo.c.controlPoints.length : cand.rightPoles,
        resultIds: [leftEdge?.id ?? `${e.id}_a`, rightEdge?.id ?? `${e.id}_b`],
      });
      if (leftEdge) edgeQueue.push(leftEdge.id);
      if (rightEdge) edgeQueue.push(rightEdge.id);
    }
  }

  // Patches over each face's extent.
  const curves = new Map<string, Curve>();
  const unpinnedEnds = new Map<string, [Point, Point]>();
  for (const e of edges.values()) {
    const c = toCurve(e.geo, e.id), cp = c.controlPoints as Point[];
    if (trackOffsets) unpinnedEnds.set(e.id, [cp[0], cp[cp.length - 1]]);
    cp[0] = points.get(e.v[0])!; cp[cp.length - 1] = points.get(e.v[1])!; curves.set(e.id, c);
  }
  // Boundary samples along each loop in its own direction.
  const loopPoints = (f: IFace) => f.loops.map(l => l.uses.flatMap(us => { const c = curves.get(us.edge)!, [t0, t1] = curveDomain(c), ps = Array.from({ length: 9 }, (_, i) => evaluateCurve(c, t0 + (t1 - t0) * i / 8)); return us.fwd ? ps : ps.reverse(); }));
  const boundaryOf = (f: IFace) => loopPoints(f).flat();
  const surfaceFor = (f: IFace): { surface: Surface; sense: 'forward' | 'reversed' } => {
    const sd = f.sd, pts = boundaryOf(f), sid = `${f.id}_s`;
    let surface: Surface;
    if (sd.kind === 'bspline') {
      const surfaceCopy: Surface = { ...sd.s, id: sid };
      const nurbsMeta = nurbsOffsets.get(sd);
      if (nurbsMeta) nurbsOffsetPatches.set(surfaceCopy, nurbsMeta);
      return { surface: surfaceCopy, sense: f.same ? 'forward' : 'reversed' };
    }
    // Swept surfaces are parametrized as STEP has them, so the face's sense is its own.
    if (sd.kind === 'extrusion' || sd.kind === 'revolution') return { surface: sweptPatch(sd, pts, loopPoints(f), f.same, sid, f.name || f.id), sense: f.same ? 'forward' : 'reversed' };
    if (sd.kind === 'plane') {
      const p = sd.f;
      let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity, maxAbs = 1;
      for (let i = 0; i < pts.length; i++) {
        const d = sub(pts[i], p.o);
        const u = dot(d, p.x);
        const v = dot(d, p.y);
        if (u < uMin) uMin = u;
        if (u > uMax) uMax = u;
        if (v < vMin) vMin = v;
        if (v > vMax) vMax = v;
        const au = Math.abs(u), av = Math.abs(v);
        if (au > maxAbs) maxAbs = au;
        if (av > maxAbs) maxAbs = av;
      }
      const pad = 1 + 0.01 * maxAbs, u0 = uMin - pad, u1 = uMax + pad, v0 = vMin - pad, v1 = vMax + pad;
      const at = (u: number, v: number): Point => add(p.o, add(scale(p.x, u), scale(p.y, v)));
      surface = { kind: 'surface', id: sid, degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[at(u0, v0), at(u0, v1)], [at(u1, v0), at(u1, v1)]], weights: [[1, 1], [1, 1]] };
    } else {
      // Angles: the smallest arc holding every boundary point (by the widest gap between them).
      const effective = f.effectiveFrame ?? sd.f;
      const nat = pts.map(p => natural(sd, p, effective));
      // What the loops cover, ring by ring (#30287): a long arc sampled more coarsely than the face's true gap must
      // not open a false gap between its samples. Angles at the axis (a pole, an apex) are undefined and skipped.
      const rings = loopPoints(f), natRings = ringSlices(nat, rings);
      const angles = dedupPeriodicAngles(nat.map(q => q[0]));
      const gaps = periodicGapsOf(angles, natRings && rings.map((r, i) => r.map((p, j) => (onAxis(effective, p) ? null : natRings[i][j][0]))));
      const an = (effective !== sd.f ? { ...sd, f: effective } : sd) as Analytic;
      const vs = nat.map(q => q[1]);
      let vlo: number, vhi: number, v0: number, v1: number;
      if (sd.kind === 'torus') {
        // Torus tube angle v is periodic mod 2pi; unwrap across the widest empty gap so ±pi seams never flip inside-out.
        const vWrapped = dedupPeriodicAngles(vs);
        const vGaps = periodicGapsOf(vWrapped, natRings?.map(r => r.map(q => q[1])));
        let vPick = vGaps[0];
        if (vGaps.length > 1 && vGaps[0].size - vGaps[1].size < 1e-6) {
          const avgSin = pts.reduce((acc, pt) => acc + dot(sub(pt, effective.o), effective.z), 0);
          const mid0 = vGaps[0].start + (TAU - vGaps[0].size) / 2;
          const mid1 = vGaps[1].start + (TAU - vGaps[1].size) / 2;
          if (Math.sin(mid1) * avgSin > Math.sin(mid0) * avgSin) vPick = vGaps[1];
        }
        vlo = vPick.start;
        vhi = vPick.start + (TAU - vPick.size);
        const dv = Math.min(1e-3, vPick.size / 4, Math.max(1e-6, (vhi - vlo) * 0.01));
        v0 = vlo - dv;
        v1 = vhi + dv;
      } else {
        vlo = Infinity; vhi = -Infinity;
        for (let i = 0; i < vs.length; i++) {
          if (vs[i] < vlo) vlo = vs[i];
          if (vs[i] > vhi) vhi = vs[i];
        }
        const dv = Math.max(1e-6, (vhi - vlo) * 0.01);
        v0 = vlo - dv; v1 = vhi + dv;
      }
      if (sd.kind === 'sphere') { v0 = Math.max(-Math.PI / 2, v0); v1 = Math.min(Math.PI / 2, v1); }
      if (sd.kind === 'cone' && !coneIdentities.has(sd) && Math.abs(sd.tan) > 1e-12) {
        const vApex = -sd.r / sd.tan;
        const rLo = sd.r + vlo * sd.tan, rHi = sd.r + vhi * sd.tan;
        const rMin = Math.min(rLo, rHi), rMax = Math.max(rLo, rHi);
        const rTol = Math.max(1e-6, accuracy) / Math.max(1e-6, Math.cos(Math.atan(Math.abs(sd.tan))));
        if (offsetDefinitions.has(sd) && (rMax <= 1e-12 || rMin < -rTol)) {
          refuse(`OFFSET_SURFACE cone offset crosses apex or collapses to opposite nappe (${f.name || f.id}, not supported yet)`);
        }
        if (sd.tan > 0 && rLo >= -rTol) {
          if (Math.abs(rLo) <= rTol) v0 = vApex;
          else if (sd.r + v0 * sd.tan <= 0) v0 = (vlo + vApex) / 2;
        } else if (sd.tan < 0 && rHi >= -rTol) {
          if (Math.abs(rHi) <= rTol) v1 = vApex;
          else if (sd.r + v1 * sd.tan <= 0) v1 = (vhi + vApex) / 2;
        }
      }
      // The face lies across the widest gap's complement; two equal gaps (a half bounded only by two
      // meridians) are told apart by the loops' turning about the surface's normal.
      let pick = gaps[0];
      if (gaps.length > 1 && gaps[0].size - gaps[1].size < 1e-6) {
        let area: Point = [0, 0, 0];
        for (const ring of loopPoints(f)) {
          const origin = ring[0]; if (!origin) continue;
          // A closed ring has the same vector area in this local frame, without world-coordinate cancellation.
          for (let i = 0; i < ring.length; i++) area = add(area, scale(cross(sub(ring[i], origin), sub(ring[(i + 1) % ring.length], origin)), 0.5));
        }
        const score = (g: { size: number; start: number }) => { const mid = g.start + (TAU - g.size) / 2, vm = (vlo + vhi) / 2, probe = revolutionPatch(an, mid - 1e-3, mid + 1e-3, vm - 1e-3, vm + 1e-3, 'probe'), P = probe.controlPoints[1][Math.floor(probe.controlPoints[1].length / 2)] as Point; return dot(area, naturalNormal(sd, P)) * (f.same ? 1 : -1); };
        if (score(gaps[1]) > score(gaps[0])) pick = gaps[1];
      }
      const span = TAU - pick.size, margin = Math.min(1e-3, pick.size / 4);
      if (span > TAU - 1e-6) refuse(`a face going once round its axis without a seam is not supported (${f.name || f.id})`);
      if (coneIdentities.has(sd)) coneProfile(sd as Extract<SurfDef, { kind: 'cone' }>, pick.start - margin, pick.start + span + margin, v0, v1);
      surface = revolutionPatch(an, pick.start - margin, pick.start + span + margin, v0, v1, sid);
    }
    if (sd.kind === 'sphere') assertSphereRepresentation(surface);
    if (coneIdentities.has(sd)) { assertConeIdentityRepresentation(surface); coneIdentityPatches.add(surface); }
    // The face's sense: its surface's outward normal (or the reverse) against the patch's own.
    const S = surface, P = S.controlPoints as Point[][], m = Math.floor(P.length / 2), n2 = Math.floor(P[0].length / 2);
    let own = cross(sub(P[Math.min(P.length - 1, m + 1)][n2], P[Math.max(0, m - 1)][n2]), sub(P[m][Math.min(P[0].length - 1, n2 + 1)], P[m][Math.max(0, n2 - 1)]));
    let samplePt = P[m][n2];
    if (!(len(own) > 1e-12)) {
      const du0 = S.knotsU[S.degreeU], du1 = S.knotsU[S.controlPoints.length];
      const dv0 = S.knotsV[S.degreeV], dv1 = S.knotsV[S.controlPoints[0].length];
      const uc = du0 + 0.37 * (du1 - du0), vc = dv0 + 0.37 * (dv1 - dv0);
      const hu = 1e-5 * Math.max(1e-6, du1 - du0), hv = 1e-5 * Math.max(1e-6, dv1 - dv0);
      const ev = surfaceEvaluator(S);
      samplePt = ev(uc, vc);
      own = cross(sub(ev(uc + hu, vc), ev(uc - hu, vc)), sub(ev(uc, vc + hv), ev(uc, vc - hv)));
    }
    const natN = naturalNormal(sd, samplePt);
    if (offsetDefinitions.has(sd) && !coneIdentities.has(sd) && (sd.kind === 'plane' || sd.kind === 'cylinder' || sd.kind === 'sphere' || sd.kind === 'cone' || sd.kind === 'torus')) {
      offsetPatches.set(surface, sd as OffsetSupport);
    }
    return { surface, sense: (dot(own, natN) >= 0) === f.same ? 'forward' : 'reversed' };
  };

  // Names a file repeats (several bodies exported with the same feature names) are numbered in file order,
  // as pieces of one face are: name#1, name#2 (a B-rep's names are unique).
  const faceNames = renumbered(bodies.flatMap(b => b.shells.flatMap(sh => sh.faces.map(f => f.name)))), edgeNames = renumbered([...edges.values()].map(e => e.name));
  let fi = 0, ei = 0;
  for (const b of bodies) for (const sh of b.shells) for (const f of sh.faces) { const n = faceNames[fi++]; if (n !== undefined) f.name = n; }
  for (const e of edges.values()) { const n = edgeNames[ei++]; if (n !== undefined) e.name = n; }
  // The file's distance accuracy, where it is larger than the 1e-6 mm this writer gives exact bodies (a tolerant B-rep's,
  // D110): its entities' tolerance, at most 1e-5 of the model's size.
  let extent = 0;
  for (const p of points.values()) for (const x of p) extent = Math.max(extent, Math.abs(x));
  const tolerant = accuracy > 1e-6 * (1 + 1e-9) ? Math.min(accuracy, 1e-5 * Math.max(1, extent)) : undefined;
  const stepAnalytic = (sd: SurfDef, outwardPositive: boolean, surface: Surface): AnalyticSurfaceDescriptor | undefined => {
    const out: 1 | -1 = outwardPositive ? 1 : -1;
    if (sd.kind === 'plane') {
      const origin = (surface.controlPoints[0]?.[0] as Point | undefined) ?? sd.f.o;
      return analyticPlane(origin, outwardPositive ? sd.f.z : scale(sd.f.z, -1), sd.f.x, outwardPositive ? sd.f.y : scale(sd.f.y, -1));
    }
    if (sd.kind === 'cylinder' && sd.r > 0) return analyticCylinder(sd.f.o, sd.f.z, sd.r, out);
    if (sd.kind === 'cone' && Number.isFinite(sd.tan) && Math.abs(sd.tan) > 1e-12) {
      const halfAngle = Math.atan(Math.abs(sd.tan));
      if (halfAngle > 0 && halfAngle < Math.PI / 2) {
        if (sd.r >= 0) return analyticCone(sd.f.o, sd.tan >= 0 ? sd.f.z : scale(sd.f.z, -1), sd.r, halfAngle, out);
        const hApex = -sd.r / sd.tan;
        if (Number.isFinite(hApex)) {
          return analyticCone(add(sd.f.o, scale(sd.f.z, hApex)), sd.tan >= 0 ? sd.f.z : scale(sd.f.z, -1), 0, halfAngle, out);
        }
      }
    }
    if (sd.kind === 'sphere' && sd.r > 0) return analyticSphere(sd.f.o, sd.r, out);
    if (sd.kind === 'torus' && sd.R > 0 && sd.r > 0) return analyticTorus(sd.f.o, sd.f.z, sd.R, sd.r, out);
    return undefined;
  };
  const brep = buildBrep({
    ...(tolerant ? { tolerance: tolerant } : {}),
    source: { family: 'step', id },
    vertices: [...points].map(([vid, point]) => ({ id: vid, point })),
    edges: [...edges.values()].map(e => ({ id: e.id, curve: curves.get(e.id)!, vertices: e.v, ...(e.name ? { name: e.name } : {}) })),
    bodies: bodies.map(b => ({ id: b.id, color: b.color, kind: b.kind, shells: b.shells.map(sh => ({ id: sh.id, closed: sh.closed, faces: sh.faces.map(f => {
      const { surface, sense } = surfaceFor(f);
      const forward = (sense === 'forward') !== sh.flip;
      const analytic = stepAnalytic(f.sd, f.same !== sh.flip, surface);
      return { id: f.id, color: f.color, surface, sense: forward ? 'forward' : 'reversed', ...(analytic ? { analytic } : {}), loops: f.loops.map(l => ({
        kind: l.outer ? 'outer' : 'inner',
        uses: (sh.flip ? l.uses.slice().reverse() : l.uses).map(us => ({ edge: us.edge, sense: us.fwd !== sh.flip ? 'forward' : 'reversed' })),
      })), ...(f.name ? { name: f.name } : {}) };
    }) })) })),
  });
  // Offsets get bounded analytic or curvature/closest-point binding preflight; legacy import families are unchanged.
  if (offsetDefinitions.size) {
  const offsetEdges = new Map(brep.edges.map(e => [e.id, e])), byLoop = new Map(brep.loops.map(l => [l.id, l])), byCoedge = new Map(brep.coedges.map(c => [c.id, c]));
  for (const face of brep.faces) {
    const support = face.surface.kind === 'surface' ? offsetPatches.get(face.surface) : undefined;
    const nurbsMeta = face.surface.kind === 'surface' ? nurbsOffsetPatches.get(face.surface) : undefined;
    const coneIdentity = face.surface.kind === 'surface' && coneIdentityPatches.has(face.surface);
    if (!support && !nurbsMeta && !coneIdentity) continue;
    if (support?.kind === 'sphere') checkSphereOffsetPatch(support, face.surface as Surface, face.id);
    if (nurbsMeta) {
      offsetApproximations?.push({
        faceId: face.id,
        ...(face.name ? { faceName: face.name } : {}),
        basisType: nurbsMeta.basisType,
        distance: nurbsMeta.distance,
        maxDeviationMM: nurbsMeta.result.deviationMM,
        targetMM: nurbsMeta.result.targetMM,
        polesU: nurbsMeta.result.polesU,
        polesV: nurbsMeta.result.polesV,
        exact: false,
      });
    }
    for (const lid of face.loops) for (const cid of byLoop.get(lid)?.coedges ?? []) {
      const edge = offsetEdges.get(byCoedge.get(cid)!.edge)!, source = sourceCurves.get(edge.id);
      if ((support?.kind === 'sphere' || support?.kind === 'torus') && source && source.type !== 'CIRCLE') refuse(`OFFSET_SURFACE ${support.kind === 'sphere' ? 'spherical' : 'toroidal'} boundary ${source.type} is not supported yet`);
      if (support?.kind === 'cone' && source && source.type !== 'LINE' && source.type !== 'CIRCLE') refuse(`OFFSET_SURFACE conical boundary ${source.type} is not supported yet`);
      if (nurbsMeta) {
        if (source && source.type !== 'LINE' && source.type !== 'CIRCLE' && source.type !== 'ELLIPSE' && bsplineOf(source) === null) refuse(`OFFSET_SURFACE NURBS boundary ${source.type} is not supported yet`);
        if (!source && !generatedEdges.has(edge.id)) refuse('OFFSET_SURFACE boundary derived edge is not supported yet');
        checkNurbsOffsetBoundary(
          nurbsMeta.result.surface,
          nurbsMeta.result.deviationMM,
          edge.curve,
          [edge.curve.controlPoints[0], edge.curve.controlPoints[edge.curve.controlPoints.length - 1]],
          source ? unpinnedEnds.get(edge.id) : undefined,
          edge.tolerance,
          face.id,
          edge.id,
        );
        continue;
      }
      if (!source && !generatedEdges.has(edge.id) || source && source.type !== 'LINE' && source.type !== 'CIRCLE' && !(support?.kind === 'plane' && source.type === 'ELLIPSE')) refuse(`OFFSET_SURFACE boundary ${source?.type ?? 'derived edge'} is not supported yet`);
      const a = edge.curve.controlPoints[0], b = edge.curve.controlPoints[edge.curve.controlPoints.length - 1];
      if (source?.type === 'LINE') {
        const p = offsetPoint(source.args[1]), v = get(source.args[2]);
        if (v.type !== 'VECTOR' || typeof v.args[2] !== 'number' || !Number.isFinite(v.args[2]) || !(v.args[2] > 0)) refuse('OFFSET_SURFACE source LINE requires a finite positive vector');
        const z = offsetPoint(v.args[1], true); // Exact predicate keeps the raw LINE direction ratios.
        checkOffsetSourceEndpoints({ kind: 'line', o: p, z, same: sourceSenses.get(edge.id)! }, a, b, edge.tolerance, face.id, edge.id);
      } else if (source) {
        offsetFrameOf(source.args[1]); const r = source.args[2], rb = source.type === 'ELLIPSE' ? source.args[3] : r;
        if (typeof r !== 'number' || typeof rb !== 'number' || !Number.isFinite(r) || !Number.isFinite(rb) || !(r > 0) || !(rb > 0)) refuse('OFFSET_SURFACE source conic requires finite positive radii');
        const ends = unpinnedEnds.get(edge.id)!;
        checkOffsetSourceEndpoints({ kind: 'conic', start: ends[0], end: ends[1] }, a, b, edge.tolerance, face.id, edge.id);
      }
      if (support) checkOffsetBoundary(support, edge.curve, edge.tolerance, face.id, edge.id);
    }
  }
  }
  assertBoundaryBindings(brep); // Refuse proved invalid binding before names, merging or caller commit.
  // A plain solid with plane/cylinder or quadratic-by-linear spline faces cannot be closed if a surviving edge
  // has only one use in its own shell. Count the final preserved loops, not the file's
  // CLOSED_SHELL label or an unreferenced Part 21 face. Do not sew or fill anything here.
  const checkedClosedShells = bodies.flatMap(body => body.kind === 'solid' && body.shells.length === 1
    ? body.shells.filter(shell => shell.closed && shell.faces.every(({ sd }) => sd.kind === 'plane' || sd.kind === 'cylinder'
      || (sd.kind === 'bspline' && Math.min(sd.s.degreeU, sd.s.degreeV) === 1 && Math.max(sd.s.degreeU, sd.s.degreeV) === 2)))
      .map(shell => ({ id: `${body.id}/${shell.id}`, ref: shell.ref })) : []);
  if (checkedClosedShells.length) {
    const facesById = new Map(brep.faces.map(face => [face.id, face]));
    const loopsById = new Map(brep.loops.map(loop => [loop.id, loop]));
    const usesById = new Map(brep.coedges.map(use => [use.id, use]));
    const shellsById = new Map(brep.shells.map(shell => [shell.id, shell]));
    for (const { id: shellId, ref } of checkedClosedShells) {
      const useCounts = new Map<string, number>();
      throwIfCancelled();
      for (const faceId of shellsById.get(shellId)!.faces) for (const loopId of facesById.get(faceId)!.loops) {
        for (const useId of loopsById.get(loopId)?.coedges ?? []) {
          const edge = usesById.get(useId)!.edge;
          useCounts.set(edge, (useCounts.get(edge) ?? 0) + 1);
        }
      }
      const unpaired = [...useCounts.values()].filter(count => count === 1).length;
      if (unpaired) refuse(`CLOSED_SHELL #${ref} has ${unpaired} unpaired boundary edge${unpaired === 1 ? '' : 's'}; a closed solid needs two uses per edge`);
    }
  }

  const cavityShells = new Map(brep.bodies.flatMap((body, i) => body.kind === 'solid' && body.shells.length > 1
    ? body.shells.map((shell, j) => {
      const { ref, voidShell, faces } = bodies[i].shells[j];
      return [shell, { ref, voidShell, planar: faces.every(face => face.sd.kind === 'plane') }] as const;
    }) : []));
  verifyStepCavityShells(brep, cavityShells);
  // Unnamed edges are named by their two faces (as edges of any body), numbered where that repeats.
  const faceName = new Map(brep.faces.map(f => [f.id, f.name ?? f.id])), loopFace = new Map(brep.loops.map(l => [l.id, l.face]));
  const byEdge = new Map<string, string[]>(); for (const c of brep.coedges) byEdge.set(c.edge, [...(byEdge.get(c.edge) ?? []), faceName.get(loopFace.get(c.loop)!)!]);
  const base = (eid: string) => [...new Set(byEdge.get(eid))].sort().join('|'), count = new Map<string, number>(), seen = new Map<string, number>();
  for (const e of brep.edges) if (!e.name) count.set(base(e.id), (count.get(base(e.id)) ?? 0) + 1);
  const analytic: Brep = { ...brep, edges: brep.edges.map(e => { if (e.name) return e; const b = base(e.id), k = (seen.get(b) ?? 0) + 1; seen.set(b, k); return { ...e, name: count.get(b)! > 1 ? `${b}#${k}` : b }; }) };
  const finalBrep = meshes.length ? renumberDuplicateNames(mergeBreps([analytic, ...meshes], { family: 'step', id })) : analytic;
  if (faceIdByStepEntity) {
    for (const face of finalBrep.faces) {
      const m = face.id.match(/_f\d+_(\d+)$/);
      if (m) faceIdByStepEntity.set(Number(m[1]), face.id);
    }
  }
  return finalBrep;
}

/** A STEP file's tessellated solids and shells as triangle meshes: each one's corners, triangles, faces (per triangle) and face names. */
interface StepMesh { readonly id: string; readonly name: string; readonly positions: Float64Array; readonly indices: Uint32Array; readonly faces: Int32Array; readonly faceNames: readonly string[]; readonly shell: boolean }
function tessellatedMeshes(data: Map<number, Entity>, id: string, only?: ReadonlySet<number>): StepMesh[] {
  const get = (v: Value): Entity => { const e = v && typeof v === 'object' && 'ref' in v ? data.get((v as { ref: number }).ref) : undefined; if (!e) refuse('expected a reference to an instance in the file'); return e!; };
  const out: StepMesh[] = [];
  for (const [n, e] of data) {
    if (e.type !== 'TESSELLATED_SOLID' && e.type !== 'TESSELLATED_SHELL') continue;
    if (only && !only.has(n)) continue;
    const positions: number[] = [], indices: number[] = [], faces: number[] = [], names: string[] = [], base = new Map<number, number>();
    (e.args[1] as Value[]).forEach((fv, k) => {
      const f = get(fv);
      if (f.type !== 'TRIANGULATED_FACE') refuse(`${f.type} tessellated faces are not supported yet`);
      const listRef = (f.args[1] as { ref: number }).ref, coords = get(f.args[1]);
      if (coords.type !== 'COORDINATES_LIST') refuse(`${coords.type} coordinates are not supported`);
      let at = base.get(listRef);
      if (at === undefined) { at = positions.length / 3; base.set(listRef, at); for (const p of coords.args[2] as Value[]) for (const x of p as Value[]) positions.push(x as number); }
      const pn = (f.args[5] as Value[]).map(x => x as number), count = (coords.args[2] as Value[]).length;
      for (const t of f.args[6] as Value[]) {
        const corner = (t as Value[]).map(x => x as number);
        if (corner.length !== 3) refuse('a triangulated face with a triangle of other than three corners');
        for (const c of corner) { const j = pn.length ? pn[c - 1] - 1 : c - 1; if (!(j >= 0 && j < count)) refuse('a triangle names a corner the coordinates list does not have'); indices.push(at + j); }
        faces.push(k);
      }
      names.push(typeof f.args[0] === 'string' && f.args[0] ? f.args[0] : `face${k}`);
    });
    out.push({ id: `${id}_t${n}`, name: typeof e.args[0] === 'string' && e.args[0] ? e.args[0] : `mesh${n}`, positions: Float64Array.from(positions), indices: Uint32Array.from(indices), faces: Int32Array.from(faces), faceNames: renumbered(names).map(x => x!), shell: e.type === 'TESSELLATED_SHELL' });
  }
  return out;
}
/**
 * The tessellated bodies as facet B-reps: each triangulated face's triangles kept to faces of their own, named as in
 * the file. A tessellated solid that does not close, or a tessellated shell, comes in as an open sheet (said so,
 * never closed by guessing: the studio offers its repair).
 */
function tessellatedBreps(data: Map<number, Entity>, id: string, only?: ReadonlySet<number>): Brep[] {
  return tessellatedMeshes(data, id, only).map(m => {
    const o = { id: m.id, groups: m.faces, groupName: (g: number) => m.faceNames[g], maximumTriangles: Infinity };
    if (!m.shell) {
      try { return facetBrepFromTriangles(m.positions, m.indices, o); }
      catch (e) {
        if (!(isMeshBrepError(e)) || !/not closed|more than one piece|pieces/.test(e.message)) throw e;
        // (A closed hollow solid — a mesh shelled, R11.3, D114 — in pieces: the largest its outside, the others its voids.)
        if (!/not closed/.test(e.message)) {
          const pieces = facetBrepsFromTriangles(m.positions, m.indices, o).map(b => ({ b, v: Math.abs(brepMassProperties(b, 1).volume) })).sort((x, y) => y.v - x.v);
          // (Only pieces inside the largest are voids; lumps apart are the file's to name as bodies of their own.)
          if (pieces.slice(1).every(p => classifyPointInFacets(pieces[0].b, p.b.vertices[0].point) === 'inside')) return pieces.slice(1).reduce((acc, p) => withCavities(acc, p.b, { family: 'step', id: m.id }), pieces[0].b);
          throw e;
        }
      }
    }
    return facetBrepFromTriangles(m.positions, m.indices, { ...o, open: true });
  });
}
/**
 * A STEP file's tessellated meshes — every one when the file holds nothing else (no B-rep solid), else null — for the
 * studio to check and repair as a mesh (M3) before it becomes a part.
 */
export function stepMeshes(
  source: string,
  options: { readonly signal?: CadAbortSignal; readonly onProgress?: (progress: CadOperationProgress) => void } = {},
): { name: string; positions: Float64Array; indices: Uint32Array }[] | null {
  return withOperationCancel({ signal: options.signal, onProgress: options.onProgress }, () => {
    const data = parseData(source);
    for (const e of data.values()) if (e.type === 'MANIFOLD_SOLID_BREP' || e.type === 'BREP_WITH_VOIDS' || e.type === 'SHELL_BASED_SURFACE_MODEL') return null;
    throwIfCancelled();
    const meshes = tessellatedMeshes(data, 'step');
    reportStageProgress('Importing STEP mesh', 1, 1);
    return meshes.length ? meshes.map(m => ({ name: m.name, positions: m.positions, indices: m.indices })) : null;
  });
}
const TESSELLATED_RECORDS = ['COORDINATES_LIST(', 'TRIANGULATED_FACE('];
/**
 * How many of a STEP file's characters hold tessellated geometry (its COORDINATES_LIST and TRIANGULATED_FACE records,
 * COMPLEX_TRIANGULATED_FACE alike), found by a scan without parsing: the import's size caps tell a mesh file from a
 * B-rep one by it (D49). A record runs from its keyword to the next ';' — a ';' in a quoted name ends it early, so
 * it is counted short, never long.
 */
export function stepTessellatedChars(source: string): number {
  let total = 0;
  for (const word of TESSELLATED_RECORDS) {
    for (let at = source.indexOf(word); at >= 0; at = source.indexOf(word, at)) {
      const end = source.indexOf(';', at);
      if (end < 0) { total += source.length - at; break; }
      total += end - at; at = end;
    }
  }
  return total;
}

/** Names, those that occur more than once numbered in order of occurrence (`name#1`, `name#2`…); missing ones stay missing. */
function renumbered(names: readonly (string | undefined)[]): (string | undefined)[] {
  const count = new Map<string, number>(), seen = new Map<string, number>(), used = new Set<string>();
  for (const n of names) if (n) count.set(n, (count.get(n) ?? 0) + 1);
  for (const n of names) if (n && count.get(n)! < 2) used.add(n);
  return names.map(n => {
    if (!n || count.get(n)! < 2) return n;
    let k = (seen.get(n) ?? 0) + 1;
    while (used.has(`${n}#${k}`)) k++;
    seen.set(n, k);
    const next = `${n}#${k}`;
    used.add(next);
    return next;
  });
}

/** A STEP file's geometric validation properties (CAx-IF), as written for its part; each may be missing. */
export interface StepValidationProperties {
  readonly volume?: number; readonly area?: number; readonly centroid?: Point;
  readonly box?: { readonly min: Point; readonly max: Point };
}
/**
 * The validation properties a STEP file carries: PROPERTY_DEFINITIONs named 'geometric validation property'
 * whose representations are 'volume', 'surface area', 'centroid' or 'bounding box' (values in mm).
 */
export function stepValidationProperties(source: string): StepValidationProperties {
  const data = parseData(source), out: { volume?: number; area?: number; centroid?: Point; box?: { min: Point; max: Point } } = {};
  const ref = (v: Value) => (v && typeof v === 'object' && 'ref' in v ? (v as { ref: number }).ref : -1);
  const gvp = new Set<number>();
  for (const [k, e] of data) if (e.type === 'PROPERTY_DEFINITION' && e.args[0] === 'geometric validation property') gvp.add(k);
  for (const e of data.values()) {
    if (e.type !== 'PROPERTY_DEFINITION_REPRESENTATION' || !gvp.has(ref(e.args[0]))) continue;
    const rep = data.get(ref(e.args[1])); if (!rep || !Array.isArray(rep.args[1])) continue;
    const items = (rep.args[1] as Value[]).map(v => data.get(ref(v))).filter((x): x is Entity => !!x);
    const measure = () => { const m = items.find(x => x.type === 'MEASURE_REPRESENTATION_ITEM')?.args[1]; return m && typeof m === 'object' && 'args' in m ? Number((m as { args: Value[] }).args[0]) : undefined; };
    const pointNamed = (name?: string) => { const p = items.find(x => x.type === 'CARTESIAN_POINT' && (name === undefined || x.args[0] === name)); return p ? (p.args[1] as Value[]).map(Number) as Point : undefined; };
    if (rep.args[0] === 'volume') out.volume = measure();
    else if (rep.args[0] === 'surface area') out.area = measure();
    else if (rep.args[0] === 'centroid') out.centroid = pointNamed();
    else if (rep.args[0] === 'bounding box') { const min = pointNamed('minimum point'), max = pointNamed('maximum point'); if (min && max) out.box = { min, max }; }
  }
  return out;
}

/** One property compared: the file's value, the model's, and the difference measured against its limit. */
export interface ValidationCheck { readonly expected: number | Point; readonly actual: number | Point; readonly difference: number; readonly limit: number; readonly ok: boolean }
/**
 * The file's validation properties against the model read from it (its volume, area and centroid as measured
 * here). Limits are CAx-IF's: volume and area within 1 %, the centroid within 0.1 % of the box's diagonal.
 */
export function compareValidationProperties(expected: StepValidationProperties, actual: { readonly volume: number; readonly area: number; readonly centroid: Point; readonly box: { readonly min: Point; readonly max: Point } }): { readonly volume?: ValidationCheck; readonly area?: ValidationCheck; readonly centroid?: ValidationCheck; readonly ok: boolean } {
  const rel = (e: number, a: number): ValidationCheck => ({ expected: e, actual: a, difference: Math.abs(a - e) / Math.max(Math.abs(e), 1e-300), limit: 0.01, ok: Math.abs(a - e) <= 0.01 * Math.abs(e) });
  const box = expected.box ?? actual.box, diagonal = Math.hypot(box.max[0] - box.min[0], box.max[1] - box.min[1], box.max[2] - box.min[2]);
  const volume = expected.volume === undefined ? undefined : rel(expected.volume, actual.volume);
  const area = expected.area === undefined ? undefined : rel(expected.area, actual.area);
  const centroid = expected.centroid === undefined ? undefined : (() => { const d = Math.hypot(...[0, 1, 2].map(k => actual.centroid[k] - expected.centroid![k])); return { expected: expected.centroid!, actual: actual.centroid, difference: d, limit: 1e-3 * diagonal, ok: d <= 1e-3 * diagonal }; })();
  return { ...(volume ? { volume } : {}), ...(area ? { area } : {}), ...(centroid ? { centroid } : {}), ok: [volume, area, centroid].every(c => !c || c.ok) };
}

import { brepInput } from '../brep/brep-core.js';
import { reportStageProgress, throwIfCancelled } from '../core/cancel.js';

export const DERIVED = Object.freeze({ derived: true } as const);
export type StepValue = number | string | { ref: number } | { enum: string } | null | typeof DERIVED | StepValue[] | { type: string; args: StepValue[] };
export interface StepEntity { type: string; args: StepValue[]; parts?: { type: string; args: StepValue[] }[]; zeroOffsetDistance?: true }
export const stepRefuse = (detail: string): never => { brepInput('STEP: ' + detail); };
export function refIdOf(v: StepValue | undefined): number | null {
  return v && typeof v === 'object' && 'ref' in v ? v.ref : null;
}
export function enumOf(v: StepValue | undefined): string | null {
  return v && typeof v === 'object' && 'enum' in v ? v.enum : null;
}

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
        if (end < 0) stepRefuse('unterminated comment');
        chunks.push(source.slice(start, i), ' ');
        i = end + 1; start = end + 2;
      }
    }
    if (quoted) stepRefuse('unterminated string');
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
      if (!closed) stepRefuse('unterminated string');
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
  if (dataStart < 0) return stepRefuse('no DATA section');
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
        if (singleSection && clean.slice(semi + 1).trim() !== 'END-ISO-10303-21;') stepRefuse('expected one DATA section');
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
      if (!closed) stepRefuse('unterminated string');
    } else if (ch === 59) {
      let a = statement, b = i;
      while (a < b && space(clean, a)) a++;
      while (b > a && space(clean, b - 1)) b--;
      if (b - a === 6 && clean.charCodeAt(a) === 69 && clean.slice(a, b) === 'ENDSEC') {
        if (singleSection && clean.slice(i + 1).trim() !== 'END-ISO-10303-21;') stepRefuse('expected one DATA section');
        return clean.slice(dataStart, statement);
      }
      statement = i + 1;
    }
  }
  return stepRefuse('no DATA section');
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
export function parseStepData(source: string, strictRecords = false): Map<number, StepEntity> {
  const s = dataSection(source, strictRecords), out = new Map<number, StepEntity>();
  const sLen = s.length;
  const zeroOffsetArgs = new WeakSet<StepValue[]>();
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
  const value = (offsetArgs = false, depth = 0): StepValue => {
    if (depth > MAX_STEP_VALUE_DEPTH) stepRefuse(`nesting depth exceeds ${MAX_STEP_VALUE_DEPTH}`);
    if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
    const ch = s.charCodeAt(i);
    if (ch === 40) { // '('
      i++; const list: StepValue[] = [];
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
        stepRefuse(`bad list near ${s.slice(i, i + 20)}`);
      }
    }
    if (ch === 39) { // '\''
      i++;
      if (i < sLen && s.charCodeAt(i) === 39 && (i + 1 >= sLen || s.charCodeAt(i + 1) !== 39)) {
        i++; return '';
      }
      const q0 = s.indexOf("'", i);
      if (q0 < 0) stepRefuse('unterminated string');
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
        if (q < 0) stepRefuse('unterminated string');
        t += s.slice(i, q);
        if (q + 1 < sLen && s.charCodeAt(q + 1) === 39) { t += "'"; i = q + 2; continue; }
        i = q + 1;
        return decodeStepText(t);
      }
    }
    if (ch === 35) { // '#'
      i++;
      const refNum = readDigits();
      if (refNum < 0) return stepRefuse('bad instance reference');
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
      return stepRefuse('bad enumeration');
    }
    if (ch === 36) { i++; return null; } // '$'
    if (ch === 42) { i++; return DERIVED; } // '*'
    const num = readNumber();
    if (num !== undefined) return num;
    const word = readWord();
    if (word !== null) { if (i < sLen && isWsCode(s.charCodeAt(i))) ws(); const args = value(false, depth + 1); return { type: word, args: args as StepValue[] }; } // a typed parameter (LENGTH_MEASURE(…))
    return stepRefuse(`unexpected ${s.slice(i, i + 20)}`);
  };
  const tryFastVec3 = (): StepValue[] | null => {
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
    if (s.charCodeAt(i) !== 35) stepRefuse(`expected an instance near ${s.slice(i, i + 30)}`);
    const headStart = i++;
    const entId = readDigits();
    if (entId < 0) stepRefuse(`expected an instance near ${s.slice(headStart, headStart + 30)}`);
    if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
    if (s.charCodeAt(i) !== 61) stepRefuse(`expected an instance near ${s.slice(headStart, headStart + 30)}`);
    i++;
    if (strictRecords && out.has(entId)) stepRefuse('duplicate instance number');
    if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
    if (s.charCodeAt(i) === 40) { // '('
      i++; const parts: { type: string; args: StepValue[] }[] = [];
      for (;;) {
        if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
        if (s.charCodeAt(i) === 41) { i++; break; }
        const w = readWord(); if (w === null) stepRefuse('bad complex instance');
        parts.push({ type: w!, args: value() as StepValue[] });
      }
      out.set(entId, { type: 'COMPLEX', args: [], parts });
    } else {
      const w = readWord(); if (w === null) stepRefuse('expected an entity name');
      if (w === 'CARTESIAN_POINT' || w === 'DIRECTION') {
        const fast = tryFastVec3();
        if (fast !== null) {
          out.set(entId, { type: w, args: fast });
          if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
          if (s.charCodeAt(i) === 59) i++;
          else if (strictRecords) stepRefuse('expected an instance terminator');
          continue;
        }
      }
      const args = value(w === 'OFFSET_SURFACE') as StepValue[];
      out.set(entId, { type: w!, args, ...(zeroOffsetArgs.has(args) ? { zeroOffsetDistance: true as const } : {}) });
    }
    if (i < sLen && isWsCode(s.charCodeAt(i))) ws();
    if (s.charCodeAt(i) === 59) i++; // ';'
    else if (strictRecords) stepRefuse('expected an instance terminator');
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
export const recipeReference = (value: StepValue | undefined) => value && typeof value === 'object' && 'ref' in value ? value.ref : undefined;
export const recipeEnum = (value: StepValue | undefined, label: string) =>
  value != null && typeof value === 'object' && 'enum' in value && value.enum === label;

function recipeSiLengthUnit(entity: StepEntity | undefined, prefix: 'CENTI' | 'MILLI'): boolean {
  const parts = entity?.parts;
  if (parts?.length !== 3) return false;
  const [length, named, si] = parts;
  return length.type === 'LENGTH_UNIT' && length.args.length === 0
    && named.type === 'NAMED_UNIT' && named.args.length === 1 && named.args[0] === DERIVED
    && si.type === 'SI_UNIT' && si.args.length === 2 && recipeEnum(si.args[0], prefix) && recipeEnum(si.args[1], 'METRE');
}

function inchRecipeUnit(data: Map<number, StepEntity>, unit: StepEntity | undefined) {
  const parts = unit?.parts;
  if (parts?.length !== 3) return stepRefuse('expected an INCH conversion-based length unit');
  const [conversion, length, named] = parts;
  if (conversion.type !== 'CONVERSION_BASED_UNIT' || conversion.args.length !== 2 || conversion.args[0] !== 'INCH'
    || length.type !== 'LENGTH_UNIT' || length.args.length !== 0 || named.type !== 'NAMED_UNIT' || named.args.length !== 1)
    return stepRefuse('expected an INCH conversion-based length unit');
  const measureId = recipeReference(conversion.args[1]) ?? -1, dimensionId = recipeReference(named.args[0]) ?? -1;
  const measure = data.get(measureId), dimensions = data.get(dimensionId);
  const dimensionArgs = dimensions?.args;
  if (dimensions?.type !== 'DIMENSIONAL_EXPONENTS' || dimensionArgs?.length !== 7
    || dimensionArgs.some((value, index) => value !== (index === 0 ? 1 : 0)))
    return stepRefuse('INCH must have length dimensions');
  const value = measure?.args[0], basisId = recipeReference(measure?.args[1]) ?? -1, basis = data.get(basisId);
  if (measure?.type !== 'LENGTH_MEASURE_WITH_UNIT' || measure.args.length !== 2 || !value || typeof value !== 'object'
    || !('type' in value) || value.type !== 'LENGTH_MEASURE' || value.args.length !== 1 || value.args[0] !== 25.4
    || !basis || !recipeSiLengthUnit(basis, 'MILLI')) return stepRefuse('INCH must use a 25.4 millimetre conversion measure');
  return { millimetreUnit: basis, auxiliary: new Set([measureId, dimensionId, basisId]) };
}

function recipeRecordsInMillimetres(data: Map<number, StepEntity>, contextValue: StepValue, from: RecipeLengthUnit) {
  const context = data.get(recipeReference(contextValue) ?? -1);
  const sets = context?.parts?.filter(part => part.type === 'GLOBAL_UNIT_ASSIGNED_CONTEXT');
  const units = sets?.length === 1 ? sets[0].args[0] : undefined;
  if (!Array.isArray(units)) return stepRefuse('expected an active STEP unit context');
  const lengths = units.map(recipeReference).filter((id): id is number => id !== undefined
    && !!data.get(id)?.parts?.some(part => part.type === 'LENGTH_UNIT'));
  if (lengths.length !== 1) return stepRefuse('expected one active STEP length unit');
  const id = lengths[0], unit = data.get(id);
  let canonicalUnit: StepEntity, auxiliary = new Set<number>();
  if (from === 'cm') {
    if (!unit || !recipeSiLengthUnit(unit, 'CENTI')) return stepRefuse('expected the active SI centimetre length unit');
    canonicalUnit = { ...unit, parts: unit.parts?.map(part => part.type === 'SI_UNIT'
      ? { ...part, args: [{ enum: 'MILLI' }, part.args[1]] } : part) };
  } else {
    const conversion = inchRecipeUnit(data, unit);
    canonicalUnit = conversion.millimetreUnit;
    auxiliary = conversion.auxiliary;
  }
  const factor = from === 'cm' ? 10 : 25.4, sourceLengths = new Map<number, number>();
  const mm = (value: StepValue) => {
    if (typeof value !== 'number' || !Number.isFinite(value * factor)) return stepRefuse('invalid STEP length');
    const converted = value * factor, prior = sourceLengths.get(converted);
    if (prior !== undefined && prior !== value) return stepRefuse('distinct STEP lengths collapse in millimetres');
    sourceLengths.set(converted, value);
    return converted;
  };
  const record = (number: number, entity: StepEntity): StepEntity => {
    if (number === id) return canonicalUnit;
    const args = entity.args.slice();
    if (entity.type === 'CARTESIAN_POINT') {
      if (!Array.isArray(args[1]) || args[1].length !== 3) return stepRefuse('expected a three-dimensional STEP point');
      args[1] = args[1].map(mm);
    } else if (entity.type === 'VECTOR') args[2] = mm(args[2]);
    else if (entity.type === 'UNCERTAINTY_MEASURE_WITH_UNIT') {
      const measure = args[0];
      if (recipeReference(args[1]) !== id || !measure || typeof measure !== 'object' || !('type' in measure)
        || measure.type !== 'LENGTH_MEASURE' || measure.args.length !== 1) return stepRefuse('expected an uncertainty in the active length unit');
      args[0] = { ...measure, args: [mm(measure.args[0])] };
    } else return entity;
    return { ...entity, args };
  };
  return { record, auxiliary };
}

function recipeValueKey(
  value: StepValue,
  visitId: (id: number) => number,
): unknown {
  if (typeof value === 'string') return '';
  if (typeof value === 'number' && !Number.isFinite(value)) return stepRefuse('non-finite recipe coordinate');
  if (Array.isArray(value)) return value.map(item => recipeValueKey(item, visitId));
  if (value && typeof value === 'object') {
    if ('ref' in value) return { ref: visitId(value.ref) };
    if ('type' in value) return { type: value.type, args: value.args.map(item => recipeValueKey(item, visitId)) };
  }
  return value;
}

function visitStepRecipeEntity(
  id: number,
  data: ReadonlyMap<number, StepEntity>,
  normalized: ReturnType<typeof recipeRecordsInMillimetres> | undefined,
  ids: Map<number, number>,
  records: unknown[],
): number {
  const previous = ids.get(id);
  if (previous !== undefined) return previous;
  const raw = data.get(id);
  if (!raw) return stepRefuse('missing recipe geometry instance');
  const entity = normalized?.record(id, raw) ?? raw;
  const ordinal = ids.size;
  ids.set(id, ordinal);
  const nextVisit = (refId: number) => visitStepRecipeEntity(refId, data, normalized, ids, records);
  records[ordinal] = [
    entity.type,
    entity.args.map(arg => recipeValueKey(arg, nextVisit)),
    entity.parts?.map(part => [part.type, part.args.map(arg => recipeValueKey(arg, nextVisit))]),
  ];
  return ordinal;
}

/** @internal Compare the submitted writer-profile geometry before import normalizes it. */
export function stepGeometryRecipeKey(source: string, normalize?: RecipeLengthUnit): string {
  const data = parseStepData(source, true);
  const representations = [...data].filter(([, entity]) => entity.type === 'ADVANCED_BREP_SHAPE_REPRESENTATION');
  if (representations.length !== 1) return stepRefuse('expected one advanced B-rep representation');
  const root = representations[0][0];
  const definitions = [...data.values()].filter(entity => entity.type === 'SHAPE_DEFINITION_REPRESENTATION');
  const represented = definitions[0]?.args[1];
  if (definitions.length !== 1 || !represented || typeof represented !== 'object' || !('ref' in represented) || represented.ref !== root)
    return stepRefuse('expected one product shape linked to the B-rep representation');
  const normalized = normalize ? recipeRecordsInMillimetres(data, representations[0][1].args[2], normalize) : undefined;

  // Preserve reference sharing and every geometric argument. Record numbers and descriptive strings can change.
  const ids = new Map<number, number>(), records: unknown[] = [];
  visitStepRecipeEntity(root, data, normalized, ids, records);
  for (const [id, entity] of data) {
    if (!ids.has(id) && !normalized?.auxiliary.has(id) && !recipeMetadata.has(entity.type)) stepRefuse('extra geometry or units outside the recipe representation');
  }
  return JSON.stringify(records);
}

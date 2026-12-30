// Internal strict JSON decoder & descriptor-value own-data copier shared by barocss-cad-interop JSON readers.

export type StrictJsonDiagnosticCode = 'INPUT' | 'JSON' | 'OWNED' | 'BUDGET' | 'SCHEMA' | 'NATIVE';

export interface StrictJsonLimits {
  readonly utf8Bytes: number;
  readonly utf16Units: number;
  readonly values: number;
  readonly depth: number;
  readonly recordFields: number;
  readonly arrayElements: number;
  readonly stringUnits: number;
  readonly keyUnits: number;
}

function createStrictJsonMetrics(rawUtf8Bytes: number, rawUtf16Units: number) {
  return {
    pass: 'strict-json-decode' as const,
    rawUtf8Bytes,
    rawUtf16Units,
    parsedValues: 0,
    maxDepth: 0,
    maxRecordFields: 0,
    maxArrayElements: 0,
    maxStringUnits: 0,
    decodedKeys: 0,
    numberTokens: 0,
    negativeZeroNumbers: 0,
  };
}

function createStrictOwnCopyMetrics() {
  return {
    pass: 'descriptor-own-copy' as const,
    copiedOccurrences: 0,
    maxDepth: 0,
    maxRecordFields: 0,
    maxArrayElements: 0,
    maxStringUnits: 0,
    propertyKeys: 0,
    negativeZeroNumbers: 0,
    aliasOccurrences: 0,
    uniqueObjects: 0,
    canonicalUtf8Bytes: 1,
    canonicalUtf16Units: 1,
  };
}

export type StrictJsonErrorFactory = (
  code: StrictJsonDiagnosticCode,
  message: string,
  cause?: unknown,
) => Error;

interface StrictJsonParseState {
  readonly text: string;
  readonly limits: StrictJsonLimits;
  readonly makeError: StrictJsonErrorFactory;
  readonly metrics: ReturnType<typeof createStrictJsonMetrics>;
  readonly numberPattern: RegExp;
  position: number;
}

interface StrictOwnCopyState {
  readonly limits: StrictJsonLimits;
  readonly makeError: StrictJsonErrorFactory;
  readonly metrics: ReturnType<typeof createStrictOwnCopyMetrics>;
  readonly ancestors: Set<object>;
  readonly seen: WeakSet<object>;
}

const JSON_ESCAPES: Readonly<Record<string, string>> = {
  '"': '"',
  '\\': '\\',
  '/': '/',
  b: '\b',
  f: '\f',
  n: '\n',
  r: '\r',
  t: '\t',
};

function strictAssert(
  condition: unknown,
  makeError: StrictJsonErrorFactory,
  code: StrictJsonDiagnosticCode,
  message: string,
): asserts condition {
  if (!condition) throw makeError(code, message);
}

/** Exact scalar UTF8 count; never encode-replace a lone UTF16 surrogate. */
export function strictScalarUtf8Bytes(
  text: string,
  makeError: StrictJsonErrorFactory,
  code: StrictJsonDiagnosticCode = 'JSON',
): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const value = text.charCodeAt(i);
    if (value < 128) bytes++;
    else if (value < 2048) bytes += 2;
    else if (value >= 0xd800 && value <= 0xdbff) {
      const next = text.charCodeAt(++i);
      strictAssert(next >= 0xdc00 && next <= 0xdfff, makeError, code, 'Unpaired Unicode surrogate refused');
      bytes += 4;
    } else {
      strictAssert(value < 0xdc00 || value > 0xdfff, makeError, code, 'Unpaired Unicode surrogate refused');
      bytes += 3;
    }
  }
  return bytes;
}

function skipWhitespace(st: StrictJsonParseState): void {
  while (st.position < st.text.length && /[\t\n\r ]/.test(st.text[st.position])) {
    st.position++;
  }
}

function readJsonString(st: StrictJsonParseState): string {
  strictAssert(st.text[st.position++] === '"', st.makeError, 'JSON', 'JSON string required');
  let result = '';
  while (st.position < st.text.length) {
    const character = st.text[st.position++];
    if (character === '"') {
      strictScalarUtf8Bytes(result, st.makeError);
      st.metrics.maxStringUnits = Math.max(st.metrics.maxStringUnits, result.length);
      return result;
    }
    strictAssert(character.charCodeAt(0) >= 32, st.makeError, 'JSON', 'Unescaped JSON control character refused');
    if (character !== '\\') {
      result += character;
    } else {
      strictAssert(st.position < st.text.length, st.makeError, 'JSON', 'Incomplete JSON escape');
      const escape = st.text[st.position++];
      if (escape === 'u') {
        const hex = st.text.slice(st.position, st.position + 4);
        strictAssert(/^[0-9a-fA-F]{4}$/.test(hex), st.makeError, 'JSON', 'Malformed JSON Unicode escape');
        result += String.fromCharCode(Number.parseInt(hex, 16));
        st.position += 4;
      } else {
        strictAssert(Object.hasOwn(JSON_ESCAPES, escape), st.makeError, 'JSON', 'Unknown JSON escape');
        result += JSON_ESCAPES[escape];
      }
    }
    strictAssert(
      result.length <= st.limits.stringUnits,
      st.makeError,
      'BUDGET',
      'Decoded JSON string budget exceeded',
    );
  }
  throw st.makeError('JSON', 'Unterminated JSON string');
}

function readJsonValue(st: StrictJsonParseState, depth: number): unknown {
  strictAssert(
    ++st.metrics.parsedValues <= st.limits.values && depth <= st.limits.depth,
    st.makeError,
    'BUDGET',
    'JSON value/depth budget exceeded',
  );
  st.metrics.maxDepth = Math.max(st.metrics.maxDepth, depth);
  skipWhitespace(st);
  const character = st.text[st.position];
  if (character === '"') return readJsonString(st);
  if (character === '{') {
    st.position++;
    skipWhitespace(st);
    const entries: [string, unknown][] = [];
    const keys = new Set<string>();
    if (st.text[st.position] === '}') {
      st.position++;
      return {};
    }
    for (;;) {
      strictAssert(
        entries.length < st.limits.recordFields,
        st.makeError,
        'BUDGET',
        'JSON record field budget exceeded',
      );
      strictAssert(st.text[st.position] === '"', st.makeError, 'JSON', 'JSON object key required');
      const key = readJsonString(st);
      strictAssert(key.length <= st.limits.keyUnits, st.makeError, 'BUDGET', 'JSON decoded key budget exceeded');
      strictAssert(!keys.has(key), st.makeError, 'JSON', 'Duplicate decoded JSON key');
      keys.add(key);
      st.metrics.decodedKeys++;
      skipWhitespace(st);
      strictAssert(st.text[st.position++] === ':', st.makeError, 'JSON', 'JSON object colon required');
      entries.push([key, readJsonValue(st, depth + 1)]);
      st.metrics.maxRecordFields = Math.max(st.metrics.maxRecordFields, entries.length);
      skipWhitespace(st);
      const separator = st.text[st.position++];
      if (separator === '}') return Object.fromEntries(entries);
      strictAssert(separator === ',', st.makeError, 'JSON', 'JSON object comma or end required');
      skipWhitespace(st);
    }
  }
  if (character === '[') {
    st.position++;
    skipWhitespace(st);
    const result: unknown[] = [];
    if (st.text[st.position] === ']') {
      st.position++;
      return result;
    }
    for (;;) {
      strictAssert(
        result.length < st.limits.arrayElements,
        st.makeError,
        'BUDGET',
        'JSON dense array budget exceeded',
      );
      result.push(readJsonValue(st, depth + 1));
      st.metrics.maxArrayElements = Math.max(st.metrics.maxArrayElements, result.length);
      skipWhitespace(st);
      const separator = st.text[st.position++];
      if (separator === ']') return result;
      strictAssert(separator === ',', st.makeError, 'JSON', 'JSON array comma or end required');
    }
  }
  for (const [token, result] of [['true', true], ['false', false], ['null', null]] as const) {
    if (st.text.startsWith(token, st.position)) {
      st.position += token.length;
      return result;
    }
  }
  st.numberPattern.lastIndex = st.position;
  const match = st.numberPattern.exec(st.text);
  strictAssert(match !== null, st.makeError, 'JSON', 'JSON value required');
  st.position = st.numberPattern.lastIndex;
  const num = Number(match[0]);
  strictAssert(Number.isFinite(num), st.makeError, 'JSON', 'Nonfinite JSON number refused');
  st.metrics.numberTokens++;
  if (Object.is(num, -0)) st.metrics.negativeZeroNumbers++;
  return num;
}

export function parseStrictJsonDocument(
  text: string,
  limits: StrictJsonLimits,
  makeError: StrictJsonErrorFactory,
  notStringMessage: string,
): { value: unknown; metrics: ReturnType<typeof createStrictJsonMetrics> } {
  strictAssert(typeof text === 'string', makeError, 'INPUT', notStringMessage);
  strictAssert(text.length <= limits.utf16Units, makeError, 'BUDGET', 'Raw JSON UTF16 code-unit budget exceeded');
  const rawUtf8Bytes = strictScalarUtf8Bytes(text, makeError);
  strictAssert(rawUtf8Bytes <= limits.utf8Bytes, makeError, 'BUDGET', 'Raw JSON UTF8 byte budget exceeded');
  const metrics = createStrictJsonMetrics(rawUtf8Bytes, text.length);
  const st: StrictJsonParseState = {
    text,
    limits,
    makeError,
    metrics,
    numberPattern: /-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/y,
    position: 0,
  };
  const parsed = readJsonValue(st, 0);
  skipWhitespace(st);
  strictAssert(st.position === text.length, makeError, 'JSON', 'Trailing JSON data refused');
  return { value: parsed, metrics };
}

function accountOwnCopyCost(st: StrictOwnCopyState, bytes: number, units: number): void {
  st.metrics.canonicalUtf8Bytes += bytes;
  st.metrics.canonicalUtf16Units += units;
  strictAssert(
    st.metrics.canonicalUtf8Bytes <= st.limits.utf8Bytes && st.metrics.canonicalUtf16Units <= st.limits.utf16Units,
    st.makeError,
    'BUDGET',
    'Owned canonical JSON plus newline budget exceeded',
  );
}

function accountOwnCopyQuoted(st: StrictOwnCopyState, text: string, key = false): void {
  strictAssert(
    text.length <= (key ? st.limits.keyUnits : st.limits.stringUnits),
    st.makeError,
    'BUDGET',
    key ? 'Owned key budget exceeded' : 'Owned string budget exceeded',
  );
  strictScalarUtf8Bytes(text, st.makeError, 'OWNED');
  const encoded = JSON.stringify(text);
  accountOwnCopyCost(st, strictScalarUtf8Bytes(encoded, st.makeError, 'OWNED'), encoded.length);
  if (!key) st.metrics.maxStringUnits = Math.max(st.metrics.maxStringUnits, text.length);
}

function copyOwnValue(st: StrictOwnCopyState, value: unknown, depth: number): unknown {
  strictAssert(
    ++st.metrics.copiedOccurrences <= st.limits.values && depth <= st.limits.depth,
    st.makeError,
    'BUDGET',
    'Owned occurrence/depth budget exceeded',
  );
  st.metrics.maxDepth = Math.max(st.metrics.maxDepth, depth);
  if (value === null) {
    accountOwnCopyCost(st, 4, 4);
    return value;
  }
  if (typeof value === 'boolean') {
    const size = value ? 4 : 5;
    accountOwnCopyCost(st, size, size);
    return value;
  }
  if (typeof value === 'number') {
    strictAssert(Number.isFinite(value), st.makeError, 'OWNED', 'Finite own numbers required');
    const token = Object.is(value, -0) ? '-0' : String(value);
    if (Object.is(value, -0)) st.metrics.negativeZeroNumbers++;
    accountOwnCopyCost(st, token.length, token.length);
    return value;
  }
  if (typeof value === 'string') {
    accountOwnCopyQuoted(st, value);
    return value;
  }
  strictAssert(value !== null && typeof value === 'object', st.makeError, 'OWNED', 'Plain supported own data required');
  strictAssert(!st.ancestors.has(value), st.makeError, 'OWNED', 'Own ancestor cycle refused');
  const array = Array.isArray(value);
  const keys = Reflect.ownKeys(value);
  strictAssert(
    keys.length <= (array ? st.limits.arrayElements + 1 : st.limits.recordFields),
    st.makeError,
    'BUDGET',
    'Owned key-count budget exceeded before descriptors',
  );
  const prototype = Object.getPrototypeOf(value);
  strictAssert(
    array ? prototype === Array.prototype : prototype === Object.prototype || prototype === null,
    st.makeError,
    'OWNED',
    'Foreign own-data prototype refused',
  );
  strictAssert(keys.every((key) => typeof key === 'string'), st.makeError, 'OWNED', 'Symbolic own keys refused');
  const stringKeys = keys as string[];
  for (const key of stringKeys) {
    strictAssert(key.length <= st.limits.keyUnits, st.makeError, 'BUDGET', 'Owned key budget exceeded');
    strictScalarUtf8Bytes(key, st.makeError, 'OWNED');
  }
  const descriptors = Object.getOwnPropertyDescriptors(value);
  strictAssert(
    stringKeys.every((key) => 'value' in descriptors[key] && (array && key === 'length' || descriptors[key].enumerable === true)),
    st.makeError,
    'OWNED',
    'Getter or hidden own data refused',
  );
  if (st.seen.has(value)) st.metrics.aliasOccurrences++;
  else {
    st.seen.add(value);
    st.metrics.uniqueObjects++;
  }
  st.ancestors.add(value);
  try {
    accountOwnCopyCost(st, 2, 2);
    if (array) {
      const length: unknown = descriptors.length?.value;
      strictAssert(
        typeof length === 'number' && Number.isInteger(length) && length >= 0 && length <= st.limits.arrayElements,
        st.makeError,
        'BUDGET',
        'Owned dense array length budget exceeded',
      );
      strictAssert(keys.length === length + 1, st.makeError, 'OWNED', 'Sparse or extra-field own array refused');
      st.metrics.maxArrayElements = Math.max(st.metrics.maxArrayElements, length);
      const result: unknown[] = [];
      for (let index = 0; index < length; index++) {
        const descriptor = descriptors[String(index)];
        strictAssert(descriptor?.enumerable && 'value' in descriptor, st.makeError, 'OWNED', 'Dense own array data required');
        if (index) accountOwnCopyCost(st, 1, 1);
        result.push(copyOwnValue(st, descriptor.value, depth + 1));
      }
      return result;
    }
    st.metrics.maxRecordFields = Math.max(st.metrics.maxRecordFields, keys.length);
    const entries: [string, unknown][] = [];
    for (const [index, key] of stringKeys.entries()) {
      if (index) accountOwnCopyCost(st, 1, 1);
      accountOwnCopyQuoted(st, key, true);
      accountOwnCopyCost(st, 1, 1);
      st.metrics.propertyKeys++;
      entries.push([key, copyOwnValue(st, descriptors[key].value, depth + 1)]);
    }
    return Object.fromEntries(entries);
  } finally {
    st.ancestors.delete(value);
  }
}

export function copyStrictOwnDataDocument(
  input: unknown,
  limits: StrictJsonLimits,
  isOwnError: (cause: unknown) => boolean,
  makeError: StrictJsonErrorFactory,
): { value: unknown; metrics: ReturnType<typeof createStrictOwnCopyMetrics> } {
  const metrics = createStrictOwnCopyMetrics();
  const st: StrictOwnCopyState = {
    limits,
    makeError,
    metrics,
    ancestors: new Set<object>(),
    seen: new WeakSet<object>(),
  };
  try {
    return { value: copyOwnValue(st, input, 0), metrics };
  } catch (cause) {
    if (isOwnError(cause)) throw cause;
    throw makeError('OWNED', 'Own descriptor snapshot refused', cause);
  }
}

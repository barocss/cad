// Deterministic export contract & content-hash reporting (#4068).
// Pure TypeScript, zero external dependencies (browser / Worker / Node safe).

/** Canonical pinned ISO-8601 UTC timestamp for deterministic STEP FILE_NAME headers. */
export const DETERMINISTIC_STEP_TIMESTAMP = '1970-01-01T00:00:00Z';

export type DeterministicExportFormat = 'step' | 'stl' | 'glb' | 'svg' | 'dxf' | 'pdf';

export interface ExportNonDeterministicElement {
  readonly field: string;
  readonly reason: string;
  readonly mitigation: string;
}

export interface ExportDeterminismReport {
  readonly schema: 'barocss-export-determinism';
  readonly version: 1;
  readonly format: DeterministicExportFormat;
  readonly deterministic: boolean;
  readonly sha256: string;
  readonly bytes: number;
  readonly pinnedParameters: Readonly<Record<string, string | number | boolean>>;
  readonly nonDeterministicElements: readonly ExportNonDeterministicElement[];
}

export interface FormatDeterminismContract {
  readonly format: 'step' | 'stl' | 'glb';
  readonly byteIdenticalByDefault: boolean;
  readonly pinnedDefaults: Readonly<Record<string, string | number | boolean>>;
  readonly configurableVariableElements: readonly ExportNonDeterministicElement[];
}

/**
 * Documented per-format determinism contract for 3D CAD exports.
 * High-level CLI/MCP/Studio export pipelines pin all variable metadata by default so repeated exports
 * of the same input produce byte-identical output and identical SHA-256 digests.
 */
export const EXPORT_DETERMINISM_CONTRACTS: Readonly<Record<'step' | 'stl' | 'glb', FormatDeterminismContract>> = Object.freeze({
  step: Object.freeze({
    format: 'step',
    byteIdenticalByDefault: true,
    pinnedDefaults: Object.freeze({
      timestamp: DETERMINISTIC_STEP_TIMESTAMP,
      floatZeroCanonicalized: true,
      entityOrdering: 'deterministic',
    }),
    configurableVariableElements: Object.freeze([
      Object.freeze({
        field: 'FILE_NAME.time_stamp',
        reason: 'ISO 10303-21 STEP headers include a creation timestamp; low-level exportStep()/exportStepAssembly() defaults to the wall clock when options.timestamp is omitted.',
        mitigation: `High-level exportDocument()/export_step pin timestamp to "${DETERMINISTIC_STEP_TIMESTAMP}" by default; callers of low-level exportStep() should pass { timestamp: DETERMINISTIC_STEP_TIMESTAMP } for byte-identical output.`,
      }),
    ]),
  }),
  stl: Object.freeze({
    format: 'stl',
    byteIdenticalByDefault: true,
    pinnedDefaults: Object.freeze({
      floatZeroCanonicalized: true,
      bodyOrder: 'sorted-by-key',
      headerTimestamp: false,
    }),
    configurableVariableElements: Object.freeze([]),
  }),
  glb: Object.freeze({
    format: 'glb',
    byteIdenticalByDefault: true,
    pinnedDefaults: Object.freeze({
      floatZeroCanonicalized: true,
      bodyOrder: 'sorted-by-key',
      jsonPaddingByte: '0x20',
      binPaddingByte: '0x00',
    }),
    configurableVariableElements: Object.freeze([]),
  }),
});

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const SHA256_W = new Uint32Array(64);
const UTF8_ENCODER = new TextEncoder();

/** Compute lowercase 64-hex SHA-256 digest of bytes or UTF-8 string (FIPS 180-4, zero dependencies). */
export function computeExportSha256(payload: Uint8Array | string): string {
  const bytes = typeof payload === 'string' ? UTF8_ENCODER.encode(payload) : payload;
  const n = bytes.byteLength;
  const total = Math.ceil((n + 9) / 64) * 64;
  const m = new Uint8Array(total);
  m.set(bytes);
  m[n] = 0x80;
  const bits = n * 8;
  const view = new DataView(m.buffer);
  view.setUint32(total - 8, Math.floor(bits / 0x100000000));
  view.setUint32(total - 4, bits >>> 0);
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;
  let h4 = 0x510e527f;
  let h5 = 0x9b05688c;
  let h6 = 0x1f83d9ab;
  let h7 = 0x5be0cd19;
  for (let off = 0; off < total; off += 64) {
    for (let t = 0; t < 16; t++) SHA256_W[t] = view.getUint32(off + t * 4);
    for (let t = 16; t < 64; t++) {
      const x = SHA256_W[t - 15];
      const y = SHA256_W[t - 2];
      const s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
      const s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
      SHA256_W[t] = (SHA256_W[t - 16] + s0 + SHA256_W[t - 7] + s1) >>> 0;
    }
    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;
    for (let t = 0; t < 64; t++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (h + S1 + ch + SHA256_K[t] + SHA256_W[t]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }
  return (
    h0.toString(16).padStart(8, '0') +
    h1.toString(16).padStart(8, '0') +
    h2.toString(16).padStart(8, '0') +
    h3.toString(16).padStart(8, '0') +
    h4.toString(16).padStart(8, '0') +
    h5.toString(16).padStart(8, '0') +
    h6.toString(16).padStart(8, '0') +
    h7.toString(16).padStart(8, '0')
  );
}

export interface BuildExportDeterminismReportOptions {
  readonly format: DeterministicExportFormat;
  readonly bytes: number;
  readonly sha256: string;
  readonly pinnedParameters?: Readonly<Record<string, string | number | boolean>>;
  readonly nonDeterministicElements?: readonly ExportNonDeterministicElement[];
}

/** Build a structured determinism & content-hash report for an exported artifact. */
export function buildExportDeterminismReport(options: BuildExportDeterminismReportOptions): ExportDeterminismReport {
  const nonDeterministicElements = options.nonDeterministicElements ? [...options.nonDeterministicElements] : [];
  return {
    schema: 'barocss-export-determinism',
    version: 1,
    format: options.format,
    deterministic: nonDeterministicElements.length === 0,
    sha256: options.sha256,
    bytes: options.bytes,
    pinnedParameters: { ...(options.pinnedParameters ?? {}) },
    nonDeterministicElements,
  };
}

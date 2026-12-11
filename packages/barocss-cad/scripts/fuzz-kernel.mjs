#!/usr/bin/env node
/**
 * 10,000-Seed Deterministic Kernel & Parser Fuzzer (`@barocss/cad`, M5.2).
 *
 * Enforces the v1.0.0 GA Zero-Crash Enterprise Contract across 4 fuzz families:
 *   1. Primitives & Sketches (degenerate, NaN/Inf, zero/negative, self-intersecting, far-origin)
 *   2. Booleans (union/difference/intersection across overlapping, disjoint, coplanar, tangent, tilted)
 *   3. Modifiers (fillet, chamfer, shell, draft, offsetFace, split with valid & adversarial params)
 *   4. File Exchange Parsers (STEP, STEP Assembly, IGES, DXF, STL fed truncated/mutated/garbage payloads)
 *
 * Invariants verified on every seed:
 *   - 0 Uncaught non-structured exceptions (TypeError / RangeError / ReferenceError / stack overflow)
 *   - 0 Silent invalid B-Reps (`checkBrep(brep, { strict: true }).valid === true` on every returned solid)
 *   - 0 Per-seed hangs (`elapsedMs <= perSeedBudgetMs`)
 *
 * Usage:
 *   node packages/barocss-cad/scripts/fuzz-kernel.mjs [--seeds 10000] [--seed-offset 1] [--budget-ms 500] [--json]
 */
import { performance } from 'node:perf_hooks';
import {
  BarocssError,
  booleanAnalytic,
  checkBrep,
  evaluateCadPart,
  exportStep,
  exportStepAssembly,
  exportIGES,
  importGeneralIGES,
  importStep,
  importStepAssembly,
  outputOf,
  parseDxf,
  STEP_IDENTITY_PLACEMENT,
  transformBrep,
  writeDxf,
} from '../dist/index.js';
import { encodeAsciiStl, encodeBinaryStl } from '../dist/io/index.js';
import { readStl } from '../dist/mesh/index.js';
import { part } from '../dist/api/index.js';
import { tessellateBrep } from '../dist/brep/index.js';

function parseArgs(argv) {
  let seeds = 10000;
  let seedOffset = 1;
  let budgetMs = 1500;
  let json = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seeds' && argv[i + 1]) seeds = Math.max(1, Number(argv[++i]));
    else if (a === '--seed-offset' && argv[i + 1]) seedOffset = Math.max(1, Number(argv[++i]));
    else if (a === '--budget-ms' && argv[i + 1]) budgetMs = Math.max(50, Number(argv[++i]));
    else if (a === '--json') json = true;
  }
  return { seeds, seedOffset, budgetMs, json };
}

/** Deterministic 32-bit PRNG (Mulberry32). */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function randRange(rng, lo, hi) {
  return lo + (hi - lo) * rng();
}

function isStructuredKernelError(err) {
  if (!err || typeof err !== 'object') return false;
  if (err instanceof BarocssError) return true;
  // Uncaught JS engine errors are NEVER acceptable structured refusals
  if (
    err instanceof TypeError ||
    err instanceof RangeError ||
    err instanceof ReferenceError ||
    err instanceof SyntaxError ||
    err instanceof URIError
  ) {
    return false;
  }
  const code = err.code;
  return typeof code === 'string' && code.length > 0;
}

function makeBox(dx, dy, dz, ox = 0, oy = 0, oz = 0) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [ox, oy], max: [ox + dx, oy + dy] },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: dz },
    ],
  });
  const b = outputOf(snap, 'ex').brep;
  return oz === 0 ? b : transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, oz] });
}

function makeCyl(r, h, cx = 0, cy = 0, oz = 0) {
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'circle', center: [cx, cy], radius: r },
      { id: 'ex', kind: 'extrude', sketch: 'sk', height: h },
    ],
  });
  const b = outputOf(snap, 'ex').brep;
  return oz === 0 ? b : transformBrep(b, { matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1], offset: [0, 0, oz] });
}

function rotZMatrix(deg) {
  const rad = (deg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, -s, 0, s, c, 0, 0, 0, 1];
}

// Prebuild valid seed payloads once for fast deterministic parser mutation fuzzing
const BASE_BOX = makeBox(20, 15, 10);
const BASE_CYL = makeCyl(8, 16, 10, 7.5, -3);
const VALID_STEP = exportStep(BASE_BOX, { schema: 'AP242' });
const VALID_STEP_ASM = exportStepAssembly({
  schema: 'AP242',
  rootId: 'root',
  definitions: [
    { id: 'p1', name: 'Box', breps: [BASE_BOX], occurrences: [] },
    {
      id: 'root',
      name: 'Asm',
      breps: [],
      occurrences: [
        {
          id: 'occ1',
          name: 'Box_1',
          definitionId: 'p1',
          placement: STEP_IDENTITY_PLACEMENT,
        },
      ],
    },
  ],
});
const VALID_IGES = [
  'BaroCSS CAD Fuzz Seed                                                   S      1',
  '1H,,1H;,8Hfuzz_box,12Hfuzz_box.igs,11HBaroCSS CAD,11HBaroCSS CAD,32,38, G      1',
  '6,308,15,8Hfuzz_box,1.,2,2HMM,1,0.01,15H20261212.000000,1E-5,100.,      G      2',
  '7HBaroCSS,7HBaroCSS,11,0,15H20261212.000000,;                           G      3',
  '     110       1       0       0       0       0       0       000000000D      1',
  '     110       0       0       1       0                        L1     0D      2',
  '110,0.0,0.0,0.0,20.0,0.0,0.0;                                          1P      1',
  'S      1G      3D      2P      1                                        T      1',
].join('\n') + '\n';
const VALID_DXF = writeDxf({
  units: 'mm',
  entities: [
    { type: 'line', a: [0, 0], b: [20, 0] },
    { type: 'line', a: [20, 0], b: [20, 10] },
    { type: 'circle', center: [10, 5], radius: 3 },
  ],
}).text;
const BASE_MESH = tessellateBrep(BASE_BOX);
const TEXT_DEC = new TextDecoder();
const VALID_ASCII_STL = TEXT_DEC.decode(encodeAsciiStl(BASE_MESH.positions, BASE_MESH.indices, 'fuzz_box'));
const VALID_BIN_STL = encodeBinaryStl(BASE_MESH.positions, BASE_MESH.indices, 'fuzz_box');
const TEXT_ENC = new TextEncoder();

function mutateText(rng, base) {
  const strategy = Math.floor(rng() * 10);
  if (strategy === 0) return '';
  if (strategy === 1) return '   \r\n\t\0  ';
  if (strategy === 2) {
    // Truncate at random point
    const cut = Math.floor(rng() * base.length);
    return base.slice(0, cut);
  }
  if (strategy === 3) {
    // Splice random garbage tokens
    const pos = Math.floor(rng() * base.length);
    const junk = pick(rng, ['#999999=(', 'NaN', 'Infinity', '-1e999', 'ENDSEC;', 'EOF\n', '(((())))', ';;;\0;;;', '$', '/*unclosed']);
    return base.slice(0, pos) + junk + base.slice(pos);
  }
  if (strategy === 4) {
    // Corrupt numeric literals
    return base.replace(/-?\d+\.\d+/g, (m) => (rng() < 0.25 ? pick(rng, ['NaN', '1e309', '0.0', '-99999999', 'abc', '']) : m));
  }
  if (strategy === 5) {
    // Shuffle random lines
    const lines = base.split('\n');
    for (let k = 0; k < Math.min(8, lines.length); k++) {
      const i = Math.floor(rng() * lines.length);
      const j = Math.floor(rng() * lines.length);
      const tmp = lines[i];
      lines[i] = lines[j];
      lines[j] = tmp;
    }
    return lines.join('\n');
  }
  if (strategy === 6) {
    // Delete random slice in the middle
    const a = Math.floor(rng() * base.length);
    const b = Math.min(base.length, a + Math.floor(rng() * Math.min(400, base.length - a + 1)));
    return base.slice(0, a) + base.slice(b);
  }
  if (strategy === 7) {
    // Pure random ASCII / symbols
    const alphabet = '0123456789ABCDEF#(),;=\n\r .-+$/*SOLIDENDSEC\0';
    const len = Math.floor(rng() * 256);
    let out = '';
    for (let i = 0; i < len; i++) out += alphabet[Math.floor(rng() * alphabet.length)];
    return out;
  }
  if (strategy === 8) {
    // Self-referential / cyclic entity IDs
    return base.replace(/#\d+/g, (m) => (rng() < 0.2 ? '#1' : m));
  }
  // Strategy 9: duplicate/repeat a chunk
  const cut = Math.floor(rng() * Math.min(200, base.length));
  return base.slice(0, cut).repeat(3) + base.slice(cut);
}

function mutateBytes(rng, baseBytes) {
  const mode = Math.floor(rng() * 5);
  if (mode === 0) return new Uint8Array(0);
  if (mode === 1) {
    const cut = Math.floor(rng() * baseBytes.length);
    return baseBytes.slice(0, cut);
  }
  if (mode === 2) {
    const copy = new Uint8Array(baseBytes);
    const flips = 1 + Math.floor(rng() * 12);
    for (let k = 0; k < flips && copy.length > 0; k++) {
      copy[Math.floor(rng() * copy.length)] = Math.floor(rng() * 256);
    }
    return copy;
  }
  if (mode === 3) {
    // Adversarial binary STL triangle count header (bytes 80..83)
    const copy = new Uint8Array(Math.max(84, baseBytes.length));
    copy.set(baseBytes.slice(0, copy.length));
    const dv = new DataView(copy.buffer);
    dv.setUint32(80, pick(rng, [0, 1, 999999, 0xffffffff]), true);
    return copy;
  }
  const len = Math.floor(rng() * 180);
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) out[i] = Math.floor(rng() * 256);
  return out;
}

const ADVERSARIAL_NUMS = Object.freeze([0, -0, -5, 1e-12, 1e-6, 1e6, 1e12, NaN, Infinity, -Infinity]);

function fuzzPrimitives(rng) {
  const variant = Math.floor(rng() * 6);
  if (variant === 0) {
    // Rectangle extrude with valid or adversarial dimensions
    const bad = rng() < 0.55;
    const dx = bad ? pick(rng, ADVERSARIAL_NUMS) : randRange(rng, 0.5, 200);
    const dy = bad && rng() < 0.5 ? pick(rng, ADVERSARIAL_NUMS) : randRange(rng, 0.5, 200);
    const h = bad && rng() < 0.5 ? pick(rng, ADVERSARIAL_NUMS) : randRange(rng, 0.5, 150);
    const ox = rng() < 0.2 ? randRange(rng, -5000, 5000) : 0;
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [ox, ox], max: [ox + dx, ox + dy] },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: h },
      ],
    });
    return { caseName: `rect-extrude(${dx},${dy},${h})`, brep: outputOf(snap, 'ex')?.brep };
  }
  if (variant === 1) {
    // Circle extrude / hole
    const bad = rng() < 0.55;
    const r = bad ? pick(rng, ADVERSARIAL_NUMS) : randRange(rng, 0.5, 80);
    const h = bad && rng() < 0.5 ? pick(rng, ADVERSARIAL_NUMS) : randRange(rng, 0.5, 120);
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'circle', center: [0, 0], radius: r },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: h },
      ],
    });
    return { caseName: `circle-extrude(${r},${h})`, brep: outputOf(snap, 'ex')?.brep };
  }
  if (variant === 2) {
    // Polygon sketch (collinear, self-intersecting bowtie, duplicate vertices, or valid convex/L-shape)
    const polyKind = Math.floor(rng() * 4);
    let points;
    if (polyKind === 0) points = [[0, 0], [10, 0], [20, 0]]; // collinear
    else if (polyKind === 1) points = [[0, 0], [10, 10], [10, 0], [0, 10]]; // self-intersecting bowtie
    else if (polyKind === 2) points = [[0, 0], [0, 0], [5, 0], [5, 5]]; // duplicate vertex
    else {
      const w = randRange(rng, 8, 60);
      const h = randRange(rng, 8, 60);
      points = [[0, 0], [w, 0], [w, h * 0.4], [w * 0.45, h * 0.4], [w * 0.45, h], [0, h]];
    }
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', profile: 'polygon', points },
        { id: 'ex', kind: 'extrude', sketch: 'sk', height: randRange(rng, 2, 40) },
      ],
    });
    return { caseName: `poly-extrude(k=${polyKind})`, brep: outputOf(snap, 'ex')?.brep };
  }
  if (variant === 3) {
    // Revolve with valid or adversarial angle / axis-crossing profile
    const angle = rng() < 0.45 ? pick(rng, [0, -90, 361, 720, NaN, Infinity]) : pick(rng, [90, 180, 270, 360]);
    const minX = rng() < 0.35 ? -5 : randRange(rng, 2, 15);
    const snap = evaluateCadPart({
      format: 'barocss-cad-part',
      version: 1,
      units: 'mm',
      parameters: {},
      features: [
        { id: 'sk', kind: 'sketch', plane: 'XZ', profile: 'rectangle', min: [minX, 0], max: [minX + 10, 15] },
        { id: 'rev', kind: 'revolve', sketch: 'sk', angle },
      ],
    });
    return { caseName: `revolve(angle=${angle},minX=${minX.toFixed(1)})`, brep: outputOf(snap, 'rev')?.brep };
  }
  if (variant === 4) {
    // Fluent API part() builder with random valid/invalid params
    const bad = rng() < 0.5;
    const w = bad ? pick(rng, ADVERSARIAL_NUMS) : randRange(rng, 10, 60);
    const d = randRange(rng, 10, 60);
    const h = randRange(rng, 5, 40);
    const p = part('fuzz').box({ w, d, h });
    return { caseName: `fluent-part(${w},${d},${h})`, brep: evaluateCadPart(p.doc).outputs[0]?.brep };
  }
  // Variant 5: Box + hole with edge-crossing or adversarial radius
  const hr = rng() < 0.5 ? pick(rng, [-3, 0, 50, NaN, Infinity]) : randRange(rng, 1, 6);
  const snap = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 'sk', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 30] },
      { id: 'b', kind: 'extrude', sketch: 'sk', height: 15 },
      { id: 'h', kind: 'hole', target: 'b', center: [15, 15], radius: hr },
    ],
  });
  return { caseName: `box-hole(r=${hr})`, brep: outputOf(snap, 'h')?.brep };
}

function fuzzBooleans(rng) {
  const op = pick(rng, ['union', 'difference', 'intersection']);
  const mode = Math.floor(rng() * 5);
  let a = BASE_BOX;
  let b;
  let label;

  if (mode === 0) {
    // Overlapping or disjoint shifted box
    const dx = randRange(rng, -25, 30);
    const dy = randRange(rng, -20, 25);
    const dz = randRange(rng, -12, 15);
    b = makeBox(12, 10, 8, dx, dy, dz);
    label = `box-box(${op},${dx.toFixed(1)},${dy.toFixed(1)},${dz.toFixed(1)})`;
  } else if (mode === 1) {
    // Coplanar-face box pair (exact Z=0 or Z=10 flush/overlap)
    const dx = pick(rng, [0, 10, 20, 20 + 1e-6]);
    const dz = pick(rng, [0, 10, -10]);
    b = makeBox(12, 15, 10, dx, 0, dz);
    label = `coplanar(${op},dx=${dx},dz=${dz})`;
  } else if (mode === 2) {
    // Box x Cylinder (through bore, tangent edge, or offset)
    const cx = pick(rng, [10, 0, 12, 25, randRange(rng, -5, 25)]);
    const cy = pick(rng, [7.5, 0, randRange(rng, -3, 18)]);
    const r = randRange(rng, 2, 9);
    b = makeCyl(r, 16, cx, cy, -3);
    label = `box-cyl(${op},cx=${cx.toFixed(1)},r=${r.toFixed(1)})`;
  } else if (mode === 3) {
    // Cylinder x Cylinder (coaxial, eccentric, tangent)
    a = BASE_CYL;
    const dx = pick(rng, [0, 4, 8, 12, randRange(rng, 0, 14)]);
    const r2 = randRange(rng, 2, 7);
    b = makeCyl(r2, 14, 10 + dx, 7.5, -2);
    label = `cyl-cyl(${op},dx=${dx.toFixed(1)},r2=${r2.toFixed(1)})`;
  } else {
    // Rotated box x box or far-origin pair
    const far = rng() < 0.4 ? 2000 : 0;
    a = far ? makeBox(20, 15, 10, far, far, 0) : BASE_BOX;
    const angle = pick(rng, [15, 30, 45, 60]);
    b = transformBrep(makeBox(14, 14, 12), {
      matrix: rotZMatrix(angle),
      offset: [far + 8, far + 6, -1],
    });
    label = `rot-box(${op},ang=${angle},far=${far})`;
  }

  const res = booleanAnalytic(a, b, op);
  const brep = res && res.faces ? res : res?.brep;
  // Empty intersection of disjoint bodies is valid (0 faces) — skip strict solid check only when empty
  return { caseName: label, brep: brep && brep.faces.length > 0 ? brep : undefined };
}

function fuzzModifiers(rng) {
  const mod = Math.floor(rng() * 5);
  if (mod === 0) {
    // Fillet with valid or adversarial radius
    const r = rng() < 0.5 ? pick(rng, [-2, 0, 1e-9, 50, 1e5, NaN, Infinity]) : randRange(rng, 0.5, 3.5);
    const p = part('fuzz').box({ w: 24, d: 20, h: 16 }).fillet(b => b.edges().vertical(), { radius: r });
    return { caseName: `fillet(r=${r})`, brep: evaluateCadPart(p.doc).outputs[0]?.brep };
  }
  if (mod === 1) {
    // Chamfer with valid or adversarial distance
    const dist = rng() < 0.5 ? pick(rng, [-1, 0, 40, NaN, Infinity]) : randRange(rng, 0.5, 3.0);
    const p = part('fuzz').box({ w: 24, d: 20, h: 16 }).chamfer(b => b.edges().onFace(b.faces().top()), { distance: dist });
    return { caseName: `chamfer(d=${dist})`, brep: evaluateCadPart(p.doc).outputs[0]?.brep };
  }
  if (mod === 2) {
    // Shell with valid or adversarial wall thickness
    const t = rng() < 0.5 ? pick(rng, [-2, 0, 25, NaN, Infinity]) : randRange(rng, 0.8, 3.5);
    const p = part('fuzz').box({ w: 24, d: 20, h: 16 }).shell(b => b.faces().top(), { thickness: t });
    return { caseName: `shell(t=${t})`, brep: evaluateCadPart(p.doc).outputs[0]?.brep };
  }
  if (mod === 3) {
    // Draft with valid or adversarial angle
    const ang = rng() < 0.5 ? pick(rng, [-95, 0, 90, 180, NaN, Infinity]) : randRange(rng, 1, 15);
    const p = part('fuzz').box({ w: 24, d: 20, h: 16 }).draft(b => b.faces().vertical(), { angle: ang });
    return { caseName: `draft(ang=${ang})`, brep: evaluateCadPart(p.doc).outputs[0]?.brep };
  }
  // OffsetFace with valid or adversarial offset
  const off = rng() < 0.5 ? pick(rng, [-50, 0, 1e7, NaN, Infinity]) : randRange(rng, -3, 5);
  const p = part('fuzz').box({ w: 24, d: 20, h: 16 }).offsetFace(b => b.faces().top(), { distance: off });
  return { caseName: `offsetFace(off=${off})`, brep: evaluateCadPart(p.doc).outputs[0]?.brep };
}

function fuzzParsers(rng) {
  const parserIdx = Math.floor(rng() * 5);
  if (parserIdx === 0) {
    const mutated = mutateText(rng, VALID_STEP);
    importStep(mutated);
    return { caseName: 'importStep(mutated)' };
  }
  if (parserIdx === 1) {
    const mutated = mutateText(rng, VALID_STEP_ASM);
    importStepAssembly(mutated);
    return { caseName: 'importStepAssembly(mutated)' };
  }
  if (parserIdx === 2) {
    const mutated = mutateText(rng, VALID_IGES);
    importGeneralIGES(mutated);
    return { caseName: 'importGeneralIGES(mutated)' };
  }
  if (parserIdx === 3) {
    const mutated = mutateText(rng, VALID_DXF);
    parseDxf(mutated);
    return { caseName: 'parseDxf(mutated)' };
  }
  const useAscii = rng() < 0.5;
  const mutated = useAscii ? TEXT_ENC.encode(mutateText(rng, VALID_ASCII_STL)) : mutateBytes(rng, VALID_BIN_STL);
  readStl(mutated);
  return { caseName: useAscii ? 'readStl(ascii-mutated)' : 'readStl(binary-mutated)' };
}

const FAMILIES = [
  { name: 'primitives', fn: fuzzPrimitives },
  { name: 'booleans', fn: fuzzBooleans },
  { name: 'modifiers', fn: fuzzModifiers },
  { name: 'parsers', fn: fuzzParsers },
];

export function runKernelFuzzer({ seeds = 10000, seedOffset = 1, budgetMs = 1500 } = {}) {
  const tStart = performance.now();
  const stats = {
    totalSeeds: seeds,
    seedOffset,
    succeeded: 0,
    structuredRefusals: 0,
    uncaughtCrashes: 0,
    invalidBreps: 0,
    hangs: 0,
    byFamily: Object.fromEntries(FAMILIES.map(f => [f.name, { total: 0, ok: 0, refused: 0, failures: 0 }])),
    failures: [],
  };

  for (let i = 0; i < seeds; i++) {
    const seed = seedOffset + i;
    const rng = mulberry32(seed);
    const family = FAMILIES[i % FAMILIES.length];
    const famStat = stats.byFamily[family.name];
    famStat.total++;
    const t0 = performance.now();
    let caseName = family.name;

    try {
      const res = family.fn(rng);
      if (res?.caseName) caseName = res.caseName;
      if (res?.brep) {
        const chk = checkBrep(res.brep, { strict: true });
        if (!chk.valid) {
          stats.invalidBreps++;
          famStat.failures++;
          if (stats.failures.length < 30) {
            stats.failures.push({
              seed,
              family: family.name,
              caseName,
              kind: 'invalid-brep',
              issues: chk.issues.slice(0, 3),
            });
          }
          continue;
        }
      }
      stats.succeeded++;
      famStat.ok++;
    } catch (err) {
      if (isStructuredKernelError(err)) {
        stats.structuredRefusals++;
        famStat.refused++;
      } else {
        stats.uncaughtCrashes++;
        famStat.failures++;
        if (stats.failures.length < 30) {
          stats.failures.push({
            seed,
            family: family.name,
            caseName,
            kind: 'uncaught-crash',
            errorName: err?.name ?? typeof err,
            message: String(err?.message ?? err).slice(0, 220),
            stack: String(err?.stack ?? '').split('\n').slice(0, 4).join(' | '),
          });
        }
      }
    }

    const dt = performance.now() - t0;
    if (dt > budgetMs) {
      stats.hangs++;
      famStat.failures++;
      if (stats.failures.length < 30) {
        stats.failures.push({ seed, family: family.name, caseName, kind: 'hang', elapsedMs: Number(dt.toFixed(1)) });
      }
    }
  }

  stats.elapsedMs = Number((performance.now() - tStart).toFixed(1));
  stats.passed = stats.uncaughtCrashes === 0 && stats.invalidBreps === 0 && stats.hangs === 0;
  return stats;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const opts = parseArgs(process.argv.slice(2));
  const result = runKernelFuzzer(opts);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `[fuzz-kernel] ${result.passed ? 'PASS' : 'FAIL'} | seeds=${result.totalSeeds} | ok=${result.succeeded} | structuredRefusals=${result.structuredRefusals} | uncaughtCrashes=${result.uncaughtCrashes} | invalidBreps=${result.invalidBreps} | hangs=${result.hangs} | ${result.elapsedMs}ms`,
    );
    for (const [name, s] of Object.entries(result.byFamily)) {
      console.log(`  - ${name.padEnd(11)} total=${s.total} ok=${s.ok} refused=${s.refused} failures=${s.failures}`);
    }
    if (result.failures.length) {
      console.error('\nFirst failures:');
      for (const f of result.failures) {
        console.error(' ', JSON.stringify(f));
      }
    }
  }
  if (!result.passed) process.exit(1);
}

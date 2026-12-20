// #4942 Track 3 & #4919: Universal UTF-8 SHA-256 Digest & Zero-Silent-Drop STEP Part 21 Loss Classifier
import { inspectStepPresentationLosses } from '@barocss/cad';

export type StepLossCategory =
  | 'unit-conversion'
  | 'presentation-layer'
  | 'semantic-pmi-unapplied'
  | 'dropped-solid-entity'
  | 'missing-part-name'
  | 'missing-color';

export interface StepImportLossEntry {
  readonly category: StepLossCategory;
  readonly count: number;
  readonly detail: string;
}

export interface StepImportLossClassificationReport {
  readonly entries: readonly StepImportLossEntry[];
  readonly countsByCategory: Readonly<Record<StepLossCategory, number>>;
  readonly unaccountedLosses: readonly StepImportLossEntry[];
  readonly silentDropFree: boolean;
}

const SHA256_K = /* @__PURE__ */ new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Pure universal UTF-8 SHA-256 hex digest (works identically in browser, WebWorker, and Node). */
export function computeStepSha256Hex(text: string): string {
  const bytes = new TextEncoder().encode(text);
  const bitLen = bytes.length * 8;
  const totalLen = (((bytes.length + 9 + 63) >> 6) << 6);
  const padded = new Uint8Array(totalLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);

  let h0 = 0x6a09e667, h1 = 0xbb67ae85, h2 = 0x3c6ef372, h3 = 0xa54ff53a;
  let h4 = 0x510e527f, h5 = 0x9b05688c, h6 = 0x1f83d9ab, h7 = 0x5be0cd19;
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < totalLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    h0 = (h0 + a) >>> 0; h1 = (h1 + b) >>> 0; h2 = (h2 + c) >>> 0; h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0; h5 = (h5 + f) >>> 0; h6 = (h6 + g) >>> 0; h7 = (h7 + h) >>> 0;
  }
  return [h0, h1, h2, h3, h4, h5, h6, h7].map(v => v.toString(16).padStart(8, '0')).join('');
}

function stripStepCommentsAndStrings(stepText: string): string {
  let out = '';
  let i = 0;
  const n = stepText.length;
  while (i < n) {
    const ch = stepText[i];
    if (ch === '/' && stepText[i + 1] === '*') {
      i += 2;
      while (i < n && !(stepText[i] === '*' && stepText[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
      continue;
    }
    if (ch === "'") {
      out += "''";
      i++;
      while (i < n) {
        if (stepText[i] === "'") {
          if (stepText[i + 1] === "'") { i += 2; continue; }
          i++;
          break;
        }
        i++;
      }
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

export function countRawStepSolidsAndStyles(stepText: string): {
  readonly rawSolidCount: number;
  readonly rawStyledCount: number;
  readonly emptyProductNameCount: number;
} {
  const scrubbed = stripStepCommentsAndStrings(stepText);
  const solidMatches = scrubbed.match(/\b(?:MANIFOLD_SOLID_BREP|BREP_WITH_VOIDS|SHELL_BASED_SURFACE_MODEL)\s*\(/g);
  const styleMatches = scrubbed.match(/\b(?:OVER_RIDING_STYLED_ITEM|STYLED_ITEM)\s*\(/g);

  let emptyProductNameCount = 0;
  const prodRe = /#\d+\s*=\s*PRODUCT\s*\(\s*'((?:''|[^'])*)'\s*,\s*'((?:''|[^'])*)'/g;
  let m: RegExpExecArray | null;
  while ((m = prodRe.exec(stepText)) !== null) {
    if (!m[1].trim() && !m[2].trim()) emptyProductNameCount++;
  }

  return {
    rawSolidCount: solidMatches ? solidMatches.length : 0,
    rawStyledCount: styleMatches ? styleMatches.length : 0,
    emptyProductNameCount,
  };
}

export function classifyStepImportLosses(params: {
  readonly stepText: string;
  readonly unitInfo: { readonly unit: 'mm' | 'cm' | 'm' | 'inch'; readonly scaleToMM: number };
  readonly importedUniqueSolidCount: number;
  readonly missingPartNames: readonly string[];
  readonly missingColors: readonly string[];
  readonly preservedColorsCount: number;
  readonly expectedLosses: readonly { readonly category: StepLossCategory; readonly count: number }[];
  readonly mismatches: string[];
}): StepImportLossClassificationReport {
  const rawScan = countRawStepSolidsAndStyles(params.stepText);
  const presLoss = inspectStepPresentationLosses(params.stepText);
  const lossEntries: StepImportLossEntry[] = [];

  if (params.unitInfo.scaleToMM !== 1) {
    lossEntries.push({
      category: 'unit-conversion',
      count: 1,
      detail: `Normalized STEP length unit '${params.unitInfo.unit}' to 'mm' (×${params.unitInfo.scaleToMM})`,
    });
  }
  if (presLoss.layers > 0) {
    lossEntries.push({
      category: 'presentation-layer',
      count: presLoss.layers,
      detail: `${presLoss.layers} PRESENTATION_LAYER_ASSIGNMENT record(s) classified as unapplied display-layer metadata`,
    });
  }
  if (presLoss.semanticPmi > 0) {
    lossEntries.push({
      category: 'semantic-pmi-unapplied',
      count: presLoss.semanticPmi,
      detail: `${presLoss.semanticPmi} semantic GD&T / dimensional PMI record(s) classified as non-geometric annotation metadata`,
    });
  }
  const droppedSolids = Math.max(0, rawScan.rawSolidCount - params.importedUniqueSolidCount);
  if (droppedSolids > 0) {
    lossEntries.push({
      category: 'dropped-solid-entity',
      count: droppedSolids,
      detail: `${droppedSolids} solid/surface B-Rep entity record(s) in STEP source were not imported`,
    });
  }
  const missingNameCount = rawScan.emptyProductNameCount + params.missingPartNames.length;
  if (missingNameCount > 0) {
    lossEntries.push({
      category: 'missing-part-name',
      count: missingNameCount,
      detail: `${missingNameCount} missing or empty PRODUCT part name(s)`,
    });
  }
  const missingColorCount = params.missingColors.length + (rawScan.rawStyledCount > 0 && params.preservedColorsCount === 0 ? rawScan.rawStyledCount : 0);
  if (missingColorCount > 0) {
    lossEntries.push({
      category: 'missing-color',
      count: missingColorCount,
      detail: `${missingColorCount} STYLED_ITEM color binding(s) not preserved on imported bodies/faces`,
    });
  }

  const countsByCategory: Record<StepLossCategory, number> = {
    'unit-conversion': 0,
    'presentation-layer': 0,
    'semantic-pmi-unapplied': 0,
    'dropped-solid-entity': 0,
    'missing-part-name': 0,
    'missing-color': 0,
  };
  for (const e of lossEntries) countsByCategory[e.category] += e.count;

  const declaredByCategory = new Map<StepLossCategory, number>();
  for (const decl of params.expectedLosses) {
    declaredByCategory.set(decl.category, (declaredByCategory.get(decl.category) ?? 0) + decl.count);
  }

  const unaccountedLosses: StepImportLossEntry[] = [];
  for (const cat of Object.keys(countsByCategory) as StepLossCategory[]) {
    const actual = countsByCategory[cat];
    const declared = declaredByCategory.get(cat) ?? 0;
    if (actual !== declared) {
      unaccountedLosses.push({
        category: cat,
        count: Math.abs(actual - declared),
        detail: `Loss category '${cat}' count ${actual} !== declared ${declared}`,
      });
      params.mismatches.push(`Unaccounted loss classification for '${cat}': observed ${actual}, declared ${declared}`);
    }
  }

  return {
    entries: lossEntries,
    countsByCategory,
    unaccountedLosses,
    silentDropFree: unaccountedLosses.length === 0 && droppedSolids === 0,
  };
}

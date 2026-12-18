// Pure Tier-0 fastener catalogue helpers and structural types extracted from `app/fasteners.ts` (#4852 Phase 0).
import type { FastenerSize, FastenerSizes } from '../doc/rowTypes';

export type { FastenerSize, FastenerSizes };

type FastenerValues = Readonly<Record<string, number | string>>;

export type FastenerKind = 'hex-bolt' | 'socket-screw' | 'csk-screw' | 'hex-nut' | 'washer';

export const FASTENER_KINDS: { value: FastenerKind; label: string; standard: string }[] = [
  { value: 'hex-bolt', label: 'Hex head bolt', standard: 'ISO 4017' },
  { value: 'socket-screw', label: 'Socket head cap screw', standard: 'ISO 4762' },
  { value: 'csk-screw', label: 'Countersunk socket screw', standard: 'ISO 10642' },
  { value: 'hex-nut', label: 'Hex nut', standard: 'ISO 4032' },
  { value: 'washer', label: 'Plain washer', standard: 'ISO 7089' },
];

/** The lengths a kind comes in at a size (ISO 4017 for hex bolts, ISO 4762 for cap screws, ISO 10642 for countersunk screws). */
export const lengthsOf = (kind: string, size: FastenerSize) => kind === 'socket-screw' ? size.capLengths : kind === 'csk-screw' ? size.cskLengths : size.lengths;

/** How a hole of diameter `hd` takes a size: a clearance hole (its ISO 273 series), a tap drill, or neither. */
export type HoleFit = { fit: 'clearance'; series: 'fine' | 'medium' | 'coarse' } | { fit: 'tapped' } | { fit: 'tight' } | { fit: 'loose' };

const CLEARANCE_SERIES = ['fine', 'medium', 'coarse'] as const;
const HOLE_FIT_TAPPED: HoleFit = { fit: 'tapped' };
const HOLE_FIT_TIGHT: HoleFit = { fit: 'tight' };
const HOLE_FIT_LOOSE: HoleFit = { fit: 'loose' };
const HOLE_FIT_CLEARANCE: Readonly<Record<'fine' | 'medium' | 'coarse', HoleFit>> = {
  fine: { fit: 'clearance', series: 'fine' },
  medium: { fit: 'clearance', series: 'medium' },
  coarse: { fit: 'clearance', series: 'coarse' },
};

export function holeFit(size: FastenerSize, hd: number): HoleFit {
  if (hd >= size.tap - 0.15 && hd <= size.tap + 0.2) return HOLE_FIT_TAPPED;
  const [f, m, c] = size.clearance;
  if (hd < f - 0.05) return HOLE_FIT_TIGHT;
  if (hd > c + 0.5) return HOLE_FIT_LOOSE;
  const series = CLEARANCE_SERIES[[f, m, c].reduce((b, x, i, a) => Math.abs(x - hd) < Math.abs(a[b] - hd) ? i : b, 0)];
  return HOLE_FIT_CLEARANCE[series];
}

/** The size a hole is for: the one whose clearance (ISO 273) or tap drill it is nearest (Ø5 is M6's tap drill, not a loose M4). */
export function sizeForHole(hd: number, sizes: FastenerSizes): { size: string; fit: HoleFit } | null {
  let best: { size: string; fit: HoleFit; off: number } | null = null;
  for (const [name, size] of Object.entries(sizes)) {
    const fit = holeFit(size, hd); if (fit.fit !== 'clearance' && fit.fit !== 'tapped') continue;
    const off = fit.fit === 'tapped' ? Math.abs(hd - size.tap) : Math.min(...size.clearance.map(c => Math.abs(hd - c)));
    if (!best || off < best.off - 1e-9) best = { size: name, fit, off };
  }
  return best && { size: best.size, fit: best.fit };
}

/** What a through bolt with a washer and nut needs: the grip, the washer, the nut and two pitches beyond it. */
export const nutJointNeed = (size: FastenerSize, grip: number) => Math.round((grip + size.wh + size.m + 2 * size.pitch) * 1000) / 1000;

/** The length a joint takes (the shortest that does), or null when none in the catalogue does. */
export function jointLength(v: FastenerValues, sizes: FastenerSizes): number | null {
  const size = sizes[String(v.size)]; if (!size) return null;
  const ls = lengthsOf(String(v.kind), size), grip = Number(v.grip), depth = Number(v.holeDepth);
  if (v.joint === 'nut') { if (!(grip > 0)) return null; const need = nutJointNeed(size, grip); return ls.find(l => l >= need) ?? null; }
  if (v.joint === 'tapped' && depth > 0) {
    // Engaging 1.5 d where it can (a through hole no more than its depth is needed; a blind one keeps 2 pitches clear at the bottom).
    const most = String(v.through) === '1' ? Infinity : depth - 2 * size.pitch, want = Math.min(1.5 * size.d, depth, most);
    return ls.find(l => l >= want && l <= most) ?? [...ls].reverse().find(l => l <= most) ?? ls[0] ?? null; // (the shortest, flagged, when none keeps clear)
  }
  return null;
}

export const isThreadedFastener = (kind: string) => kind === 'hex-bolt' || kind === 'socket-screw' || kind === 'csk-screw';

/** What a fastener is, in words: "Hex head bolt ISO 4017 M8×1.25 × 30, cosmetic right-hand thread". */
export function fastenerName(v: FastenerValues, sizes: FastenerSizes): string {
  const kind = FASTENER_KINDS.find(k => k.value === v.kind) ?? FASTENER_KINDS[0], size = sizes[String(v.size)];
  if (!size) return kind.label;
  const thread = `M${size.d}×${size.pitch}`;
  return `${kind.label} ${kind.standard} ${v.kind === 'washer' ? `${size.d}` : thread}${isThreadedFastener(String(v.kind)) ? ` × ${v.length}` : ''}`;
}

/** The cosmetic thread a fastener carries (none for a washer): size, pitch, hand and where along its axis. */
export function fastenerThread(v: FastenerValues, sizes: FastenerSizes): { d: number; pitch: number; hand: 'right'; length: number; internal: boolean } | null {
  const size = sizes[String(v.size)]; if (!size || v.kind === 'washer') return null;
  return { d: size.d, pitch: size.pitch, hand: 'right', length: v.kind === 'hex-nut' ? size.m : Number(v.length), internal: v.kind === 'hex-nut' };
}

/** The fit of a placed fastener, in words, for its steps: the hole, then the joint. */
export function fastenerFit(v: FastenerValues, sizes: FastenerSizes): { label: string; text: string; done: boolean }[] {
  const size = sizes[String(v.size)], kind = String(v.kind); if (!size || !isThreadedFastener(kind)) return [];
  const out: { label: string; text: string; done: boolean }[] = [], hd = Number(v.holeD), M = `M${size.d}`;
  if (hd > 0) {
    const f = holeFit(size, hd), want = v.joint === 'tapped' ? 'tapped' : 'clearance';
    const text = f.fit === 'clearance' ? `Ø${hd}: clearance for ${M}, ISO 273 ${f.series} (Ø${size.clearance.join(' / ')})`
      : f.fit === 'tapped' ? `Ø${hd}: the tap drill of ${M} (Ø${size.tap}) — a tapped hole`
        : f.fit === 'tight' ? `Ø${hd} is too small for ${M}: clearance Ø${size.clearance[0]}+, tap drill Ø${size.tap}` : `Ø${hd} is looser than ISO 273 coarse Ø${size.clearance[2]} for ${M}`;
    out.push({ label: 'Hole', text: f.fit === want || v.joint === 'free' && f.fit === 'clearance' ? text : f.fit === 'clearance' || f.fit === 'tapped' ? `${text} — not what a ${v.joint === 'tapped' ? 'tapped' : 'through'} joint wants` : text, done: f.fit === want || (v.joint === 'free' && f.fit === 'clearance') });
  }
  if (kind === 'csk-screw') out.push({ label: 'Head', text: `sinks into a 90° countersink Ø${size.cdk} (ISO 10642 head, ${size.ck} deep) — make the hole Countersunk, Ø${size.cdk} or a little more`, done: true });
  const len = Number(v.length);
  if (v.joint === 'nut') {
    const need = nutJointNeed(size, Number(v.grip));
    out.push({ label: 'Joint', text: `through ${v.grip} mm, washer + nut: needs ${need} mm (grip + ${size.wh} + ${size.m} + 2 pitches), ${len} mm ${len >= need ? 'reaches' : 'is too short'}`, done: len >= need });
  } else if (v.joint === 'tapped') {
    const depth = Number(v.holeDepth), engaged = depth > 0 ? Math.min(len, depth) : len, blind = depth > 0 && String(v.through) !== '1';
    const bottom = blind ? depth - len : Infinity, ok = engaged >= size.d && bottom >= 2 * size.pitch;
    out.push({ label: 'Joint', text: `tapped: engages ${engaged} mm (${Math.round(engaged / size.d * 10) / 10} d; about 1 d in steel, 1.5 d in aluminium is the usual guide)${blind ? `, ${Math.round(bottom * 100) / 100} mm clear of the bottom` : ''} — sizes only, not a strength check`, done: ok });
  }
  return out;
}

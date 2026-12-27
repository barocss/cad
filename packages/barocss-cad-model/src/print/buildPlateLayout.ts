// Deterministic multi-part 3D print build-plate auto-layout (#4948).
// Uses an inflated-rectangle bottom-left Skyline 2D packer over `[edgeMargin, bedX - edgeMargin + margin] x
// [edgeMargin, bedY - edgeMargin + margin]`, guaranteeing:
//   1. Exact `minZ = 0` grounding and `maxZ <= bedZ` respecting each part's print-face/up direction.
//   2. Zero XY overlap and `>= marginMm` Chebyshev gap between every pair of placed parts on the same plate.
//   3. `>= edgeMarginMm` clearance from all four bed edges.
//   4. Proper SO(3) rotation (`0°` or `90°` about `+Z`, `det(R) = +1`) preserving outward normals and volume.
//   5. Explicit `unplaceable` reporting (never silently dropping oversized or empty parts).
import { normalizePrintVector, rotationToUp, toThreeMfTransform } from '../engine/printBed';
import { refusal } from '../engine/refusal';
import type { Vec3 } from '../engine/vec3';

export type BuildPlateUnplaceableReason =
  | 'EMPTY_GEOMETRY'
  | 'EXCEEDS_BED_HEIGHT'
  | 'EXCEEDS_BED_FOOTPRINT'
  | 'EXCEEDS_BED_WITH_MARGIN';

export interface BuildPlatePartInput {
  /** Stable part identifier used for deterministic tie-breaking and manifest reporting. */
  readonly id: string;
  /** Optional human-readable display name (defaults to `id`). */
  readonly name?: string;
  /** Triangle vertex position buffers (millimetres). */
  readonly positionBuffers: readonly ArrayLike<number>[];
  /** Optional upward build direction (`+Z_bed`). Defaults to `[0, 0, 1]`. */
  readonly printDirection?: readonly [number, number, number];
}

export interface ArrangeBuildPlatesOptions {
  /** Printer build volume `[bedX, bedY, bedZ]` in mm (all finite and `> 0`). */
  readonly bedVolume: readonly [number, number, number];
  /** Minimum spacing between adjacent parts in mm (default `5`, finite and `>= 0`). */
  readonly marginMm?: number;
  /** Minimum clearance from all four bed edges in mm (defaults to `marginMm`, finite and `>= 0`). */
  readonly edgeMarginMm?: number;
}

export interface BuildPlateUnplaceablePart {
  readonly id: string;
  readonly name: string;
  readonly reason: BuildPlateUnplaceableReason;
  readonly message: string;
  readonly sizeMm: readonly [number, number, number];
  readonly bedMm: readonly [number, number, number];
  readonly splitSuggested: boolean;
}

export interface BuildPlatePlacement {
  readonly id: string;
  readonly name: string;
  readonly plateIndex: number;
  readonly rotationZDeg: 0 | 90;
  readonly printDirection: readonly [number, number, number];
  readonly originMm: readonly [number, number, number];
  readonly sizeMm: readonly [number, number, number];
  readonly bounds: {
    readonly min: readonly [number, number, number];
    readonly max: readonly [number, number, number];
  };
  readonly rotation: readonly number[];
  readonly translation: readonly [number, number, number];
  readonly threeMfTransform: readonly number[];
}

export interface BuildPlateSummary {
  readonly plateIndex: number;
  readonly partIds: readonly string[];
  readonly utilizationPct: number;
  readonly placements: readonly BuildPlatePlacement[];
}

export interface BuildPlateLayoutManifest {
  readonly bedVolume: readonly [number, number, number];
  readonly marginMm: number;
  readonly edgeMarginMm: number;
  readonly plateCount: number;
  readonly plates: readonly BuildPlateSummary[];
  readonly unplaceable: readonly BuildPlateUnplaceablePart[];
}

const EPS = 1e-9;
const DEFAULT_MARGIN_MM = 5;

const noNegZero = (v: number): number => (v === 0 ? 0 : v);

const round3 = (v: number): number => noNegZero(Math.round(v * 1000) / 1000);

const round2 = (v: number): number => noNegZero(Math.round(v * 100) / 100);

function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function validateBedAndMargins(options: ArrangeBuildPlatesOptions): {
  readonly bed: readonly [number, number, number];
  readonly marginMm: number;
  readonly edgeMarginMm: number;
} {
  const rawBed = options?.bedVolume;
  if (
    !rawBed
    || rawBed.length !== 3
    || !rawBed.every(v => typeof v === 'number' && Number.isFinite(v) && v > 0)
  ) {
    throw refusal(
      'VALUE',
      `Build-plate bedVolume must be 3 finite numbers > 0 (got ${JSON.stringify(rawBed)}).`,
    );
  }
  const marginMm = options.marginMm ?? DEFAULT_MARGIN_MM;
  if (typeof marginMm !== 'number' || !Number.isFinite(marginMm) || marginMm < 0) {
    throw refusal(
      'VALUE',
      `Build-plate marginMm must be a finite number >= 0 (got ${String(marginMm)}).`,
    );
  }
  const edgeMarginMm = options.edgeMarginMm ?? marginMm;
  if (typeof edgeMarginMm !== 'number' || !Number.isFinite(edgeMarginMm) || edgeMarginMm < 0) {
    throw refusal(
      'VALUE',
      `Build-plate edgeMarginMm must be a finite number >= 0 (got ${String(edgeMarginMm)}).`,
    );
  }
  if (rawBed[0] <= 2 * edgeMarginMm || rawBed[1] <= 2 * edgeMarginMm) {
    throw refusal(
      'VALUE',
      `Build-plate edgeMarginMm (${edgeMarginMm} mm) leaves no usable XY area on bed ${rawBed[0]}x${rawBed[1]} mm.`,
    );
  }
  return {
    bed: [rawBed[0], rawBed[1], rawBed[2]],
    marginMm,
    edgeMarginMm,
  };
}

/** Compose CCW `+90°` Z-rotation (`det = +1`) on the left of row-major 3x3 matrix `R0`. */
function rotateLeftZ90(R0: readonly number[]): number[] {
  return [
    -R0[3], -R0[4], -R0[5],
    R0[0], R0[1], R0[2],
    R0[6], R0[7], R0[8],
  ];
}

interface OrientedPart {
  readonly id: string;
  readonly name: string;
  readonly dir: Vec3;
  readonly R0: readonly number[];
  readonly lo0: Vec3;
  readonly hi0: Vec3;
  readonly sx0: number;
  readonly sy0: number;
  readonly sz0: number;
  readonly area: number;
}

interface SkylineSegment {
  x: number;
  y: number;
  w: number;
}

interface SkylineCandidate {
  readonly x: number;
  readonly y: number;
  readonly rotZ: 0 | 90;
  readonly w: number;
  readonly h: number;
}

interface OpenPlate {
  readonly plateIndex: number;
  readonly segments: SkylineSegment[];
  readonly placements: BuildPlatePlacement[];
  usedArea: number;
}

function findBestCandidateOnPlate(
  plate: OpenPlate,
  sx0: number,
  sy0: number,
  marginMm: number,
  boundRight: number,
  boundTop: number,
): SkylineCandidate | null {
  const orientations: readonly { readonly rotZ: 0 | 90; readonly w: number; readonly h: number }[] = [
    { rotZ: 0, w: sx0, h: sy0 },
    { rotZ: 90, w: sy0, h: sx0 },
  ];
  let best: SkylineCandidate | null = null;
  const segs = plate.segments;

  for (const ori of orientations) {
    const wInf = ori.w + marginMm;
    const hInf = ori.h + marginMm;
    if (wInf > boundRight + EPS) continue;

    for (let i = 0; i < segs.length; i++) {
      const px = segs[i]!.x;
      const rightEdge = px + wInf;
      if (rightEdge > boundRight + EPS) continue;

      let yMax = segs[i]!.y;
      let covered = segs[i]!.x + segs[i]!.w;
      let j = i + 1;
      while (covered < rightEdge - EPS && j < segs.length) {
        if (segs[j]!.y > yMax) yMax = segs[j]!.y;
        covered = segs[j]!.x + segs[j]!.w;
        j += 1;
      }
      if (covered < rightEdge - EPS) continue;
      if (yMax + hInf > boundTop + EPS) continue;

      const better =
        !best
        || yMax < best.y - EPS
        || (Math.abs(yMax - best.y) <= EPS && px < best.x - EPS)
        || (Math.abs(yMax - best.y) <= EPS && Math.abs(px - best.x) <= EPS && ori.rotZ < best.rotZ);
      if (better) {
        best = { x: px, y: yMax, rotZ: ori.rotZ, w: ori.w, h: ori.h };
      }
    }
  }
  return best;
}

function insertSkylineRect(plate: OpenPlate, x: number, y: number, wInf: number, hInf: number): void {
  const newRight = x + wInf;
  const newTop = y + hInf;
  const next: SkylineSegment[] = [];
  let inserted = false;

  for (const seg of plate.segments) {
    const segRight = seg.x + seg.w;
    if (segRight <= x + EPS) {
      next.push(seg);
      continue;
    }
    if (seg.x >= newRight - EPS) {
      if (!inserted) {
        next.push({ x, y: newTop, w: wInf });
        inserted = true;
      }
      next.push(seg);
      continue;
    }
    if (seg.x < x - EPS) {
      next.push({ x: seg.x, y: seg.y, w: x - seg.x });
    }
    if (!inserted) {
      next.push({ x, y: newTop, w: wInf });
      inserted = true;
    }
    if (segRight > newRight + EPS) {
      next.push({ x: newRight, y: seg.y, w: segRight - newRight });
    }
  }
  if (!inserted) {
    next.push({ x, y: newTop, w: wInf });
  }

  // Merge adjacent segments with matching height for compact deterministic skyline state.
  const merged: SkylineSegment[] = [];
  for (const seg of next) {
    if (seg.w <= EPS) continue;
    const prev = merged[merged.length - 1];
    if (prev && Math.abs(prev.y - seg.y) <= EPS && Math.abs((prev.x + prev.w) - seg.x) <= EPS) {
      prev.w += seg.w;
    } else {
      merged.push({ x: seg.x, y: seg.y, w: seg.w });
    }
  }
  plate.segments.length = 0;
  plate.segments.push(...merged);
}

/**
 * Deterministically arranges 3D-printable parts across one or more printer build plates.
 * Respects each part's `printDirection`, tries `0°` and `90°` Z-rotations, grounds every part at
 * `z = 0`, enforces zero XY overlap with `>= marginMm` gap and `>= edgeMarginMm` edge clearance,
 * spills to additional plates when full, and explicitly flags unplaceable/oversized parts.
 */
export function arrangeBuildPlates(
  parts: readonly BuildPlatePartInput[],
  options: ArrangeBuildPlatesOptions,
): BuildPlateLayoutManifest {
  const { bed, marginMm, edgeMarginMm } = validateBedAndMargins(options);
  const usableX = bed[0] - 2 * edgeMarginMm;
  const usableY = bed[1] - 2 * edgeMarginMm;
  const boundRight = edgeMarginMm + usableX + marginMm;
  const boundTop = edgeMarginMm + usableY + marginMm;
  const bedArea = bed[0] * bed[1];

  const placeable: OrientedPart[] = [];
  const unplaceable: BuildPlateUnplaceablePart[] = [];

  for (const part of parts) {
    const name = part.name ?? part.id;
    const dir = part.printDirection
      ? normalizePrintVector(part.printDirection)
      : ([0, 0, 1] as Vec3);
    if (!dir) {
      throw refusal(
        'VALUE',
        `Part "${name}" has an invalid printDirection (${JSON.stringify(part.printDirection)}).`,
      );
    }
    const R0 = rotationToUp(dir);
    const lo0: Vec3 = [Infinity, Infinity, Infinity];
    const hi0: Vec3 = [-Infinity, -Infinity, -Infinity];
    let hasPoint = false;

    for (const buf of part.positionBuffers) {
      if (buf.length % 3 !== 0) {
        throw refusal(
          'VALUE',
          `Part "${name}" position buffer length (${buf.length}) must be a multiple of 3.`,
        );
      }
      for (let i = 0; i < buf.length; i += 3) {
        const px = buf[i]!;
        const py = buf[i + 1]!;
        const pz = buf[i + 2]!;
        if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
          throw refusal(
            'VALUE',
            `Part "${name}" contains non-finite vertex coordinates at offset ${i}.`,
          );
        }
        hasPoint = true;
        for (let a = 0; a < 3; a++) {
          const v = R0[3 * a]! * px + R0[3 * a + 1]! * py + R0[3 * a + 2]! * pz;
          if (v < lo0[a]) lo0[a] = v;
          if (v > hi0[a]) hi0[a] = v;
        }
      }
    }

    if (!hasPoint) {
      unplaceable.push({
        id: part.id,
        name,
        reason: 'EMPTY_GEOMETRY',
        message: `Part "${name}" has no geometry to place on a build plate.`,
        sizeMm: [0, 0, 0],
        bedMm: bed,
        splitSuggested: false,
      });
      continue;
    }

    const sx0 = hi0[0] - lo0[0];
    const sy0 = hi0[1] - lo0[1];
    const sz0 = hi0[2] - lo0[2];
    const sizeMm: readonly [number, number, number] = [round3(sx0), round3(sy0), round3(sz0)];

    if (sz0 > bed[2] + EPS) {
      unplaceable.push({
        id: part.id,
        name,
        reason: 'EXCEEDS_BED_HEIGHT',
        message: `Part "${name}" height (${sizeMm[2]} mm) exceeds printer build height (${bed[2]} mm). Use bed split or re-orient.`,
        sizeMm,
        bedMm: bed,
        splitSuggested: true,
      });
      continue;
    }

    const fitsRawBed =
      (sx0 <= bed[0] + EPS && sy0 <= bed[1] + EPS)
      || (sy0 <= bed[0] + EPS && sx0 <= bed[1] + EPS);
    if (!fitsRawBed) {
      unplaceable.push({
        id: part.id,
        name,
        reason: 'EXCEEDS_BED_FOOTPRINT',
        message: `Part "${name}" footprint (${sizeMm[0]} x ${sizeMm[1]} mm) exceeds bed (${bed[0]} x ${bed[1]} mm) even after 90° rotation. Use bed split.`,
        sizeMm,
        bedMm: bed,
        splitSuggested: true,
      });
      continue;
    }

    const fitsWithMargin =
      (sx0 <= usableX + EPS && sy0 <= usableY + EPS)
      || (sy0 <= usableX + EPS && sx0 <= usableY + EPS);
    if (!fitsWithMargin) {
      unplaceable.push({
        id: part.id,
        name,
        reason: 'EXCEEDS_BED_WITH_MARGIN',
        message: `Part "${name}" footprint (${sizeMm[0]} x ${sizeMm[1]} mm) exceeds usable bed area (${round3(usableX)} x ${round3(usableY)} mm) after ${edgeMarginMm} mm edge margin. Reduce margin or use bed split.`,
        sizeMm,
        bedMm: bed,
        splitSuggested: true,
      });
      continue;
    }

    placeable.push({
      id: part.id,
      name,
      dir,
      R0,
      lo0,
      hi0,
      sx0,
      sy0,
      sz0,
      area: sx0 * sy0,
    });
  }

  // Deterministic ordering: descending footprint area, descending max XY extent, then lexicographical ID.
  placeable.sort((a, b) => {
    if (Math.abs(b.area - a.area) > EPS) return b.area - a.area;
    const maxA = Math.max(a.sx0, a.sy0);
    const maxB = Math.max(b.sx0, b.sy0);
    if (Math.abs(maxB - maxA) > EPS) return maxB - maxA;
    return compareIds(a.id, b.id);
  });
  unplaceable.sort((a, b) => compareIds(a.id, b.id));

  const plates: OpenPlate[] = [];
  const openNewPlate = (): OpenPlate => {
    const p: OpenPlate = {
      plateIndex: plates.length,
      segments: [{ x: edgeMarginMm, y: edgeMarginMm, w: usableX + marginMm }],
      placements: [],
      usedArea: 0,
    };
    plates.push(p);
    return p;
  };

  for (const part of placeable) {
    let targetPlate: OpenPlate | null = null;
    let chosen: SkylineCandidate | null = null;
    for (const plate of plates) {
      const cand = findBestCandidateOnPlate(plate, part.sx0, part.sy0, marginMm, boundRight, boundTop);
      if (cand) {
        targetPlate = plate;
        chosen = cand;
        break;
      }
    }
    if (!targetPlate || !chosen) {
      targetPlate = openNewPlate();
      chosen = findBestCandidateOnPlate(targetPlate, part.sx0, part.sy0, marginMm, boundRight, boundTop)!;
    }

    insertSkylineRect(targetPlate, chosen.x, chosen.y, chosen.w + marginMm, chosen.h + marginMm);
    const R = (chosen.rotZ === 90 ? rotateLeftZ90(part.R0) : [...part.R0]).map(noNegZero);
    const loRot: Vec3 = chosen.rotZ === 90
      ? [-part.hi0[1], part.lo0[0], part.lo0[2]]
      : [part.lo0[0], part.lo0[1], part.lo0[2]];
    const hiRot: Vec3 = chosen.rotZ === 90
      ? [-part.lo0[1], part.hi0[0], part.hi0[2]]
      : [part.hi0[0], part.hi0[1], part.hi0[2]];
    const t: Vec3 = [
      noNegZero(chosen.x - loRot[0]),
      noNegZero(chosen.y - loRot[1]),
      noNegZero(-loRot[2]),
    ];
    const sizeOut: readonly [number, number, number] = [
      round3(hiRot[0] - loRot[0]),
      round3(hiRot[1] - loRot[1]),
      round3(hiRot[2] - loRot[2]),
    ];

    targetPlate.usedArea += chosen.w * chosen.h;
    targetPlate.placements.push({
      id: part.id,
      name: part.name,
      plateIndex: targetPlate.plateIndex,
      rotationZDeg: chosen.rotZ,
      printDirection: part.dir.map(noNegZero) as unknown as readonly [number, number, number],
      originMm: [round3(chosen.x), round3(chosen.y), 0],
      sizeMm: sizeOut,
      bounds: {
        min: [round3(chosen.x), round3(chosen.y), 0],
        max: [round3(chosen.x + (hiRot[0] - loRot[0])), round3(chosen.y + (hiRot[1] - loRot[1])), round3(hiRot[2] - loRot[2])],
      },
      rotation: R,
      translation: t,
      threeMfTransform: toThreeMfTransform(R, t).map(noNegZero),
    });
  }

  return {
    bedVolume: bed,
    marginMm,
    edgeMarginMm,
    plateCount: plates.length,
    plates: plates.map(plate => ({
      plateIndex: plate.plateIndex,
      partIds: plate.placements.map(pl => pl.id),
      utilizationPct: round2((plate.usedArea / bedArea) * 100),
      placements: plate.placements,
    })),
    unplaceable,
  };
}

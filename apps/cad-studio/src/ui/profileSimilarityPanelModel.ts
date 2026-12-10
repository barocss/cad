import {
  buildProfileSimilarityIndex,
  queryProfileSimilarity,
  type ProfileSimilarityCandidate,
  type ProfileSimilarityInput,
  type ProfileSimilarityMode,
  type ProfileSimilarityQueryResult,
  type ProfileSimilaritySegment,
} from '@barocss/cad';

export type ProfileQueryPresetId = 'mounting-plate' | 'l-gusset' | 'flange-disc';

export interface ProfileQueryPreset {
  readonly id: ProfileQueryPresetId;
  readonly label: string;
  readonly summary: string;
}

export interface ProfileSimilarityEvalInput {
  readonly queryPresetId: ProfileQueryPresetId;
  readonly mode: ProfileSimilarityMode;
  readonly scaleFactor: number;
  readonly rotationDeg: number;
  readonly threshold: number;
}

export interface ProfileSimilarityEvalResult {
  readonly queryResult: ProfileSimilarityQueryResult;
  readonly indexedCount: number;
  readonly buildMs: number;
  readonly querySvgOuter: string;
  readonly querySvgHoles: readonly string[];
  readonly topCandidates: readonly ProfileSimilarityCandidate[];
}

export const SIMILARITY_MODE_OPTIONS: readonly {
  readonly value: ProfileSimilarityMode;
  readonly label: string;
}[] = [
  { value: 'shape-only', label: 'Shape-Only (Scale & Rot Invariant)' },
  { value: 'original-size', label: 'Original-Size (1:1 Metric Match)' },
];

export const PROFILE_QUERY_PRESETS: readonly ProfileQueryPreset[] = [
  {
    id: 'mounting-plate',
    label: '2-Hole Mounting Plate (60×36 mm)',
    summary: 'Rectangular bracket plate with twin Ø8 mounting holes',
  },
  {
    id: 'l-gusset',
    label: 'L-Bracket Gusset (50×40 mm)',
    summary: 'Asymmetric L-shaped structural gusset with corner bore',
  },
  {
    id: 'flange-disc',
    label: 'Circular Hub Flange (Ø54 · Bore Ø18)',
    summary: 'Circular bearing flange with concentric shaft bore',
  },
];

function rectSegs(w: number, h: number): ProfileSimilaritySegment[] {
  const hw = w / 2;
  const hh = h / 2;
  return [
    { kind: 'line', start: [-hw, -hh] },
    { kind: 'line', start: [hw, -hh] },
    { kind: 'line', start: [hw, hh] },
    { kind: 'line', start: [-hw, hh] },
  ];
}

function circleSegs(cx: number, cy: number, r: number, ccw = true): ProfileSimilaritySegment[] {
  const dir = ccw ? 'ccw' : 'cw';
  return [
    { kind: 'arc', start: [cx + r, cy], center: [cx, cy], direction: dir },
    { kind: 'arc', start: [cx - r, cy], center: [cx, cy], direction: dir },
  ];
}

function lBracketSegs(w: number, h: number, leg: number): ProfileSimilaritySegment[] {
  const ox = -w / 2;
  const oy = -h / 2;
  return [
    { kind: 'line', start: [ox, oy] },
    { kind: 'line', start: [ox + w, oy] },
    { kind: 'line', start: [ox + w, oy + leg] },
    { kind: 'line', start: [ox + leg, oy + leg] },
    { kind: 'line', start: [ox + leg, oy + h] },
    { kind: 'line', start: [ox, oy + h] },
  ];
}

function hexSegs(r: number): ProfileSimilaritySegment[] {
  return Array.from({ length: 6 }, (_, i) => {
    const a = (i * Math.PI) / 3;
    return { kind: 'line', start: [+(r * Math.cos(a)).toFixed(4), +(r * Math.sin(a)).toFixed(4)] as const };
  });
}

function transformSegs(
  segs: readonly ProfileSimilaritySegment[],
  scale: number,
  rotDeg: number,
): ProfileSimilaritySegment[] {
  const rad = (rotDeg * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const xf = (p: readonly [number, number]): readonly [number, number] => [
    +(scale * (p[0] * c - p[1] * s)).toFixed(4),
    +(scale * (p[0] * s + p[1] * c)).toFixed(4),
  ];
  return segs.map((seg) => {
    if (seg.kind === 'arc' && 'center' in seg && seg.start) {
      return {
        kind: 'arc',
        start: xf(seg.start),
        center: xf(seg.center as readonly [number, number]),
        direction: seg.direction as 'ccw' | 'cw',
      };
    }
    return {
      kind: 'line',
      start: xf(seg.start as readonly [number, number]),
    };
  });
}

const CORPUS_PROFILES: readonly ProfileSimilarityInput[] = [
  {
    docId: 'lib-plate-60x36',
    profileId: 'p1',
    name: 'Plate 60×36 (2×Ø8)',
    sourceRevision: 'r1',
    units: 'mm',
    outer: rectSegs(60, 36),
    holes: [circleSegs(-18, 0, 4, false), circleSegs(18, 0, 4, false)],
  },
  {
    docId: 'lib-plate-90x54',
    profileId: 'p2',
    name: 'Plate 90×54 (1.5× Scaled)',
    sourceRevision: 'r1',
    units: 'mm',
    outer: transformSegs(rectSegs(60, 36), 1.5, 25),
    holes: [
      transformSegs(circleSegs(-18, 0, 4, false), 1.5, 25),
      transformSegs(circleSegs(18, 0, 4, false), 1.5, 25),
    ],
  },
  {
    docId: 'lib-lgusset-50x40',
    profileId: 'p3',
    name: 'L-Gusset 50×40 (1×Ø6)',
    sourceRevision: 'r1',
    units: 'mm',
    outer: lBracketSegs(50, 40, 14),
    holes: [circleSegs(-18, -13, 3, false)],
  },
  {
    docId: 'lib-flange-54',
    profileId: 'p4',
    name: 'Hub Flange Ø54 (Ø18 Bore)',
    sourceRevision: 'r1',
    units: 'mm',
    outer: circleSegs(0, 0, 27, true),
    holes: [circleSegs(0, 0, 9, false)],
  },
  {
    docId: 'lib-hex-washer-36',
    profileId: 'p5',
    name: 'Hex Washer Ø36 (Ø12 Bore)',
    sourceRevision: 'r1',
    units: 'mm',
    outer: hexSegs(18),
    holes: [circleSegs(0, 0, 6, false)],
  },
  {
    docId: 'lib-plate-solid-60x36',
    profileId: 'p6',
    name: 'Blank Plate 60×36 (0 Holes)',
    sourceRevision: 'r1',
    units: 'mm',
    outer: rectSegs(60, 36),
  },
];

let cachedIndex: ReturnType<typeof buildProfileSimilarityIndex> | null = null;
function getCorpusIndex() {
  if (!cachedIndex) {
    cachedIndex = buildProfileSimilarityIndex(CORPUS_PROFILES);
  }
  return cachedIndex;
}

function buildQueryProfile(
  presetId: ProfileQueryPresetId,
  scale: number,
  rotDeg: number,
): ProfileSimilarityInput {
  if (presetId === 'l-gusset') {
    return {
      docId: 'query-active',
      profileId: 'q-lgusset',
      name: 'Query L-Gusset',
      sourceRevision: 'q1',
      units: 'mm',
      outer: transformSegs(lBracketSegs(50, 40, 14), scale, rotDeg),
      holes: [transformSegs(circleSegs(-18, -13, 3, false), scale, rotDeg)],
    };
  }
  if (presetId === 'flange-disc') {
    return {
      docId: 'query-active',
      profileId: 'q-flange',
      name: 'Query Hub Flange',
      sourceRevision: 'q1',
      units: 'mm',
      outer: transformSegs(circleSegs(0, 0, 27, true), scale, rotDeg),
      holes: [transformSegs(circleSegs(0, 0, 9, false), scale, rotDeg)],
    };
  }
  return {
    docId: 'query-active',
    profileId: 'q-plate',
    name: 'Query Mounting Plate',
    sourceRevision: 'q1',
    units: 'mm',
    outer: transformSegs(rectSegs(60, 36), scale, rotDeg),
    holes: [
      transformSegs(circleSegs(-18, 0, 4, false), scale, rotDeg),
      transformSegs(circleSegs(18, 0, 4, false), scale, rotDeg),
    ],
  };
}

function segsToSvgPath(
  segs: readonly ProfileSimilaritySegment[],
  mapX: (x: number) => number,
  mapY: (y: number) => number,
  scale: number,
): string {
  const parts: string[] = [];
  for (let i = 0; i < segs.length; i++) {
    const cur = segs[i];
    const next = segs[(i + 1) % segs.length];
    const [sx, sy] = cur.start as readonly [number, number];
    const [ex, ey] = next.start as readonly [number, number];
    if (i === 0) parts.push(`M ${mapX(sx).toFixed(2)} ${mapY(sy).toFixed(2)}`);
    if (cur.kind === 'arc' && 'center' in cur) {
      const [cx, cy] = cur.center as readonly [number, number];
      const r = Math.hypot(sx - cx, sy - cy);
      const rPx = Math.max(0.5, r * scale);
      const sweep = cur.direction === 'ccw' ? 0 : 1;
      parts.push(`A ${rPx.toFixed(2)} ${rPx.toFixed(2)} 0 0 ${sweep} ${mapX(ex).toFixed(2)} ${mapY(ey).toFixed(2)}`);
    } else {
      parts.push(`L ${mapX(ex).toFixed(2)} ${mapY(ey).toFixed(2)}`);
    }
  }
  parts.push('Z');
  return parts.join(' ');
}

function computeQuerySvg(query: ProfileSimilarityInput): {
  readonly outer: string;
  readonly holes: readonly string[];
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  const expand = (segs: readonly ProfileSimilaritySegment[]) => {
    for (const seg of segs) {
      const [sx, sy] = seg.start as readonly [number, number];
      if (seg.kind === 'arc' && 'center' in seg) {
        const [cx, cy] = seg.center as readonly [number, number];
        const r = Math.hypot(sx - cx, sy - cy);
        minX = Math.min(minX, cx - r);
        maxX = Math.max(maxX, cx + r);
        minY = Math.min(minY, cy - r);
        maxY = Math.max(maxY, cy + r);
      } else {
        minX = Math.min(minX, sx);
        maxX = Math.max(maxX, sx);
        minY = Math.min(minY, sy);
        maxY = Math.max(maxY, sy);
      }
    }
  };
  expand(query.outer);
  const svgW = 220;
  const svgH = 96;
  const pad = 12;
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const scale = Math.min((svgW - pad * 2) / spanX, (svgH - pad * 2) / spanY);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const mapX = (x: number) => svgW / 2 + (x - cx) * scale;
  const mapY = (y: number) => svgH / 2 - (y - cy) * scale;

  return {
    outer: segsToSvgPath(query.outer, mapX, mapY, scale),
    holes: (query.holes ?? []).map((h) => segsToSvgPath(h, mapX, mapY, scale)),
  };
}

export function evaluateProfileSimilarityPanel(
  input: ProfileSimilarityEvalInput,
): ProfileSimilarityEvalResult {
  const index = getCorpusIndex();
  const query = buildQueryProfile(
    input.queryPresetId,
    Math.max(0.4, Math.min(2.5, input.scaleFactor)),
    input.rotationDeg,
  );
  const queryResult = queryProfileSimilarity(index, query, {
    mode: input.mode,
    threshold: Math.max(0.5, Math.min(0.99, input.threshold)),
    maxResults: 6,
  });
  const svg = computeQuerySvg(query);
  const topCandidates = [...queryResult.matches, ...queryResult.rejectedCandidates]
    .sort((a, b) => b.score - a.score)
    .slice(0, 4);

  return {
    queryResult,
    indexedCount: index.metrics.indexedCount,
    buildMs: index.metrics.buildMs,
    querySvgOuter: svg.outer,
    querySvgHoles: svg.holes,
    topCandidates,
  };
}

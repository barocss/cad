/**
 * Shared semantic face and edge resolution helpers for BaroCAD direct shaping,
 * surfacing, joinery, construction planes, and frame attachments (#5947, #5951, #5952, #5957).
 */
import { bodyKey, type Side } from '@barocss/cad-model/doc';
import { partBreps, type Brep } from '@barocss/cad-model/engine';
import { filterTargetEdges } from './edgeFilterClassification.js';
import { evaluateEdgeSelectorDsl, isEdgeWhereSelector } from './selectorDsl.js';
import { formatRefCandidatesSuffix, resolvePersistentEdgeToken, type PersistentRefMatchResult } from './edgeKeyMatching.js';
import { dot3, parseQuotedString } from './parseHelpers.js';
import {
  SHELL_OPEN_DIRS,
  type BarocadEdgeFilter,
  type BodyRecord,
  type SliceBody,
  type SliceEvaluatorContext,
} from './types.js';

const unquoteToken = (raw: string): string => (parseQuotedString(raw) ?? raw).trim();

const SEMANTIC_EDGE_FILTERS: ReadonlySet<string> = new Set([
  'all',
  'top',
  'bottom',
  'vertical',
  'outer',
  'junction',
  'concave',
  'convex',
]);

const DIRECTIONAL_EDGE_SIDES: ReadonlySet<string> = new Set([
  'front',
  'back',
  'left',
  'right',
]);

const FRAME_DIR_TOKENS: ReadonlySet<string> = new Set([
  'top',
  'bottom',
  'front',
  'back',
  'left',
  'right',
]);

const lexCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Resolves semantic curved/fillet face tokens (`curved`, `cylinder`, `cyl`, `hole`, `inner`,
 * `bore`, `outer`, `side`, `fillet`) on an evaluated slice body.
 * Returns `{ matched: false }` when `rawToken` is not one of these semantic keywords.
 */
export function resolveSemanticCurvedOrFilletFaces(
  body: SliceBody,
  rawToken: string,
  targetId: string,
  construct: string,
  opts?: { readonly preferInner?: boolean; readonly allowMultiple?: boolean },
): { readonly matched: true; readonly names: string[] } | { readonly matched: false } {
  const cleaned = unquoteToken(rawToken);
  const lower = cleaned.toLowerCase();

  const isFilletFace = (f: (typeof body.mesh.faces)[number]): boolean =>
    f.semanticRole === 'fillet-blend'
    || Boolean(
      f.name
      && (/(?:^|\.)(?:fillet|blend|round)\b/i.test(f.name)
        || (f.kind === 'curved' && /\.face(?:#\d+)?$/i.test(f.name))),
    );

  if (lower === 'fillet') {
    const filletNames: string[] = [];
    const pushFilletName = (nm: string | undefined): void => {
      if (nm && !nm.includes('+') && !filletNames.includes(nm)) filletNames.push(nm);
    };
    for (const f of body.mesh.faces) {
      if (!isFilletFace(f)) continue;
      if (f.nativeFaces?.length) {
        for (const nf of f.nativeFaces) pushFilletName(nf.name);
      } else if (f.brepFaceNames?.length && opts?.allowMultiple) {
        for (const bn of f.brepFaceNames) pushFilletName(bn);
      } else {
        pushFilletName(f.name);
      }
    }
    if (filletNames.length === 0) {
      throw new Error(`${construct} could not find a fillet face on "${targetId}"`);
    }
    return { matched: true, names: opts?.allowMultiple ? filletNames : [filletNames[0]] };
  }

  if (
    lower !== 'curved' &&
    lower !== 'cylinder' &&
    lower !== 'cyl' &&
    lower !== 'hole' &&
    lower !== 'inner' &&
    lower !== 'bore' &&
    lower !== 'outer' &&
    lower !== 'side'
  ) {
    return { matched: false };
  }

  const allCurved = body.mesh.faces.filter((f) => f.kind === 'curved' && Boolean(f.name));
  if (allCurved.length === 0) {
    if (lower === 'side') return { matched: false };
    throw new Error(`${construct} could not find a curved face on "${targetId}"`);
  }
  const nonBevel = allCurved.filter((f) => !isFilletFace(f) && !/(?:^|\.)(?:chamfer|bevel|fillet)\b/i.test(f.name!));
  const pool = nonBevel.length > 0 ? nonBevel : allCurved;

  if (lower === 'hole' || lower === 'inner' || lower === 'bore' || (opts?.preferInner && lower !== 'outer' && lower !== 'side')) {
    const innerNamed = pool.filter((f) => /(?:^|\.)(?:hole|inner|bore)/i.test(f.name!));
    const sorted = [...(innerNamed.length > 0 ? innerNamed : pool)].sort(
      (a, b) => ((a.area ?? Infinity) - (b.area ?? Infinity)) || lexCmp(a.name!, b.name!),
    );
    return { matched: true, names: [sorted[0].name!] };
  }

  if (lower === 'outer' || lower === 'side') {
    const outerNamed = pool.filter((f) => !/(?:^|\.)(?:hole|inner|bore)/i.test(f.name!));
    const sorted = [...(outerNamed.length > 0 ? outerNamed : pool)].sort(
      (a, b) => ((b.area ?? -Infinity) - (a.area ?? -Infinity)) || lexCmp(a.name!, b.name!),
    );
    return { matched: true, names: [sorted[0].name!] };
  }

  // `curved` / `cylinder` / `cyl`: pick unique non-bevel curved face, or largest-area curved face.
  const sorted = [...pool].sort(
    (a, b) => ((b.area ?? -Infinity) - (a.area ?? -Infinity)) || lexCmp(a.name!, b.name!),
  );
  return { matched: true, names: [sorted[0].name!] };
}

/**
 * Formats semantic face hint suffixes when a face lookup fails on a body,
 * prioritizing semantic curved selectors (`outer`, `cyl`, `side`, `curved`) on
 * curved-dominant solids (cylinder/revolve/sphere) while preserving planar
 * directional candidates on planar/filleted/hybrid solids (#6071).
 */
export function formatFaceNotFoundHint(
  body: SliceBody,
  faceRes?: PersistentRefMatchResult,
  requestedToken?: string,
): string {
  const nonBevelCurved = body.mesh.faces.filter(
    (f) => f.kind === 'curved' && Boolean(f.name) && f.semanticRole !== 'fillet-blend'
      && !/\.face(?:#\d+)?$/i.test(f.name!) && !/(?:^|\.)(?:chamfer|bevel|fillet)\b/i.test(f.name!),
  );
  const planarDirs: string[] = [];
  for (const [dirName, dirVec] of Object.entries(SHELL_OPEN_DIRS)) {
    if (body.mesh.faces.some((f) => f.kind === 'plane' && Boolean(f.name) && f.normal && dot3(f.normal, dirVec) > 0.85)) {
      planarDirs.push(dirName);
    }
  }
  const hasSidePlanar = planarDirs.some((d) => d === 'front' || d === 'back' || d === 'left' || d === 'right');
  if (nonBevelCurved.length > 0 && !hasSidePlanar) {
    const semantic: string[] = ['outer', 'cyl', 'side', 'curved'];
    if (nonBevelCurved.some((f) => /(?:^|\.)(?:hole|inner|bore)/i.test(f.name!))) {
      semantic.push('inner');
    }
    for (const d of planarDirs) {
      if (!semantic.includes(d)) semantic.push(d);
    }
    return ` (did you mean "outer"?; candidates: ${semantic.join(', ')})`;
  }
  if (planarDirs.length > 0) {
    const combined: string[] = [...planarDirs];
    if (nonBevelCurved.length > 0) {
      combined.push('outer', 'cyl', 'curved');
      if (nonBevelCurved.some((f) => /(?:^|\.)(?:hole|inner|bore)/i.test(f.name!))) combined.push('inner');
    }
    if (faceRes?.candidates) {
      for (const c of faceRes.candidates) {
        if (!combined.includes(c)) combined.push(c);
      }
    }
    const req = requestedToken?.trim().toLowerCase();
    const closestDir = req
      ? planarDirs.find((d) => {
          if (d === req) return true;
          if (Math.abs(d.length - req.length) > 2) return false;
          let i = 0, j = 0, diffs = 0;
          while (i < d.length && j < req.length) {
            if (d[i] === req[j]) { i++; j++; continue; }
            diffs++;
            if (diffs > 2) return false;
            if (d.length > req.length) i++;
            else if (req.length > d.length) j++;
            else { i++; j++; }
          }
          return diffs + (d.length - i) + (req.length - j) <= 2;
        })
      : undefined;
    const suggested = closestDir ?? faceRes?.suggested;
    const parts: string[] = [];
    if (suggested) parts.push(`did you mean "${suggested}"?`);
    parts.push(`candidates: ${combined.slice(0, 8).join(', ')}`);
    return ` (${parts.join('; ')})`;
  }
  return faceRes ? formatRefCandidatesSuffix(faceRes) : '';
}

/**
 * Resolves `face=curved` / `face=all` / `faces=all` for `surface_emboss` on multi-curved bodies
 * such as 20-face NURBS spheres and multi-patch lofts (#6023).
 */
export function resolveSurfaceEmbossCurvedFaces(
  body: SliceBody,
  targetId: string,
  projection: string | undefined,
  sketchOrigin?: readonly [number, number, number],
): string[] {
  const curved = body.mesh.faces.filter((f) => f.kind === 'curved' && Boolean(f.name));
  if (curved.length === 0) {
    throw new Error(`surface_emboss could not find a curved face on "${targetId}"`);
  }
  const nonBevel = curved.filter(
    (f) => f.semanticRole !== 'fillet-blend' && !/\.face(?:#\d+)?$/i.test(f.name!) && !/(?:^|\.)(?:chamfer|bevel|fillet)\b/i.test(f.name!),
  );
  const pool = nonBevel.length > 0 ? nonBevel : curved;
  const expandNames = (list: typeof pool): string[] => {
    const out: string[] = [];
    for (const f of list) {
      for (const piece of f.name!.split('+')) {
        if (piece && !out.includes(piece)) out.push(piece);
      }
    }
    return out;
  };
  if (pool.length === 1) return expandNames(pool);

  const distToSketch = (f: (typeof pool)[number]): number => {
    if (!sketchOrigin || !f.centroid) return Infinity;
    const dx = f.centroid[0] - sketchOrigin[0];
    const dy = f.centroid[1] - sketchOrigin[1];
    const dz = f.centroid[2] - sketchOrigin[2];
    const d = Math.hypot(dx, dy, dz);
    // Prefer faces whose outward normal faces toward sketchOrigin.
    const facingPenalty = f.normal && d > 1e-6 && dot3(f.normal, [-dx / d, -dy / d, -dz / d]) < -0.15 ? 1e3 : 0;
    return d + facingPenalty;
  };
  const ordered = [...pool].sort((a, b) => {
    const da = distToSketch(a);
    const db = distToSketch(b);
    if (Math.abs(da - db) > 1e-4) return da - db;
    return ((b.area ?? -Infinity) - (a.area ?? -Infinity)) || lexCmp(a.name!, b.name!);
  });
  if (projection === 'wrap') {
    return expandNames([ordered[0]]);
  }
  // For closest-point / along-direction on multi-patch curved solids (e.g. 20-face sphere), pass all
  // non-bevel curved faces ordered nearest-first so profiles spanning patch seams project cleanly.
  return expandNames(ordered);
}

function collectAllEdgeNames(body: SliceBody): string[] {
  const out: string[] = [];
  for (const e of body.mesh.edges) {
    for (const nm of e.names) {
      if (nm && !out.includes(nm)) out.push(nm);
    }
  }
  return out;
}

/**
 * Resolves `dogbone edges=...` supporting semantic concave edge selectors
 * (`vertical`, `concave`, `inner`, `all`) alongside explicit persistent edge names (#5951).
 */
export function resolveDogboneEdges(
  body: SliceBody,
  rawTokens: readonly string[],
  targetId: string,
): string[] {
  const allEdgeNames = collectAllEdgeNames(body);
  const rankContext = rawTokens.map(unquoteToken);
  const out: string[] = [];
  const pushUnique = (name: string): void => {
    if (name && !out.includes(name)) out.push(name);
  };

  for (const raw of rawTokens) {
    const tok = unquoteToken(raw);
    if (!tok) throw new Error('dogbone edges must not be empty');
    if (isEdgeWhereSelector(tok)) {
      const hits = evaluateEdgeSelectorDsl(body.mesh, tok, targetId, 'dogbone');
      for (const h of hits) pushUnique(h);
      continue;
    }
    const lower = tok.toLowerCase();
    if (lower === 'vertical') {
      const vert = new Set(filterTargetEdges(body.mesh, 'vertical'));
      const conc = filterTargetEdges(body.mesh, 'concave');
      const hits = conc.filter((e) => vert.has(e));
      if (hits.length === 0) {
        throw new Error(`dogbone edges="vertical" matched no concave vertical edges on "${targetId}"`);
      }
      for (const h of hits) pushUnique(h);
      continue;
    }
    if (lower === 'concave' || lower === 'all') {
      const hits = filterTargetEdges(body.mesh, 'concave');
      if (hits.length === 0) {
        throw new Error(`dogbone edges="${lower}" matched no concave edges on "${targetId}"`);
      }
      for (const h of hits) pushUnique(h);
      continue;
    }
    if (lower === 'inner') {
      const conc = filterTargetEdges(body.mesh, 'concave');
      const outer = new Set(filterTargetEdges(body.mesh, 'outer'));
      const holeNamed = conc.filter((e) => /(?:hole|inner|pocket)/i.test(e));
      const nonOuter = conc.filter((e) => !outer.has(e));
      const hits = holeNamed.length > 0 ? holeNamed : nonOuter.length > 0 ? nonOuter : conc;
      if (hits.length === 0) {
        throw new Error(`dogbone edges="inner" matched no concave inner edges on "${targetId}"`);
      }
      for (const h of hits) pushUnique(h);
      continue;
    }
    const edgeRes = resolvePersistentEdgeToken(tok, allEdgeNames, rankContext);
    if (edgeRes.match) {
      pushUnique(edgeRes.match);
      continue;
    }
    throw new Error(`dogbone could not find edge "${tok}" on "${targetId}"${formatRefCandidatesSuffix(edgeRes)}`);
  }
  return out;
}

/**
 * Resolves a single edge on a body for construction planes (`plane_at_angle`) and similar single-edge
 * references: accepts exact/persistent edge keys AND semantic edge filters (`top`, `bottom`, `front`,
 * `back`, `left`, `right`, `vertical`, `outer`, `concave`, `convex`, `junction`, `all`), preferring the
 * longest straight edge when multiple edges match, and populating surviving edge candidates on failure (#5957).
 */
export function resolveSingleSemanticEdgeOnBody(
  body: SliceBody,
  rawToken: string,
  targetId: string,
  construct: string,
): string {
  const cleaned = unquoteToken(rawToken);
  if (!cleaned) throw new Error(`${construct} requires a non-empty edge name`);

  const allEdgeNames = collectAllEdgeNames(body);
  const edgeRes = resolvePersistentEdgeToken(cleaned, allEdgeNames);
  if (edgeRes.match) return edgeRes.match;

  const pickBestEdge = (candidates: readonly (typeof body.mesh.edges)[number][]): string | null => {
    let best: { name: string; straight: boolean; length: number } | null = null;
    for (const e of candidates) {
      const name = e.names?.[0];
      if (!name) continue;
      const length = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1], e.b[2] - e.a[2]);
      const straight = Boolean(e.straight);
      if (
        !best ||
        (straight !== best.straight ? straight : Math.abs(length - best.length) > 1e-6 ? length > best.length : lexCmp(name, best.name) < 0)
      ) {
        best = { name, straight, length };
      }
    }
    return best?.name ?? null;
  };

  const lower = cleaned.toLowerCase();
  if (SEMANTIC_EDGE_FILTERS.has(lower)) {
    const matchedSet = new Set(filterTargetEdges(body.mesh, lower as BarocadEdgeFilter));
    const matchedEdges = body.mesh.edges.filter((e) => e.names.some((nm) => matchedSet.has(nm)));
    const picked = pickBestEdge(matchedEdges);
    if (picked) return picked;
  } else if (DIRECTIONAL_EDGE_SIDES.has(lower)) {
    const dirVec = SHELL_OPEN_DIRS[lower];
    if (dirVec && body.mesh.edges.length > 0) {
      let maxProj = -Infinity;
      for (const e of body.mesh.edges) {
        maxProj = Math.max(maxProj, dot3(e.a, dirVec), dot3(e.b, dirVec));
      }
      const sideEdges = body.mesh.edges.filter(
        (e) => dot3(e.a, dirVec) >= maxProj - 1e-3 && dot3(e.b, dirVec) >= maxProj - 1e-3,
      );
      const picked = pickBestEdge(sideEdges);
      if (picked) return picked;
    }
  }

  throw new Error(`${construct} could not find edge "${cleaned}" on "${targetId}"${formatRefCandidatesSuffix(edgeRes)}`);
}

const CYL_SEMANTIC_TOKENS: ReadonlySet<string> = new Set([
  'auto',
  'curved',
  'cylinder',
  'cyl',
  'hole',
  'inner',
  'bore',
  'outer',
]);

/**
 * Resolves a cylindrical face name directly from live B-Rep analytic face descriptors
 * (`face.analytic?.kind === 'cylinder'`), strictly ignoring toroidal fillets and conical chamfers
 * and returning exact native B-Rep face names (e.g. `n1.side0#1`) even when split by holes/fillets
 * (#5947, #5951).
 *
 * Returns `null` only when `rawToken` is neither a semantic cylinder keyword nor matches any
 * live B-Rep face name.
 */
export function resolveBrepCylinderFaceName(
  brep: Brep,
  rawToken: string,
  targetId: string,
  construct: string,
  opts?: { readonly preferInner?: boolean },
): string | null {
  const cleaned = unquoteToken(rawToken);
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();

  const cylFaces = brep.faces.filter((f) => f.analytic?.kind === 'cylinder' && Boolean(f.name));
  if (CYL_SEMANTIC_TOKENS.has(lower)) {
    if (cylFaces.length === 0) {
      throw new Error(`${construct} found no cylindrical face on "${targetId}"`);
    }
    const wantInner =
      lower === 'hole' ||
      lower === 'inner' ||
      lower === 'bore' ||
      (Boolean(opts?.preferInner) && lower !== 'outer');
    if (wantInner) {
      const inward = cylFaces.filter((f) => f.analytic?.kind === 'cylinder' && f.analytic.outward === -1);
      const pool = inward.length > 0 ? inward : cylFaces;
      const sorted = [...pool].sort((a, b) => {
        const aHole = /(?:^|\.)(?:hole|inner|bore)/i.test(a.name!) ? 0 : 1;
        const bHole = /(?:^|\.)(?:hole|inner|bore)/i.test(b.name!) ? 0 : 1;
        if (aHole !== bHole) return aHole - bHole;
        const ra = a.analytic?.kind === 'cylinder' ? a.analytic.radius : Infinity;
        const rb = b.analytic?.kind === 'cylinder' ? b.analytic.radius : Infinity;
        if (Math.abs(ra - rb) > 1e-4) return ra - rb;
        return lexCmp(a.name!, b.name!);
      });
      return sorted[0].name!;
    }
    const outward = cylFaces.filter((f) => f.analytic?.kind === 'cylinder' && f.analytic.outward === 1);
    const pool = outward.length > 0 ? outward : cylFaces;
    const sorted = [...pool].sort((a, b) => {
      const ra = a.analytic?.kind === 'cylinder' ? a.analytic.radius : -Infinity;
      const rb = b.analytic?.kind === 'cylinder' ? b.analytic.radius : -Infinity;
      if (Math.abs(ra - rb) > 1e-4) return rb - ra;
      const aHole = /(?:^|\.)(?:hole|inner|bore)/i.test(a.name!) ? 1 : 0;
      const bHole = /(?:^|\.)(?:hole|inner|bore)/i.test(b.name!) ? 1 : 0;
      if (aHole !== bHole) return aHole - bHole;
      return lexCmp(a.name!, b.name!);
    });
    return sorted[0].name!;
  }

  const exact = brep.faces.find((f) => f.name === cleaned);
  if (exact?.name) return exact.name;

  const reqNorm = cleaned.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
  const reqBase = reqNorm.replace(/#\d+$/, '');
  const cylMatches = cylFaces
    .filter((f) => {
      const nrm = f.name!.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
      return nrm === reqNorm || nrm.replace(/#\d+$/, '') === reqBase;
    })
    .sort((a, b) => lexCmp(a.name!, b.name!));
  if (cylMatches.length > 0) {
    const uniqueBases = new Set(cylMatches.map((f) => f.name!.replace(/#\d+$/, '')));
    if (uniqueBases.size === 1) return cylMatches[0].name!;
  }
  return null;
}

/**
 * Extracts the live B-Rep for `target` and resolves a cylindrical face name (semantic or explicit),
 * throwing a clear domain error when no cylindrical face matches.
 */
export function resolveCylinderFaceOnTarget(
  ctx: SliceEvaluatorContext,
  target: BodyRecord,
  rawToken: string,
  targetId: string,
  construct: string,
  opts?: { readonly preferInner?: boolean },
): string {
  let brep = ctx.getTargetBrep?.(target.nodeIdx, (target.side ?? 'solid') as Side);
  if (!brep) {
    const { subDoc, targetIdx } = ctx.buildNodeSliceDoc([target.nodeIdx]);
    const key = bodyKey({ node: targetIdx, side: (target.side ?? 'solid') as Side }, subDoc.nodes);
    const entries = partBreps(subDoc);
    const entry = entries.find((e) => e.key === key) ?? (entries.length === 1 ? entries[0] : undefined);
    brep = entry?.brep;
  }
  if (!brep) throw new Error(`${construct} could not inspect B-Rep topology for "${targetId}"`);
  const resolved = resolveBrepCylinderFaceName(brep, rawToken, targetId, construct, opts);
  if (resolved) return resolved;
  throw new Error(`${construct} could not find cylindrical face "${unquoteToken(rawToken)}" on "${targetId}"`);
}

/**
 * Resolves the mounting face for `frame_clamp` and `frame_lug`, supporting both planar rectangular
 * frame members and cylindrical round-tube frame members (`frame profile=round`, #5952), including
 * lossless round-trip of explicit `<cylFaceName>` and `<cylFaceName>@<dir>` tokens.
 */
export function resolveFrameAttachmentFaceName(
  body: SliceBody,
  rawFace: string | undefined,
  targetId: string,
  construct: string,
  resolvePlanar: (body: SliceBody, raw: string, targetId: string, construct: string) => { name: string },
): string {
  const cleaned = rawFace !== undefined ? unquoteToken(rawFace) : 'top';
  const lower = cleaned.toLowerCase();

  const atIdx = cleaned.lastIndexOf('@');
  const dirSuffix = atIdx > 0 ? cleaned.slice(atIdx + 1).trim().toLowerCase() : '';
  const hasDirSuffix = atIdx > 0 && FRAME_DIR_TOKENS.has(dirSuffix);
  const baseFace = hasDirSuffix ? cleaned.slice(0, atIdx).trim() : cleaned;

  const findOuterCylinder = (): string | null => {
    const curved = body.mesh.faces.filter((f) => f.kind === 'curved' && Boolean(f.name));
    if (curved.length === 0) return null;
    const outer = curved.filter((f) => !/(?:^|\.)(?:bore|inner|hole)\b/i.test(f.name!));
    const pool = outer.length > 0 ? outer : curved;
    const sorted = [...pool].sort(
      (a, b) => ((b.area ?? -Infinity) - (a.area ?? -Infinity)) || lexCmp(a.name!, b.name!),
    );
    return sorted[0]?.name ?? null;
  };

  const matchExplicitCurvedFace = (token: string): string | null => {
    if (!token) return null;
    const curved = body.mesh.faces.filter((f) => f.kind === 'curved' && Boolean(f.name));
    if (curved.length === 0) return null;
    const exact = curved.find((f) => f.name === token);
    if (exact?.name) return exact.name;
    const reqNorm = token.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
    const reqBase = reqNorm.replace(/#\d+$/, '');
    const matches = curved
      .filter((f) => {
        const nrm = f.name!.replace(/\bn\d+(?=(?:_p\d+)?\.)/g, 'n*');
        return nrm === reqNorm || nrm.replace(/#\d+$/, '') === reqBase;
      })
      .sort((a, b) => lexCmp(a.name!, b.name!));
    if (matches.length > 0) {
      const uniqueBases = new Set(matches.map((f) => f.name!.replace(/#\d+$/, '')));
      if (uniqueBases.size === 1) return matches[0].name!;
    }
    return null;
  };

  if (lower === 'curved' || lower === 'outer' || lower === 'cylinder' || lower === 'cyl') {
    const cyl = findOuterCylinder();
    if (cyl) return cyl;
    throw new Error(`${construct} could not find a cylindrical face on "${targetId}"`);
  }

  if (hasDirSuffix) {
    const matchedCyl = matchExplicitCurvedFace(baseFace);
    if (matchedCyl) {
      return dirSuffix === 'top' ? matchedCyl : `${matchedCyl}@${dirSuffix}`;
    }
    return resolvePlanar(body, baseFace, targetId, construct).name;
  }

  try {
    const planarName = resolvePlanar(body, cleaned, targetId, construct).name;
    // On round-tube frame members (`profile=round`), directional queries like `face=front`/`back`
    // can match the hollow tube's planar `.start`/`.end` end-cap instead of the cylindrical wall;
    // route directional attachments onto the outer cylindrical tube wall (#5952).
    if (FRAME_DIR_TOKENS.has(lower) && /(?:^|\.)(?:start|end)(?:#\d+)?$/i.test(planarName)) {
      const cyl = findOuterCylinder();
      if (cyl) {
        return lower === 'top' ? cyl : `${cyl}@${lower}`;
      }
    }
    return planarName;
  } catch (err) {
    if (FRAME_DIR_TOKENS.has(lower)) {
      const cyl = findOuterCylinder();
      if (cyl) {
        return lower === 'top' ? cyl : `${cyl}@${lower}`;
      }
    }
    const matchedCyl = matchExplicitCurvedFace(cleaned);
    if (matchedCyl) return matchedCyl;
    throw err;
  }
}

export interface BrepCylinderGroup {
  readonly name: string;
  readonly base: string;
  readonly outward: 1 | -1;
  readonly radius: number;
  readonly area: number;
}

/**
 * Groups live B-Rep analytic cylindrical faces (`analytic.kind === 'cylinder'`) by logical base
 * name, distinguishing convex outer surfaces (`outward === 1`) from concave inner bores
 * (`outward === -1`) and excluding chamfer cones / toroidal fillets (#5997).
 */
export function collectBrepCylinderGroups(brep: Brep, body: SliceBody): BrepCylinderGroup[] {
  const meshFaces = body.mesh.faces;
  const byBase = new Map<string, { outward: 1 | -1; radius: number }>();
  for (const f of brep.faces) {
    if (f.analytic?.kind !== 'cylinder' || !f.name) continue;
    const base = f.name.replace(/#\d+$/, '');
    if (!byBase.has(base)) {
      byBase.set(base, { outward: f.analytic.outward, radius: f.analytic.radius });
    }
  }
  const out: BrepCylinderGroup[] = [];
  for (const [base, info] of byBase) {
    let meshName = base;
    let area = 0;
    let matchCount = 0;
    for (const mf of meshFaces) {
      if (!mf.name) continue;
      const mfBase = mf.name.replace(/#\d+$/, '');
      const parts = mf.name.split('+').map((p) => p.replace(/#\d+$/, ''));
      const nativeHit = mf.nativeFaces?.some((nf) => nf.name?.replace(/#\d+$/, '') === base) ?? false;
      if (mfBase === base || parts.includes(base) || nativeHit) {
        if (matchCount === 0) meshName = mf.name;
        matchCount++;
        area += mf.area ?? 0;
      }
    }
    if (matchCount > 1 && meshName.includes('#')) {
      meshName = base;
    }
    out.push({ name: meshName, base, outward: info.outward, radius: info.radius, area });
  }
  return out;
}

/** Selects the unique largest-radius convex outer cylinder (tie-broken by area > 5%), or returns null if ambiguous. */
export function pickUnambiguousOuterCylinder(
  outerCyls: readonly BrepCylinderGroup[],
): { readonly winner: BrepCylinderGroup; readonly tiedCount: 1 } | { readonly winner: null; readonly tiedCount: number } {
  if (outerCyls.length === 0) return { winner: null, tiedCount: 0 };
  if (outerCyls.length === 1) return { winner: outerCyls[0], tiedCount: 1 };
  const sorted = [...outerCyls].sort((a, b) => (b.radius - a.radius) || (b.area - a.area) || lexCmp(a.name, b.name));
  const rTol = 1e-4 * Math.max(1, sorted[0].radius);
  const topR = sorted.filter((c) => sorted[0].radius - c.radius <= rTol);
  if (topR.length === 1) return { winner: topR[0], tiedCount: 1 };
  if (topR[0].area > 0 && topR[0].area > topR[1].area * 1.05) return { winner: topR[0], tiedCount: 1 };
  return { winner: null, tiedCount: topR.length };
}

/** Selects the unique dominant concave inner cylinder (area > 5% above runner-up), or returns null if ambiguous. */
export function pickUnambiguousInnerCylinder(
  innerCyls: readonly BrepCylinderGroup[],
): { readonly winner: BrepCylinderGroup; readonly tiedCount: 1 } | { readonly winner: null; readonly tiedCount: number } {
  if (innerCyls.length === 0) return { winner: null, tiedCount: 0 };
  if (innerCyls.length === 1) return { winner: innerCyls[0], tiedCount: 1 };
  const sorted = [...innerCyls].sort((a, b) => (b.area - a.area) || (a.radius - b.radius) || lexCmp(a.name, b.name));
  if (sorted[0].area > 0 && sorted[0].area > sorted[1].area * 1.05) return { winner: sorted[0], tiedCount: 1 };
  return { winner: null, tiedCount: innerCyls.length };
}

function getSliceTargetBrep(ctx?: SliceEvaluatorContext, target?: BodyRecord): Brep | null {
  if (!ctx || !target) return null;
  try {
    const cached = ctx.getTargetBrep?.(target.nodeIdx, (target.side ?? 'solid') as Side);
    if (cached) return cached;
    const { subDoc, targetIdx } = ctx.buildNodeSliceDoc([target.nodeIdx]);
    const key = bodyKey({ node: targetIdx, side: (target.side ?? 'solid') as Side }, subDoc.nodes);
    const entries = partBreps(subDoc);
    const entry = entries.find((e) => e.key === key) ?? (entries.length === 1 ? entries[0] : undefined);
    return entry?.brep ?? null;
  } catch {
    // Intentional fallback: return null when sub-doc B-Rep evaluation fails so resolveCurvedFaceOnBody falls back cleanly.
    return null;
  }
}

/**
 * Resolves `face=<name|curved|outer|inner>` on a target body using live B-Rep analytic face
 * classification (convex outer cylinder vs concave inner bore vs chamfer cones, #5997).
 */
export function resolveCurvedFaceOnBody(
  body: SliceBody,
  rawToken: string,
  targetId: string,
  construct: string,
  requireCurved: boolean,
  resolveFallbackFace: (body: SliceBody, raw: string, targetId: string, construct: string) => string,
  ctx?: SliceEvaluatorContext,
  target?: BodyRecord,
): string {
  const cleaned = unquoteToken(rawToken);
  const lower = cleaned.toLowerCase();

  if (lower === 'outer' || lower === 'inner') {
    const brep = getSliceTargetBrep(ctx, target);
    const groups = brep ? collectBrepCylinderGroups(brep, body) : [];
    if (lower === 'outer') {
      const outerCyls = groups.filter((g) => g.outward === 1);
      if (outerCyls.length === 0) {
        throw new Error(`${construct} could not find an outer cylindrical face on "${targetId}"`);
      }
      const pick = pickUnambiguousOuterCylinder(outerCyls);
      if (pick.winner) return pick.winner.name;
      throw new Error(`${construct} found ${pick.tiedCount} equal outer cylindrical faces on "${targetId}"; specify an explicit face name`);
    }
    const innerCyls = groups.filter((g) => g.outward === -1);
    if (innerCyls.length === 0) {
      throw new Error(`${construct} could not find an inner cylindrical face on "${targetId}"`);
    }
    const pick = pickUnambiguousInnerCylinder(innerCyls);
    if (pick.winner) return pick.winner.name;
    throw new Error(`${construct} found ${pick.tiedCount} ambiguous inner cylindrical faces on "${targetId}"; specify an explicit face name`);
  }

  if (lower === 'curved') {
    const curved = body.mesh.faces.filter((f) => f.kind === 'curved' && Boolean(f.name));
    if (curved.length === 1) return curved[0].name!;
    if (curved.length === 0) throw new Error(`${construct} could not find a curved face on "${targetId}"`);
    const brep = getSliceTargetBrep(ctx, target);
    if (brep) {
      const groups = collectBrepCylinderGroups(brep, body);
      if (groups.length > 0) {
        const outerCyls = groups.filter((g) => g.outward === 1);
        const innerCyls = groups.filter((g) => g.outward === -1);
        if (outerCyls.length === 1) return outerCyls[0].name;
        if (outerCyls.length > 1) {
          throw new Error(
            `${construct} found ${outerCyls.length} outer cylindrical faces on "${targetId}"; use face=outer for the largest outer cylinder or specify an explicit face name`,
          );
        }
        if (innerCyls.length === 1) return innerCyls[0].name;
        throw new Error(
          `${construct} found ${innerCyls.length} inner cylindrical faces on "${targetId}"; use face=inner or specify an explicit face name`,
        );
      }
    }
    const byArea = curved.map((f) => ({ name: f.name!, area: f.area ?? 0 })).sort((a, b) => b.area - a.area);
    const nonBevel = byArea.filter((f) => !/(?:^|\.)(?:chamfer|bevel|fillet)\b/i.test(f.name));
    if (nonBevel.length === 1) return nonBevel[0].name;
    if (byArea[0].area > 0 && byArea[0].area > (byArea[1]?.area ?? 0) * 1.5) return byArea[0].name;
    throw new Error(`${construct} found ${curved.length} curved faces on "${targetId}"; specify an explicit face name`);
  }

  if (!requireCurved) return resolveFallbackFace(body, rawToken, targetId, construct);
  const curvedFaces = body.mesh.faces.filter((f) => f.kind === 'curved' && Boolean(f.name));
  const exact = curvedFaces.find((f) => f.name === cleaned);
  if (exact?.name) return exact.name;
  const baseMatches = curvedFaces.filter((f) => f.name?.replace(/#\d+$/, '') === cleaned);
  if (baseMatches.length === 1) return baseMatches[0].name!;
  if (baseMatches.length > 1) return cleaned;
  const reqSuffix = cleaned.replace(/\bn\d+\./g, '');
  const reqBase = reqSuffix.replace(/#\d+$/, '');
  const matches = curvedFaces.filter((f) => {
    const s = f.name!.replace(/\bn\d+\./g, '');
    return s === reqSuffix || s.replace(/#\d+$/, '') === reqBase;
  });
  const uniqueBases = new Set(matches.map((f) => f.name!.replace(/#\d+$/, '')));
  if (uniqueBases.size === 1) return matches.length > 1 ? [...uniqueBases][0] : matches[0].name!;
  throw new Error(`${construct} could not find curved face "${cleaned}" on "${targetId}"`);
}

import { withNode } from '../doc/graph';
import type { BodyRef } from '../doc/types';
import type { DisplayFace, DisplayMesh, Vec3 } from '../engine/mesh';
import type { Sig } from '../engine/references';
import { refusal } from '../engine/refusal';
import { perFaceWallKey, perFaceWallLabel } from '../engine/shellWalls';
import type { Ctx, Values } from './commands';

export interface PerFaceWallField {
  readonly name: string;
  readonly key: string;
  readonly label: string;
}

export interface PerFaceShellSelection {
  readonly parent: BodyRef;
  readonly open: string[];
  readonly walls: PerFaceWallField[];
  readonly sigs: Record<string, Sig>;
  readonly hasConcaveCorner: boolean;
}

const stripSeam = (name: string): string => name.replace(/#\d+$/, '');

function meshHasConcavePlanarCorner(mesh: DisplayMesh): boolean {
  for (const edge of mesh.edges) {
    const f0 = mesh.faces[edge.faces[0]];
    const f1 = mesh.faces[edge.faces[1]];
    if (!f0 || !f1 || f0.kind !== 'plane' || f1.kind !== 'plane') continue;
    const dx = edge.b[0] - edge.a[0], dy = edge.b[1] - edge.a[1], dz = edge.b[2] - edge.a[2];
    const elen = Math.hypot(dx, dy, dz);
    if (elen <= 1e-9) continue;
    // Approximate face0->face1 chord vector from centroid0 to edge midpoint and centroid1:
    const mid: Vec3 = [0.5 * (edge.a[0] + edge.b[0]), 0.5 * (edge.a[1] + edge.b[1]), 0.5 * (edge.a[2] + edge.b[2])];
    const fromEdgeToF1: Vec3 = [f1.centroid[0] - mid[0], f1.centroid[1] - mid[1], f1.centroid[2] - mid[2]];
    const dotIn = f0.normal[0] * fromEdgeToF1[0] + f0.normal[1] * fromEdgeToF1[1] + f0.normal[2] * fromEdgeToF1[2];
    if (dotIn > 1e-4 * Math.hypot(fromEdgeToF1[0], fromEdgeToF1[1], fromEdgeToF1[2])) return true;
  }
  return false;
}

function logicalSignaturesFromDisplayFaces(faces: readonly DisplayFace[]): {
  names: string[];
  sigs: Record<string, Sig>;
  indicesByName: Map<string, Set<number>>;
  namesByIndex: Map<number, string[]>;
} | null {
  const sigs: Record<string, Sig> = {};
  const indicesByName = new Map<string, Set<number>>();
  const namesByIndex = new Map<number, string[]>();
  const names: string[] = [];

  const register = (name: string, idx: number, sig: Sig): boolean => {
    if (!name || name.includes('+') || /#\d+$/.test(name)) return false;
    if (!(sig.s > 0) || !Number.isFinite(sig.s)) return false;
    let set = indicesByName.get(name);
    if (!set) {
      set = new Set<number>();
      indicesByName.set(name, set);
      names.push(name);
      sigs[name] = sig;
    } else {
      // Preserve the centroid of the whole logical face when its members span display faces.
      const prev = sigs[name]!;
      const area = prev.s + sig.s;
      const centroid = (axis: number) => prev.p[axis]! + (sig.p[axis]! - prev.p[axis]!) * (sig.s / area);
      sigs[name] = {
        ...prev,
        p: [centroid(0), centroid(1), centroid(2)],
        s: area,
        n: (prev.n ?? 1) + (sig.n ?? 1),
      };
    }
    set.add(idx);
    const arr = namesByIndex.get(idx) ?? [];
    if (!arr.includes(name)) arr.push(name);
    namesByIndex.set(idx, arr);
    return true;
  };

  for (let idx = 0; idx < faces.length; idx++) {
    const face = faces[idx]!;
    const rawMembers = face.name.split('+').filter(Boolean);
    if (!rawMembers.length) return null;
    const uniqueLogical = [...new Set(rawMembers.map(stripSeam))];

    if (face.nativeFaces?.length && uniqueLogical.length > 1) {
      // Aggregate coplanar members sharing the same logical name on this DisplayFace if any.
      const byLogical = new Map<string, typeof face.nativeFaces[number][]>();
      for (const m of face.nativeFaces) {
        const key = stripSeam(m.name);
        const list = byLogical.get(key) ?? [];
        list.push(m);
        byLogical.set(key, list);
      }
      for (const [key, list] of byLogical) {
        const first = list[0]!;
        const area = list.reduce((acc, m) => acc + m.area, 0);
        const cx = list.reduce((acc, m) => acc + m.centroid[0] * m.area, 0) / (area || 1);
        const cy = list.reduce((acc, m) => acc + m.centroid[1] * m.area, 0) / (area || 1);
        const cz = list.reduce((acc, m) => acc + m.centroid[2] * m.area, 0) / (area || 1);
        const sig: Sig = {
          k: first.kind,
          p: area > 0 ? [cx, cy, cz] : [...first.centroid],
          ...(first.kind === 'plane' ? { d: [...first.normal] as Vec3 } : {}),
          s: area,
          ...(first.radius !== undefined ? { r: first.radius } : {}),
          ...(list.length > 1 ? { n: list.length } : {}),
        };
        if (!register(key, idx, sig)) return null;
      }
      continue;
    }

    if (uniqueLogical.length !== 1) return null;
    const name = uniqueLogical[0]!;
    const sig: Sig = {
      k: face.kind,
      p: [...face.centroid],
      ...(face.kind === 'plane' ? { d: [...face.normal] as Vec3 } : {}),
      s: face.area,
      ...(face.radius !== undefined ? { r: face.radius } : {}),
      ...(rawMembers.length > 1 ? { n: rawMembers.length } : {}),
    };
    if (!register(name, idx, sig)) return null;
  }

  return names.length >= 2 ? { names, sigs, indicesByName, namesByIndex } : null;
}

function analyzePerFaceShellSelection(ctx: Ctx): { selection?: PerFaceShellSelection; refusal?: string } {
  const { faces, edges, bodies } = ctx.selection;
  const closed = faces.length === 0 && bodies.length === 1 &&
    !ctx.selection.sketches?.length && !ctx.selection.vertices?.length && !ctx.direct?.length;
  if (edges.length || (!closed && (faces.length === 0 || bodies.length))) return {};
  if (!closed && (ctx.selection.sketches?.length || ctx.selection.vertices?.length || ctx.direct?.length)) return {};
  if (new Set(faces.map(f => f.face)).size !== faces.length) {
    return { refusal: 'Select distinct faces on one manifold solid.' };
  }

  const bodyIndex = closed ? bodies[0]! : faces[0]!.body;
  const body = ctx.bodies[bodyIndex], parent = body?.ref;
  if (!parent || parent.side !== 'solid' || body.topology?.kind !== 'solid' ||
    body.topology.bodyCount !== 1 || faces.some(f => f.body !== bodyIndex)) {
    return {};
  }

  // Keep unplaced cardinal rectangular boxes exclusively under `boxShellSelection` so legacy 0..4 opening contracts stay exact.
  const source = ctx.doc.nodes[parent.node];
  const sketch = source?.kind === 'extrude' ? ctx.doc.nodes[source.sketch] : undefined;
  const isUnplacedCardinalBox = source?.kind === 'extrude' && !source.draft
    && sketch?.kind === 'sketch' && sketch.profile === 'rectangle'
    && !sketch.holes?.length && !sketch.regions?.length
    && body.mesh.faces.length === 6
    && body.mesh.faces.every(f => !!f.nativePlaneName && !!f.nativeAlignFace);
  if (isUnplacedCardinalBox) return {};

  const extracted = logicalSignaturesFromDisplayFaces(body.mesh.faces);
  if (!extracted) return {};

  const pickedIndices = new Set(faces.map(f => f.face));
  const open: string[] = [];
  const openSet = new Set<string>();
  for (const pick of faces) {
    const logicalNames = extracted.namesByIndex.get(pick.face) ?? [];
    for (const lname of logicalNames) {
      const required = extracted.indicesByName.get(lname);
      if (required && [...required].some(idx => !pickedIndices.has(idx))) {
        return { refusal: `Select the whole logical face "${lname}" rather than one seam half.` };
      }
      if (!openSet.has(lname)) {
        openSet.add(lname);
        open.push(lname);
      }
    }
  }

  const keptNames = extracted.names.filter(name => !openSet.has(name));
  if (!keptNames.length) {
    return { refusal: 'Per-face Shell needs at least one kept wall.' };
  }

  const walls: PerFaceWallField[] = keptNames.map(name => ({
    name,
    key: perFaceWallKey(name),
    label: perFaceWallLabel(name, keptNames),
  }));

  return {
    selection: {
      parent,
      open,
      walls,
      sigs: extracted.sigs,
      hasConcaveCorner: meshHasConcavePlanarCorner(body.mesh),
    },
  };
}

/** Per-face Shell target discovery for any valid named manifold solid beyond original unplaced cardinal boxes. */
export function perFaceShellSelection(ctx: Ctx): PerFaceShellSelection | undefined {
  return analyzePerFaceShellSelection(ctx).selection;
}

export function buildPerFaceWallShell(ctx: Ctx, values: Values, join?: 'sharp' | 'arc') {
  const analyzed = analyzePerFaceShellSelection(ctx);
  if (!analyzed.selection) {
    throw refusal('BAD_REFERENCE', analyzed.refusal ?? 'Select one valid manifold solid or distinct logical faces on it.');
  }
  const { parent, open, walls, sigs } = analyzed.selection;
  const wallRecord: Record<string, number> = {};
  for (const side of walls) {
    const raw = values[side.key];
    const thickness = typeof raw === 'number' ? raw : Number(raw);
    if (!Number.isFinite(thickness) || !(thickness > 0)) {
      throw refusal('VALUE', `Give a positive finite thickness in mm for "${side.label}".`);
    }
    wallRecord[side.name] = thickness;
  }
  return withNode(ctx.doc, {
    kind: 'shell-walls',
    version: 2,
    parent,
    open,
    walls: wallRecord,
    ...(join !== undefined ? { join } : {}),
    sigs,
  });
}

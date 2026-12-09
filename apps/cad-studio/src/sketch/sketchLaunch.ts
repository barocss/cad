import { refOf, type Ctx } from '@barocss/cad-model/app/commands';
import { faceProfile } from '@barocss/cad-model/app/faceProfile';
import { constructionPlaneIndices, evaluateConstructionPlaneNode, evaluateDoc, partBreps, type BodyResult } from '@barocss/cad-model/engine';
import { prefixDoc, type BodyRef, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { bodyNodeOf, featureId } from '@barocss/cad-model/engine/ids';
import { toPartDocument } from '@barocss/cad-model/engine/part';
import { bindPocketFloor, canBindPocketFloor, type PocketFloorBinding } from '@barocss/cad-model/engine/pocketFloor';
import { orderedVertexPlane, planeOfDisplayFace, xyPlane, type SketchPlane } from '@barocss/cad-model/sketch/plane';
import { sketchShapes } from '@barocss/cad-model/sketch/reopen';
import type { Make, SketchAnchor, SketchState } from '@barocss/cad-model/sketch/types';
import { currentNativePlanePick } from '../app/midpointSketch';
import { sketchRegion } from '../app/sketchControls';
import { currentNativeVertexPoints } from '../viewport/vertexPick';

function refuse(title: string, hint: string) {
  return { ok: false as const, notice: { title, hint, detail: '' } };
}

/** Check explicit vertex picks before the command closes other tools. */
export function resolveSketchLaunchVertices(doc: StudioDoc, { selection, bodies }: Ctx, nativeVertexReady: boolean) {
  const picks = selection.vertices;
  if (!picks?.length) return { ok: true as const, plane: null };
  const mixedBodies = picks.length === 3 && picks.some(pick => pick.body !== picks[0].body);
  const points = nativeVertexReady && !selection.faces.length && !selection.edges.length && !selection.bodies.length
    && !selection.sketches?.length ? currentNativeVertexPoints(doc, bodies, picks) : null;
  const plane = points ? orderedVertexPlane(points) : null;
  if (plane) return { ok: true as const, plane };
  const hint = mixedBodies ? 'Selected vertices belong to different bodies. Select three vertices on one body.'
    : points ? 'Selected vertices are collinear or too close to define a plane. Select a vertex away from the line.'
    : 'Select three distinct, non-collinear native vertices on the same current body.';
  return refuse('Sketch plane not set', hint);
}

interface SketchLaunch {
  command: string;
  doc: StudioDoc;
  ctx: Ctx;
  hasPlacedSelection: boolean;
  vertexPlane?: SketchPlane | null;
  constructionPlaneRef?: number | null;
}

function resolveLaunchConstructionPlane(doc: StudioDoc, planeRef: number | null | undefined): { planeRef: number; plane: SketchPlane } | null {
  if (planeRef === null || planeRef === undefined) return null;
  const node = doc.nodes[planeRef];
  if (!node || !constructionPlaneIndices(doc.nodes).includes(planeRef) || node.suppressed) return null;
  try {
    let brepMap: Map<string, ReturnType<typeof partBreps>[number]['brep']> | undefined;
    try {
      const items = partBreps(prefixDoc(doc, planeRef));
      if (items.length) {
        brepMap = new Map();
        for (const item of items) {
          const ref = bodyNodeOf(doc.nodes, item.key);
          const feature = ref ? featureId(doc.nodes, ref.node) : item.key;
          const outId = ref?.side === 'negative' ? `${feature}/0`
            : ref?.side === 'positive' ? `${feature}/1`
              : ref?.side.startsWith('part') ? `${feature}/${ref.side.slice(4)}`
                : feature;
          brepMap.set(outId, item.brep);
          brepMap.set(feature, item.brep);
        }
      }
    } catch {
      // Datum-based construction planes do not need upstream B-reps.
    }
    const evaluated = evaluateConstructionPlaneNode(doc, planeRef, undefined, brepMap).plane;
    return {
      planeRef,
      plane: {
        origin: [...evaluated.origin],
        normal: [...evaluated.normal],
        xAxis: [...evaluated.xAxis],
      },
    };
  } catch {
    return null;
  }
}

/** Prepare the starting sketch and the bounds used to frame its plane. */
export function prepareSketchLaunch({ command, doc, ctx, hasPlacedSelection, vertexPlane, constructionPlaneRef }: SketchLaunch) {
  const { bodies, selection } = ctx;
  if (hasPlacedSelection && !selection.faces.length) {
    return refuse('Placed face sketch unavailable', 'Use Edit part to sketch on a placed face, or clear the selection to start on XY.');
  }
  const pick = selection.faces[0], face = pick && bodies[pick.body]?.mesh.faces[pick.face];
  const cp = !vertexPlane && !face ? resolveLaunchConstructionPlane(doc, constructionPlaneRef) : null;
  const plane = vertexPlane ?? (face ? planeOfDisplayFace(face) : cp ? cp.plane : xyPlane());
  if (!plane) return refuse('Can’t sketch on this face', 'Pick a flat face, or clear the selection to sketch on XY.');
  const base = face ? refOf(bodies[pick.body]) : null;
  const make: Make | undefined = command === 'revolve' ? 'revolve-y' : command === 'pipe' ? 'pipe' : command === 'loft' ? 'loft' : undefined;
  const profile = face ? faceProfile(bodies[pick.body].mesh, pick.face) : null;
  const outline = profile ? (({ shape, done }) => [...(shape ? [shape] : []), ...done])(sketchShapes(profile)) : undefined;
  const canLinkFace = face && base?.side === 'solid' && !doc.instances?.length;
  const straightOutline = face?.nativeInsetOutline && profile?.profile === 'loop' && !profile.holes?.length
    && profile.segments.length >= 3 && profile.segments.every(segment => segment.kind === 'line');
  const linkSource = canLinkFace && base && straightOutline && face.nativePlaneName
    ? { kind: 'planar-face-outline-inset' as const, version: 1 as const, source: base, sourceFeature: featureId(doc.nodes, base.node), face: face.nativePlaneName } : undefined;
  const linkSourceHint = canLinkFace && !linkSource && outline?.length
    ? profile?.profile === 'loop' && profile.holes?.length ? 'Linked inset needs a face without holes.'
      : face.curvedBoundary ? 'Linked inset needs a straight outer boundary.'
      : 'Linked inset needs one native straight outline without holes.'
    : undefined;
  const nativeFloor = command === 'sketch' && pick && base && !doc.instances?.length && currentNativePlanePick(ctx, pick, doc);
  let pocketFloor: PocketFloorBinding | undefined;
  if (nativeFloor && base && canBindPocketFloor(doc, base, plane, nativeFloor.face.name)) {
    try {
      pocketFloor = bindPocketFloor(doc, base, plane, nativeFloor.face.name, toPartDocument(prefixDoc(doc, base.node + 1)).features);
    } catch {
      // An unsupported native floor remains an ordinary fixed face sketch.
    }
  }
  const anchor: SketchAnchor = vertexPlane ? { kind: 'vertices', offset: 0, vertexPlane }
    : face ? { kind: 'face', offset: 0, face: { plane, base, ...(outline?.length ? { outline } : {}),
      ...(linkSource ? { linkSource } : {}), ...(linkSourceHint ? { linkSourceHint } : {}), ...(pocketFloor ? { pocketFloor } : {}) } }
    : cp ? { kind: 'construction', offset: 0, planeRef: cp.planeRef, constructionPlane: cp.plane }
    : { kind: 'xy', offset: 0 };
  const sketch: SketchState = { plane, anchor, tool: make && make !== 'loft' ? 'circle' : 'rectangle', shape: null, base, ...(make ? { make } : {}) };
  const bounds = sketchRegion(base && pick ? [bodies[pick.body]] : bodies, plane);
  return { ok: true as const, sketch, bounds };
}

function sameVec3(a: readonly [number, number, number], b: readonly [number, number, number], tol: number): boolean {
  return Math.abs(a[0] - b[0]) <= tol && Math.abs(a[1] - b[1]) <= tol && Math.abs(a[2] - b[2]) <= tol;
}

/** Recover a face-hosted sketch's host face outline when reopening via Edit sketch so FACE projection stays available. */
export function resolveReopenedFaceOutline(
  sourceDoc: StudioDoc,
  sketchIndex: number,
  hostRef: BodyRef,
  plane: SketchPlane,
  currentBodies: readonly BodyResult[],
) {
  const matchesHost = (body: BodyResult) => body.ref?.node === hostRef.node && body.ref?.side === hostRef.side;
  let hostBody = currentBodies.find(matchesHost);
  if (!hostBody && sketchIndex > 0) {
    try {
      const prior = evaluateDoc(prefixDoc(sourceDoc, sketchIndex), 0);
      if (prior.ok) hostBody = prior.bodies.find(matchesHost);
    } catch {
      return undefined;
    }
  }
  if (!hostBody) return undefined;
  let bestFace = -1;
  let bestArea = -1;
  for (let i = 0; i < hostBody.mesh.faces.length; i++) {
    const face = hostBody.mesh.faces[i];
    if (face.kind !== 'plane' && face.exact?.kind !== 'plane') continue;
    const facePlane = planeOfDisplayFace(face);
    if (!facePlane) continue;
    if (!sameVec3(facePlane.normal, plane.normal, 1e-4)) continue;
    if (!sameVec3(facePlane.xAxis, plane.xAxis, 1e-4)) continue;
    if (!sameVec3(facePlane.origin, plane.origin, 1e-2)) continue;
    if (face.area > bestArea) {
      bestArea = face.area;
      bestFace = i;
    }
  }
  if (bestFace < 0) return undefined;
  const profile = faceProfile(hostBody.mesh, bestFace);
  if (!profile) return undefined;
  const outline = (({ shape, done }) => [...(shape ? [shape] : []), ...done])(sketchShapes(profile));
  return outline.length ? outline : undefined;
}

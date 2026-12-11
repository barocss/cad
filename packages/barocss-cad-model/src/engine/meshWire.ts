// Evaluation replies without the meshes the client already holds (PERF3 B12). Each kind of request is a slot; the
// worker remembers the meshes of its slot's last reply, and a body whose mesh was among them goes back as that mesh's
// token alone: no copy made, nothing sent. The client keeps the same last reply's meshes by token and puts them back.
// Both sides keep exactly the last reply of each slot, in the order the worker posts them.
import type { BodyResult, EvalResult } from './evaluate';
import type { CylinderDisplayTier, DisplayMesh } from './mesh';
import type { PointCloudBodyData } from './pointCloud';

/** A body as posted: its mesh and the token it goes by, or only the token of a mesh the client holds. */
export type WireBody = Omit<BodyResult, 'mesh' | 'pointCloud'>
  & ({ mesh: DisplayMesh; meshToken: number } | { meshRef: number })
  & { pointCloud?: PointCloudBodyData; pointCloudToken?: number; pointCloudRef?: number };
export type WireResult = { ok: true; revision: number; bodies: WireBody[]; projectedCurves?: Extract<EvalResult, { ok: true }>['projectedCurves']; wallTime: number; faceTable?: unknown; checkedScrewWinding?: number; shopRows?: Extract<EvalResult, { ok: true }>['shopRows'] } | Extract<EvalResult, { ok: false }>;

/** What a reply transfers: its meshes' buffers (a worker's `postMessage` takes them as its transfer list; PKG-g2: no DOM type). */
export type Transfer = ArrayBuffer;

/**
 * Immutable worker-mesh version tokens (arch #915): `MeshReceiver.unpack` stamps every transferred
 * `DisplayMesh` once with a globally unique monotonic token. Because worker-transferred buffers are
 * never mutated in-place by callers, renderers can compare `(key, version)` in O(1) without copying
 * or linearly scanning TypedArrays.
 */
const WORKER_MESH_VERSIONS = new WeakMap<DisplayMesh, number>();
let nextWorkerMeshVersion = 1;

export function tagWorkerMesh(mesh: DisplayMesh, version: number = nextWorkerMeshVersion++): number {
  const existing = WORKER_MESH_VERSIONS.get(mesh);
  if (existing !== undefined) return existing;
  WORKER_MESH_VERSIONS.set(mesh, version);
  return version;
}

export function workerMeshVersion(mesh: DisplayMesh): number | undefined {
  return WORKER_MESH_VERSIONS.get(mesh);
}
/** The worker's side: kept meshes in, posted replies out. */
export class MeshSender {
  private sent = new Map<string, Map<DisplayMesh, number>>();
  private sentClouds = new Map<string, Map<PointCloudBodyData, number>>();
  private next = 1;
  private nextCloud = 1;
  /** The reply for `slot` and the buffers it transfers; a mesh posted is a copy (the kept one stays whole). */
  pack(slot: string, result: EvalResult): { result: WireResult; transfer: Transfer[] } {
    if (!result.ok) { this.sent.set(slot, new Map()); this.sentClouds.set(slot, new Map()); return { result, transfer: [] }; }
    const before = this.sent.get(slot), now = new Map<DisplayMesh, number>();
    const beforeClouds = this.sentClouds.get(slot), nowClouds = new Map<PointCloudBodyData, number>();
    const transferSet = new Set<Transfer>();
    const bodies: WireBody[] = result.bodies.map(body => {
      const { mesh, pointCloud, ...rest } = body;
      const token = now.get(mesh) ?? before?.get(mesh);
      let wireBody: Record<string, unknown>;
      if (token !== undefined) {
        now.set(mesh, token);
        wireBody = { ...rest, meshRef: token };
      } else {
        const t = this.next++, copy = copyMesh(mesh);
        now.set(mesh, t);
        for (const packet of [copy, ...(copy.cylinderDetail?.tiers ?? []), ...(copy.bandDetail?.tiers ?? []),
          ...(copy.loftDetail ? [copy.loftDetail] : []), ...(copy.arcSweepDetail ? [copy.arcSweepDetail] : []),
          ...(copy.arcSweepExteriorDetail ? [copy.arcSweepExteriorDetail] : []),
          ...(copy.smoothDetail ? [copy.smoothDetail] : [])]) {
          transferSet.add(packet.positions.buffer as ArrayBuffer);
          transferSet.add(packet.normals.buffer as ArrayBuffer);
          transferSet.add(packet.faceOfVertex.buffer as ArrayBuffer);
          transferSet.add(packet.indices.buffer as ArrayBuffer);
          transferSet.add(packet.edgeLines.buffer as ArrayBuffer);
          transferSet.add(packet.edgeOfSegment.buffer as ArrayBuffer);
        }
        wireBody = { ...rest, mesh: copy, meshToken: t };
      }
      if (pointCloud) {
        const pcToken = nowClouds.get(pointCloud) ?? beforeClouds?.get(pointCloud);
        if (pcToken !== undefined) {
          nowClouds.set(pointCloud, pcToken);
          wireBody.pointCloudRef = pcToken;
        } else {
          const ct = this.nextCloud++;
          const pcCopy = copyPointCloudBodyData(pointCloud);
          nowClouds.set(pointCloud, ct);
          transferSet.add(pcCopy.rawPositions.buffer as ArrayBuffer);
          transferSet.add(pcCopy.positions.buffer as ArrayBuffer);
          transferSet.add(pcCopy.colors.buffer as ArrayBuffer);
          transferSet.add(pcCopy.sourceIndices.buffer as ArrayBuffer);
          if (pcCopy.rawIntensity) transferSet.add(pcCopy.rawIntensity.buffer as ArrayBuffer);
          if (pcCopy.rawScalars) for (const arr of Object.values(pcCopy.rawScalars)) transferSet.add(arr.buffer as ArrayBuffer);
          wireBody.pointCloud = pcCopy;
          wireBody.pointCloudToken = ct;
        }
      }
      return wireBody as unknown as WireBody;
    });
    this.sent.set(slot, now);
    this.sentClouds.set(slot, nowClouds);
    return { result: { ...result, bodies }, transfer: [...transferSet] };
  }
}
/** The client's side: posted replies in, whole results out. */
export class MeshReceiver {
  private held = new Map<string, Map<number, DisplayMesh>>();
  private heldClouds = new Map<string, Map<number, PointCloudBodyData>>();
  unpack(slot: string, wire: WireResult): EvalResult {
    if (!wire.ok) { this.held.set(slot, new Map()); this.heldClouds.set(slot, new Map()); return wire; }
    const before = this.held.get(slot), now = new Map<number, DisplayMesh>();
    const beforeClouds = this.heldClouds.get(slot), nowClouds = new Map<number, PointCloudBodyData>();
    const bodies: BodyResult[] = wire.bodies.map(body => {
      const { pointCloudRef, pointCloudToken, pointCloud, ...meshPart } = body;
      let resolvedCloud: PointCloudBodyData | undefined;
      if (pointCloudRef !== undefined) {
        const heldCloud = nowClouds.get(pointCloudRef) ?? beforeClouds?.get(pointCloudRef);
        if (!heldCloud) throw new Error(`the evaluation named a point cloud (${pointCloudRef}) the studio does not hold`);
        nowClouds.set(pointCloudRef, heldCloud);
        resolvedCloud = heldCloud;
      } else if (pointCloud && pointCloudToken !== undefined) {
        nowClouds.set(pointCloudToken, pointCloud);
        resolvedCloud = pointCloud;
      }
      if ('meshRef' in meshPart) {
        const { meshRef, ...rest } = meshPart, mesh = now.get(meshRef) ?? before?.get(meshRef);
        if (!mesh) throw new Error(`the evaluation named a mesh (${meshRef}) the studio does not hold`);
        now.set(meshRef, mesh);
        return { ...rest, mesh, ...(resolvedCloud ? { pointCloud: resolvedCloud } : {}) } as BodyResult;
      }
      const { meshToken, ...rest } = meshPart;
      tagWorkerMesh(meshPart.mesh);
      now.set(meshToken, meshPart.mesh);
      return { ...rest, ...(resolvedCloud ? { pointCloud: resolvedCloud } : {}) } as BodyResult;
    });
    this.held.set(slot, now);
    this.heldClouds.set(slot, nowClouds);
    return { ...wire, bodies } as EvalResult;
  }
}
function copyPointCloudBodyData(pc: PointCloudBodyData): PointCloudBodyData {
  const rawScalars: Record<string, Float32Array | Float64Array> | undefined = pc.rawScalars
    ? Object.fromEntries(Object.entries(pc.rawScalars).map(([k, v]) => [k, v.slice()]))
    : undefined;
  return {
    ...pc,
    rawPositions: pc.rawPositions.slice(),
    ...(pc.rawIntensity ? { rawIntensity: pc.rawIntensity.slice() } : {}),
    ...(rawScalars ? { rawScalars } : {}),
    positions: pc.positions.slice(),
    colors: pc.colors.slice(),
    sourceIndices: pc.sourceIndices.slice(),
  };
}
function copyMesh(m: DisplayMesh): DisplayMesh {
  const cylinder = m.cylinderDetail, band = m.bandDetail, loft = m.loftDetail, sweep = m.arcSweepDetail;
  const exterior = m.arcSweepExteriorDetail, smooth = m.smoothDetail;
  return { ...copyPacket(m), ...(cylinder ? { cylinderDetail: { ...cylinder, tiers: cylinder.tiers.map(copyPacket) } } : {}),
    ...(band ? { bandDetail: { ...band, tiers: band.tiers.map(copyPacket) } } : {}), ...(loft ? { loftDetail: copyPacket(loft) } : {}),
    ...(sweep ? { arcSweepDetail: copyPacket(sweep) } : {}), ...(exterior ? { arcSweepExteriorDetail: copyPacket(exterior) } : {}),
    ...(smooth ? { smoothDetail: copyPacket(smooth) } : {}) };
}
function copyPacket<T extends Omit<CylinderDisplayTier, 'chordErrorMM'>>(m: T): T {
  return { ...m, positions: m.positions.slice(), normals: m.normals.slice(), faceOfVertex: m.faceOfVertex.slice(), indices: m.indices.slice(), edgeLines: m.edgeLines.slice(), edgeOfSegment: m.edgeOfSegment.slice() };
}

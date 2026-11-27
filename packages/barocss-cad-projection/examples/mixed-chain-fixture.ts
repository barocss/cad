import type { Curve, Point, Surface } from '@barocss/cad';
import type { ProjectionCamera, ProjectionItem, SceneFillSelection } from '../src/index.js';
import { buildRepeatedLoft } from './repeated-loft-fixture.js';

export const mixedChainCamera: ProjectionCamera = { position: [340, -420, 300], target: [65, 0, 65], up: [0, 0, 1] };
const dot = (a: Point, b: Point) => a.reduce((sum, v, k) => sum + v * b[k], 0);
const unit = (p: Point): Point => { const n = Math.hypot(...p); return p.map(v => v / n) as Point; };
const cross = (a: Point, b: Point): Point => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const mixedChainFrame = (() => { const toward = unit([275, -420, 235]), right = unit(cross([0, 0, 1], toward)), up = cross(toward, right); return { right, up, toward }; })();
export const mixedChainPoint: Point = [0, -7, 1];
export function mixedChainPosition(right: number, up: number, depth: number): Point {
  const f = mixedChainFrame; return mixedChainPoint.map((v, k) => v + right * f.right[k] + up * f.up[k] + depth * f.toward[k]) as Point;
}
/** Intersect a camera ray with the actual first loft top plane y=-7. */
export function mixedChainTopIntersection(right: number, up: number): Point {
  const p = mixedChainPosition(right, up, 0), t = - (p[1] + 7) / mixedChainFrame.toward[1];
  return p.map((v, k) => v + t * mixedChainFrame.toward[k]) as Point;
}
/** One actual repeated native result and three independent input representations. */
export function buildMixedChain() {
  const native = buildRepeatedLoft();
  const top = native.brep.faces.filter(face => face.id === native.metadata.selectedFaces[0].id && face.name === native.metadata.selectedFaces[0].name);
  if (top.length !== 1) throw new Error('Expected one verified original L.top face in the actual repeated result.');
  const surface: Surface = { kind: 'surface', id: 'window-support', degreeU: 1, degreeV: 1, knotsU: [0, 0, 1, 1], knotsV: [0, 0, 1, 1], controlPoints: [[mixedChainPosition(-2, -2, 6), mixedChainPosition(-2, 2, 6)], [mixedChainPosition(2, -2, 6), mixedChainPosition(2, 2, 6)]], weights: [[1, 1], [1, 1]] };
  const curve: Curve = { kind: 'curve', id: 'window-line-support', degree: 1, knots: [0, 0, 1, 1], controlPoints: [mixedChainPosition(-3, 0, 3), mixedChainPosition(3, 0, 3)], weights: [1, 1] };
  // All native vertices are projected independently to place the raw mesh beyond their right extent.
  const nativeRightMax = Math.max(...native.brep.vertices.map(vertex => dot(vertex.point, mixedChainFrame.right)));
  const meshRight = nativeRightMax - dot(mixedChainPoint, mixedChainFrame.right) + 8;
  const items: ProjectionItem[] = [
    { id: 'repeated-native', kind: 'brep', brep: native.brep },
    { id: 'window-line', kind: 'curve', curve },
    { id: 'window-sheet', kind: 'surface', surface, trims: [{ keep: 'outside', uv: [[.4, .4], [.6, .4], [.6, .6], [.4, .6]] }] },
    { id: 'raw-mesh', kind: 'mesh', positions: [mixedChainPosition(meshRight, -2, 0), mixedChainPosition(meshRight + 4, -2, 0), mixedChainPosition(meshRight + 4, 2, 0), mixedChainPosition(meshRight, 2, 0)].flat(), indices: [0, 1, 2, 0, 2, 3], open: true },
  ];
  const fills: SceneFillSelection[] = [{ item: 'repeated-native', face: top[0].id, color: '#dcfce7' }, { item: 'repeated-native', face: native.metadata.selectedFaces[1].id, color: '#fed7aa' }, { item: 'raw-mesh', color: '#dbeafe' }];
  const rays = [[0, .2], [1, .2], [2.5, .2]].map(([right, up]) => ({ right, up, top: mixedChainTopIntersection(right, up) }));
  if (rays.some(ray => Math.abs(ray.top[0]) >= 5 || ray.top[2] <= -4 || ray.top[2] >= 6)) throw new Error('Window probes must intersect the actual native top interior.');
  return { items, fills, camera: mixedChainCamera, native, metadata: { frame: mixedChainFrame, point: mixedChainPoint, selectedFace: { id: top[0].id, name: top[0].name }, sheetDepth: 6, lineDepth: 3, sheetHalfSize: 2, holeHalfSize: .4, lineHalfLength: 3, expectedLineIntervals: [{ min: -3, max: -2, visible: true }, { min: -2, max: -.4, visible: false }, { min: -.4, max: .4, visible: true }, { min: .4, max: 2, visible: false }, { min: 2, max: 3, visible: true }], meshRight, nativeRightMax, rays, derivation: 'The camera direction is normalize([275,-420,235]); right=normalize(Z cross toward), up=toward cross right. The foreground sheet is P+6*toward with half-size 2; the line is P+3*toward with half-length 3. The UV hole [0.4,0.6]^2 has half-size 0.4. Rays intersect the native top y=-7 inside x=(-5,5), z=(-4,6). The mesh starts 8 units beyond all native vertex right coordinates.' } };
}

import type {FaceThread8Capture,FaceThread8Group} from './face-thread8-owner.mjs';
import type * as projection from '../src/index.js';
export function faceThread8SceneItems(group:FaceThread8Group):projection.ProjectionItem[];
export function assertFaceThread8PublicImages(capture:FaceThread8Capture,api:Pick<typeof projection,'projectGeometry'|'projectGeometryFourViews'|'renderSvg'|'renderPng'>,options?:{document?:(group:number,id:string,value:projection.GeometryProjectionDocument)=>unknown;asset?:(group:number,name:string,value:string|Uint8Array)=>unknown}):ReturnType<typeof import('./part-model-images.mjs').assertPartModelPublicImages>;

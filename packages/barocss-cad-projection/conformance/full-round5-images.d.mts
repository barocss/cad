import type {FullRound5Capture,FullRound5Group} from './full-round5-owner.mjs';
import type * as projection from '../src/index.js';
export function fullRound5SceneItems(group:FullRound5Group):projection.ProjectionItem[];
export function assertFullRound5PublicImages(capture:FullRound5Capture,api:Pick<typeof projection,'projectGeometry'|'projectGeometryFourViews'|'renderSvg'|'renderPng'>,options?:{document?:(group:number,id:string,value:projection.GeometryProjectionDocument)=>unknown;asset?:(group:number,name:string,value:string|Uint8Array)=>unknown}):ReturnType<typeof import('./part-model-images.mjs').assertPartModelPublicImages>;

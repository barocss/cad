import type * as cad from '@barocss/cad';
import type {Subd14Owner,Subd14Capture} from './subd14-owner.mjs';
export {SUBD14_OWNER,assertSubd14Source,rewriteSubd14Owner} from './subd14-rewrite.mjs';
export type Subd14NativeAPI=Pick<typeof cad,'subdBrep'|'subdReport'|'tessellateBrep'|'evaluateSurfaceD1'|'SubdError'|'checkBrep'|'brepMassProperties'|'brepSurfaceArea'|'evaluateCadPart'|'exportStep'|'importStep'|'evaluateSurface'|'outputOf'|'checkOutput'|'massPropertiesOf'>;
export interface Subd14InternalAPI {buildSubd:typeof import('../../barocss-cad/src/features/subd.js').buildSubd;tessellateBrepWithParameters:typeof import('../../barocss-cad/src/brep/brep-tessellate.js').tessellateBrepWithParameters}
export interface Subd14ExternalAPI {openEdges:(positions:ArrayLike<number>,indices:ArrayLike<number>)=>number;readFileSync:typeof import('node:fs').readFileSync}
export function settleSubd14MemoryOwner(options:{owner:Subd14Owner;initialize:()=>unknown;expectedRegistrations:number;sourceGuard:()=>unknown;cleanup:()=>void}):Promise<Subd14Capture>;
export function runOriginalSubd14(options:{repositoryRoot:string;nativeAPI:Subd14NativeAPI;internalAPI:Subd14InternalAPI;externalAPI:Subd14ExternalAPI;onEvent?:(phase:string,value:unknown)=>unknown}):Promise<Subd14Capture>;

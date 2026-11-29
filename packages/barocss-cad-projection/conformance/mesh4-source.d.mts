import type * as cad from '@barocss/cad';
import type {Mesh4Owner,Mesh4Capture} from './mesh4-owner.mjs';
export {MESH4_OWNER,assertMesh4Source,rewriteMesh4Owner} from './mesh4-rewrite.mjs';
export type Mesh4NativeAPI=Pick<typeof cad,'brepFromTriangles'|'readObj'|'readStl'|'encodeBinaryStl'|
 'brepMassProperties'|'checkBrep'|'isMeshBrepError'|'exportStep'|'outputOf'|'massPropertiesOf'|'evaluateCadPart'>;
export function settleMesh4MemoryOwner(options:{owner:Mesh4Owner;initialize:()=>unknown;expectedRegistrations:number;
 sourceGuard:()=>unknown;cleanup:()=>void}):Promise<Mesh4Capture>;
export function runOriginalMesh4(options:{repositoryRoot:string;nativeAPI:Mesh4NativeAPI;
 onEvent?:(phase:string,value:unknown)=>unknown}):Promise<Mesh4Capture>;

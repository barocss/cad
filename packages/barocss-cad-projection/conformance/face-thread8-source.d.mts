import type * as cad from '@barocss/cad';
import type * as ts from 'typescript';
import type {FaceThread8Owner,FaceThread8Capture} from './face-thread8-owner.mjs';
export type FaceThread8NativeAPI=Pick<typeof cad,'evaluateCadPart'|'reevaluate'|'loadCadPart'|'massPropertiesOf'|'checkOutput'|'saveCadPart'|'outputOf'|'CadPartError'|'evaluateSurface'|'checkBrep'|'projectBrepHiddenLines'>;
export const FACE_THREAD8_OWNER:Readonly<{name:'face-thread.test.mjs';sha256:string;directRegistrations:9;queuedRegistrations:9}>;
export function assertFaceThread8Source(source:string):void;
export function rewriteFaceThread8Owner(source:string,parser:typeof ts):ReturnType<typeof import('./exact-source.mjs').rewriteOwner>;
export function settleFaceThread8MemoryOwner(options:{owner:FaceThread8Owner;initialize:()=>unknown;expectedRegistrations:number;sourceGuard:()=>unknown;cleanup:()=>void}):Promise<FaceThread8Capture>;
export function runOriginalFaceThread8(options:{repositoryRoot:string;nativeAPI:FaceThread8NativeAPI;internalAPI?:Record<string,unknown>;onEvent?:(phase:string,value:unknown)=>unknown}):Promise<FaceThread8Capture>;

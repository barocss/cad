import type * as cad from '@barocss/cad';
import type * as ts from 'typescript';
import type {FullRound5Owner,FullRound5Capture} from './full-round5-owner.mjs';
export type FullRound5NativeAPI=Pick<typeof cad,'evaluateCadPart'|'reevaluate'|'loadCadPart'|'massPropertiesOf'|'checkOutput'|'saveCadPart'|'outputOf'|'CadPartError'>;
export const FULL_ROUND5_OWNER:Readonly<{name:'full-round.test.mjs';sha256:string;directRegistrations:5;queuedRegistrations:5}>;
export function assertFullRound5Source(source:string):void;
export function rewriteFullRound5Owner(source:string,parser:typeof ts):ReturnType<typeof import('./exact-source.mjs').rewriteOwner>;
export function settleFullRound5MemoryOwner(options:{owner:FullRound5Owner;initialize:()=>unknown;expectedRegistrations:number;sourceGuard:()=>unknown;cleanup:()=>void}):Promise<FullRound5Capture>;
export function runOriginalFullRound5(options:{repositoryRoot:string;nativeAPI:FullRound5NativeAPI;onEvent?:(phase:string,value:unknown)=>unknown}):Promise<FullRound5Capture>;

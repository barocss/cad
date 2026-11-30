import type {ExactCapture} from './exact-source.mjs';
import type {Subd14MeshPolicy} from './subd14-owner.mjs';
export const CACHE_OWNER_FUNCTIONS:readonly string[];
export const CACHE_OWNER_PRODUCERS:readonly string[];
export type CacheOwnerCall=ExactCapture['calls'][number];
export interface CacheOwnerGroup {ordinal:number;attempt:number;call:number;callback:number;api:string;module?:string;result:unknown;kind:'model'|'mesh';complete:boolean;snapshot?:ExactCapture['snapshots'][number];outputs?:ExactCapture['snapshots'][number]['outputs'];occurrences?:ExactCapture['snapshots'][number]['occurrences'];breps?:readonly unknown[];positions?:unknown;indices?:unknown;normals?:unknown;faces?:unknown;edges?:unknown;meshSourceBrep?:unknown;sourceOutputOccurrences?:ExactCapture['outputs'];meshPolicy?:Subd14MeshPolicy}
export interface CacheOwnerAttempt {ordinal:number;call:number;callback:number;api:string;module?:string;callRow:CacheOwnerCall;bindingAttempted:boolean;group?:CacheOwnerGroup}
export interface CacheOwnerCapture extends Omit<ExactCapture,'sourceProof'|'observationErrors'> {
 sourceProof?:{unit:'cache-owner3';owner:string;sha256:string;wholeNonImportBodyUnchanged:true;directRegistrations:1;queuedRegistrations:3;authoredTestCallSites:2;imports:unknown[]};
 observationErrors:{phase:string;reason:unknown;tagged?:Error}[];producerAttempts:CacheOwnerAttempt[];producerGroups:CacheOwnerGroup[];reportRows:CacheOwnerCall[];
 counters:{callback:number;api:string;module?:string;attempted:number;invoked:number;returned:number;threw:number;notInvoked:number}[];
 originalSelectorImports:0;originalPrivateImports:0;observationScope:string;
}
export interface CacheOwner {capture:CacheOwnerCapture;test:(name:string,callback:()=>unknown)=>void;call:<Args extends unknown[],Result>(name:string,fn:(...args:Args)=>Result,args:Args,module?:string)=>Result;markNotInvoked:(expected:number,reason:unknown)=>void;runCallbacks:(expected:number)=>Promise<CacheOwnerCapture>}
export function createCacheOwner(options?:{onEvent?:(phase:string,value:unknown)=>unknown}):CacheOwner;

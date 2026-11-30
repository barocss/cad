import type * as cad from '@barocss/cad';
import type * as ts from 'typescript';
import type {CacheOwner,CacheOwnerCapture} from './cache-owner.mjs';
export type CacheOwnerNativeAPI=Pick<typeof cad,'checkBrep'|'evaluateCadPart'|'massPropertiesOf'|'reevaluate'|'tessellateBrep'>;
export const CACHE_OWNER:Readonly<{name:'part-cache-owner.test.mjs';sha256:string;directRegistrations:1;queuedRegistrations:3;authoredTestCallSites:2}>;
export function assertCacheOwnerSource(source:string):void;
export function rewriteCacheOwner(source:string,parser:typeof ts):ReturnType<typeof import('./exact-source.mjs').rewriteOwner>;
export function settleCacheOwnerMemory(options:{owner:CacheOwner;initialize:()=>unknown;expectedRegistrations:number;sourceGuard:()=>unknown;cleanup:()=>void}):Promise<CacheOwnerCapture>;
export function runOriginalCacheOwner(options:{repositoryRoot:string;nativeAPI:CacheOwnerNativeAPI;onEvent?:(phase:string,value:unknown)=>unknown}):Promise<CacheOwnerCapture>;

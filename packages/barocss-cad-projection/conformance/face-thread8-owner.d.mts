import type {ExactCapture} from './exact-source.mjs';
export const FACE_THREAD8_MODELS:readonly string[];
export const FACE_THREAD8_REPORTS:readonly string[];
export const FACE_THREAD8_EXCHANGES:readonly string[];
export const FACE_THREAD8_SELECTORS:readonly string[];
export const FACE_THREAD8_FUNCTIONS:readonly string[];
export type FaceThread8Call=ExactCapture['calls'][number]&{invocation?:number};
export interface FaceThread8Group {ordinal:number;attempt:number;invocation:number;call:number;callback:number;api:string;module?:string;result:unknown;kind:'model';complete:boolean;snapshot?:ExactCapture['snapshots'][number];outputs?:ExactCapture['snapshots'][number]['outputs'];occurrences?:ExactCapture['snapshots'][number]['occurrences'];breps?:ExactCapture['snapshots'][number]['breps']}
export interface FaceThread8Attempt {ordinal:number;invocation:number;call:number;callback:number;api:string;module?:string;callRow:FaceThread8Call;group?:FaceThread8Group}
export interface FaceThread8Counter {callback:number;api:string;module?:string;scope:'selector-counter-only'|'retained-original-call';attempted:number;invoked:number;returned:number;threw:number;notInvoked:number}
export interface FaceThread8Capture extends Omit<ExactCapture,'sourceProof'|'calls'|'observationErrors'> {
 sourceProof?:{unit:'face-thread8';owner:string;sha256:string;wholeNonImportBodyUnchanged:true;directRegistrations:8;queuedRegistrations:8;imports:unknown[];actualCadPartError:typeof import('@barocss/cad').CadPartError};
 calls:FaceThread8Call[];observationErrors:{phase:string;reason:unknown;tagged?:Error}[];
 producerAttempts:FaceThread8Attempt[];producerGroups:FaceThread8Group[];reportRows:FaceThread8Call[];exchangeRows:FaceThread8Call[];counters:FaceThread8Counter[];
 selectorThrows:{invocation:number;callback:number;api:string;module?:string;reasonPresent:true;reason:unknown}[];
 selectorValuesRetained:false;originalSelectorImports:1;originalPrivateImports:0;observationScope:string;
}
export interface FaceThread8Owner {capture:FaceThread8Capture;test:(name:string,callback:()=>unknown)=>void;call:<Args extends unknown[],Result>(name:string,fn:(...args:Args)=>Result,args:Args,module?:string)=>Result;markNotInvoked:(expected:number,reason:unknown)=>void;runCallbacks:(expected:number)=>Promise<FaceThread8Capture>}
export function createFaceThread8Owner(options?:{onEvent?:(phase:string,value:unknown)=>unknown}):FaceThread8Owner;

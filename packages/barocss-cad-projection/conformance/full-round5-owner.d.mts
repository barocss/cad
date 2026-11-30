import type {ExactCapture} from './exact-source.mjs';
export const FULL_ROUND5_MODELS:readonly string[];
export const FULL_ROUND5_REPORTS:readonly string[];
export const FULL_ROUND5_EXCHANGES:readonly string[];
export const FULL_ROUND5_SELECTORS:readonly string[];
export const FULL_ROUND5_FUNCTIONS:readonly string[];
export type FullRound5Call=ExactCapture['calls'][number]&{invocation?:number};
export interface FullRound5Group {ordinal:number;attempt:number;invocation:number;call:number;callback:number;api:string;module?:string;result:unknown;kind:'model';complete:boolean;snapshot?:ExactCapture['snapshots'][number];outputs?:ExactCapture['snapshots'][number]['outputs'];occurrences?:ExactCapture['snapshots'][number]['occurrences'];breps?:ExactCapture['snapshots'][number]['breps']}
export interface FullRound5Attempt {ordinal:number;invocation:number;call:number;callback:number;api:string;module?:string;callRow:FullRound5Call;group?:FullRound5Group}
export interface FullRound5Counter {callback:number;api:string;module?:string;scope:'selector-counter-only'|'retained-original-call';attempted:number;invoked:number;returned:number;threw:number;notInvoked:number}
export interface FullRound5Capture extends Omit<ExactCapture,'sourceProof'|'calls'|'observationErrors'> {
 sourceProof?:{unit:'full-round5';owner:string;sha256:string;wholeNonImportBodyUnchanged:true;directRegistrations:5;queuedRegistrations:5;imports:unknown[];actualCadPartError:typeof import('@barocss/cad').CadPartError};
 calls:FullRound5Call[];observationErrors:{phase:string;reason:unknown;tagged?:Error}[];
 producerAttempts:FullRound5Attempt[];producerGroups:FullRound5Group[];reportRows:FullRound5Call[];exchangeRows:FullRound5Call[];counters:FullRound5Counter[];
 selectorThrows:{invocation:number;callback:number;api:string;module?:string;reasonPresent:true;reason:unknown}[];
 selectorValuesRetained:false;originalSelectorImports:1;originalPrivateImports:0;observationScope:string;
}
export interface FullRound5Owner {capture:FullRound5Capture;test:(name:string,callback:()=>unknown)=>void;call:<Args extends unknown[],Result>(name:string,fn:(...args:Args)=>Result,args:Args,module?:string)=>Result;markNotInvoked:(expected:number,reason:unknown)=>void;runCallbacks:(expected:number)=>Promise<FullRound5Capture>}
export function createFullRound5Owner(options?:{onEvent?:(phase:string,value:unknown)=>unknown}):FullRound5Owner;

import type {ExactCapture} from './exact-source.mjs';
export const DRIVE8_MODELS:readonly string[];
export const DRIVE8_REPORTS:readonly string[];
export const DRIVE8_DIRECT:readonly string[];
export const DRIVE8_PREDICATES:readonly string[];
export const DRIVE8_SELECTORS:readonly string[];
export const DRIVE8_FUNCTIONS:readonly string[];
export type Drive8Call=ExactCapture['calls'][number]&{invocation?:number};
export interface Drive8Group {ordinal:number;attempt:number;invocation:number;call:number;callback:number;api:string;module?:string;result:unknown;callRow:Drive8Call;kind:'model'|'direct-wrapper';complete:boolean;brep?:import('@barocss/cad').Brep;report?:object;binding?:Readonly<{wrapper:unknown;brep:import('@barocss/cad').Brep;report:object}>;snapshot?:ExactCapture['snapshots'][number];outputs?:ExactCapture['snapshots'][number]['outputs'];occurrences?:ExactCapture['snapshots'][number]['occurrences'];breps?:ExactCapture['snapshots'][number]['breps']}
export interface Drive8Attempt {ordinal:number;invocation:number;call:number;callback:number;api:string;module?:string;callRow:Drive8Call;bindingAttempted:boolean;group?:Drive8Group}
export interface Drive8Counter {callback:number;api:string;module?:string;scope:'selector-counter-only'|'retained-original-call';attempted:number;invoked:number;returned:number;threw:number;notInvoked:number}
export interface Drive8Capture extends Omit<ExactCapture,'sourceProof'|'calls'|'observationErrors'> {
 sourceProof?:{unit:'drive8';owner:string;sha256:string;wholeNonImportBodyUnchanged:true;directRegistrations:8;queuedRegistrations:8;imports:unknown[];actualIsDriveError:typeof import('@barocss/cad').isDriveError};
 calls:Drive8Call[];observationErrors:{phase:string;reason:unknown;tagged?:Error}[];
 producerAttempts:Drive8Attempt[];producerGroups:Drive8Group[];reportRows:Drive8Call[];predicateRows:Drive8Call[];counters:Drive8Counter[];
 selectorThrows:{invocation:number;callback:number;api:string;module?:string;reasonPresent:true;reason:unknown}[];
 selectorValuesRetained:false;originalSelectorImports:1;originalPrivateImports:0;originalClassImports:0;observationScope:string;
}
export interface Drive8Owner {capture:Drive8Capture;test:(name:string,callback:()=>unknown)=>void;call:<Args extends unknown[],Result>(name:string,fn:(...args:Args)=>Result,args:Args,module?:string)=>Result;markNotInvoked:(expected:number,reason:unknown)=>void;runCallbacks:(expected:number)=>Promise<Drive8Capture>}
export function createDrive8Owner(options?:{onEvent?:(phase:string,value:unknown)=>unknown}):Drive8Owner;

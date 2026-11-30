import type {ExactCapture} from './exact-source.mjs';
export const FACET9_MODELS:readonly string[];
export const FACET9_DIRECT:readonly string[];
export const FACET9_ARRAYS:readonly string[];
export const FACET9_MESHES:readonly string[];
export const FACET9_PRODUCERS:readonly string[];
export const FACET9_REPORTS:readonly string[];
export const FACET9_EXCHANGES:readonly string[];
export const FACET9_SELECTORS:readonly string[];
export type Facet9Call=ExactCapture['calls'][number]&{invocation?:number};
export interface Facet9Group {
 ordinal:number;attempt:number;invocation:number;call:number;callback:number;api:string;module?:string;
 result:unknown;kind:'model'|'mesh'|'brep'|'breps';complete:boolean;length?:number;
 snapshot?:ExactCapture['snapshots'][number];outputs?:ExactCapture['snapshots'][number]['outputs'];
 occurrences?:{index:number;brep?:unknown;output?:unknown}[];breps?:readonly unknown[];
 positions?:unknown;indices?:unknown;normals?:unknown;faces?:unknown;edges?:unknown;
}
export interface Facet9Attempt {ordinal:number;invocation:number;call:number;callback:number;api:string;module?:string;callRow:Facet9Call;bindingAttempted:boolean;group?:Facet9Group}
export interface Facet9Counter {callback:number;api:string;module?:string;scope:'selector-counter-only'|'retained-original-call';attempted:number;invoked:number;returned:number;threw:number;notInvoked:number}
export interface Facet9Capture extends Omit<ExactCapture,'sourceProof'|'calls'|'observationErrors'> {
 sourceProof?:{unit:'facet9';owner:string;sha256:string;wholeNonImportBodyUnchanged:true;registrations:number;imports:unknown[];constantNames:string[];actualCadPartError:unknown};
 calls:Facet9Call[];observationErrors:{phase:string;reason:unknown;tagged?:Error}[];
 producerAttempts:Facet9Attempt[];producerGroups:Facet9Group[];reportRows:Facet9Call[];exchangeRows:Facet9Call[];
 constantBindings:{name:string;value:number}[];counters:Facet9Counter[];
 selectorThrows:{invocation:number;callback:number;api:string;module?:string;reasonPresent:true;reason:unknown}[];
 selectorValuesRetained:false;observationScope:string;
}
export interface Facet9Owner {capture:Facet9Capture;test:(name:string,callback:()=>unknown)=>void;call:<Args extends unknown[],Result>(name:string,fn:(...args:Args)=>Result,args:Args,module?:string)=>Result;markNotInvoked:(expected:number,reason:unknown)=>void;runCallbacks:(expected:number)=>Promise<Facet9Capture>}
export function createFacet9Owner(options?:{onEvent?:(phase:string,value:unknown)=>unknown}):Facet9Owner;

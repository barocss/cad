import type {ExactCapture} from './exact-source.mjs';
export const MESH4_PRODUCERS:readonly string[];
export const MESH4_REPORTS:readonly string[];
export const MESH4_EXCHANGES:readonly string[];
export type Mesh4Call=ExactCapture['calls'][number]&{binaryView?:{byteOffset:number;byteLength:number}};
export interface Mesh4Group {
 ordinal:number;attempt:number;call:number;callback:number;api:string;module?:string;result:unknown;
 kind:'model'|'brep'|'mesh';complete:boolean;snapshot?:ExactCapture['snapshots'][number];
 outputs?:ExactCapture['snapshots'][number]['outputs'];occurrences?:ExactCapture['snapshots'][number]['occurrences'];
 breps?:readonly unknown[];meshKind?:'indexed'|'soup';positions?:unknown;indices?:unknown;
}
export interface Mesh4Attempt {
 ordinal:number;call:number;callback:number;api:string;module?:string;callRow:Mesh4Call;
 bindingAttempted:boolean;group?:Mesh4Group;
}
export interface Mesh4Binding {
 ordinal:number;callback?:number;specifier:unknown;outcome:string;namespaceImported:false;nativeInvoked:false;
 facade?:{evaluateCadPart:(...args:unknown[])=>unknown};reasonPresent?:boolean;reason?:unknown;
}
export interface Mesh4Capture extends Omit<ExactCapture,'sourceProof'|'calls'|'observationErrors'> {
 calls:Mesh4Call[];
 sourceProof?:{unit:'mesh4';owner:string;sha256:string;wholeOriginalSourceInverseExact:true;
   staticImportReplacements:3;dynamicImportExpressionReplacements:1;registrations:4;changes:unknown[]};
 observationErrors:{phase:string;reason:unknown;tagged?:Error}[];
 producerAttempts:Mesh4Attempt[];producerGroups:Mesh4Group[];reportRows:Mesh4Call[];exchangeRows:Mesh4Call[];
 counters:{callback:number;api:string;module?:string;scope:string;attempted:number;invoked:number;returned:number;threw:number;notInvoked:number}[];
 selectorThrows:{callback:number;api:string;module?:string;reasonPresent:true;reason:unknown}[];
 selectorValuesRetained:false;importBindings:Mesh4Binding[];observationScope:string;
}
export interface Mesh4Owner {
 capture:Mesh4Capture;test:(name:string,callback:()=>unknown)=>void;
 call:<Args extends unknown[],Result>(name:string,fn:(...args:Args)=>Result,args:Args,module?:string)=>Result;
 importPublic:(specifier:string)=>Promise<{evaluateCadPart:(...args:unknown[])=>unknown}>;
 markNotInvoked:(expected:number,reason:unknown)=>void;runCallbacks:(expected:number)=>Promise<Mesh4Capture>;
}
export function createMesh4Owner(options?:{nativeAPI?:unknown;onEvent?:(phase:string,value:unknown)=>unknown}):Mesh4Owner;

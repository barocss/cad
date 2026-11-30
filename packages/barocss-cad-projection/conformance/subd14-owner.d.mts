import type {ExactCapture} from './exact-source.mjs';
export const SUBD14_PRODUCERS:readonly string[];
export const SUBD14_REPORTS:readonly string[];
export const SUBD14_EXCHANGES:readonly string[];
export type Subd14Call=ExactCapture['calls'][number];
export interface Subd14Group {
 ordinal:number;attempt:number;call:number;callback:number;api:string;module?:string;result:unknown;
 kind:'model'|'brep'|'mesh';complete:boolean;snapshot?:ExactCapture['snapshots'][number];
 outputs?:ExactCapture['snapshots'][number]['outputs'];occurrences?:ExactCapture['snapshots'][number]['occurrences'];
 breps?:readonly unknown[];mesh?:unknown;positions?:unknown;indices?:unknown;normals?:unknown;faces?:unknown;edges?:unknown;parameters?:unknown;segments?:unknown;meshSourceBrep?:unknown;meshPolicy?:Subd14MeshPolicy;
}
export interface Subd14Attempt {
 ordinal:number;call:number;callback:number;api:string;module?:string;callRow:Subd14Call;
 bindingAttempted:boolean;group?:Subd14Group;
}
export interface Subd14Binding {
 ordinal:number;callback?:number;specifier:unknown;outcome:string;namespaceImported:false;nativeInvoked:false;
 facade?:Readonly<Record<string,(...args:unknown[])=>unknown>>;reasonPresent?:boolean;reason?:unknown;
}
export interface Subd14Capture extends Omit<ExactCapture,'sourceProof'|'calls'|'observationErrors'> {
 calls:Subd14Call[];
 sourceProof?:{unit:'subd14';owner:string;sha256:string;wholeOriginalSourceInverseExact:true;
   staticImportReplacements:5;dynamicImportExpressionReplacements:3;sourceURLExpressionReplacements:1;registrations:14;originalModuleURL:string;fixtureURL:string;actualSubdError:unknown;changes:unknown[]};
 observationErrors:{phase:string;reason:unknown;tagged?:Error}[];
 producerAttempts:Subd14Attempt[];producerGroups:Subd14Group[];reportRows:Subd14Call[];exchangeRows:Subd14Call[];fileInputRows:Subd14Call[];
 counters:{callback:number;api:string;module?:string;scope:string;attempted:number;invoked:number;returned:number;threw:number;notInvoked:number}[];
 selectorThrows:{callback:number;api:string;module?:string;reasonPresent:true;reason:unknown}[];
 selectorValuesRetained:false;importBindings:Subd14Binding[];observationScope:string;
}
export interface Subd14Owner {
 capture:Subd14Capture;test:(name:string,callback:()=>unknown)=>void;
 call:<Args extends unknown[],Result>(name:string,fn:(...args:Args)=>Result,args:Args,module?:string)=>Result;
 importOriginal:(specifier:string)=>Promise<Readonly<Record<string,(...args:unknown[])=>unknown>>>;
 markNotInvoked:(expected:number,reason:unknown)=>void;runCallbacks:(expected:number)=>Promise<Subd14Capture>;
}
export function createSubd14Owner(options?:{internalAPI?:unknown;externalAPI?:unknown;onEvent?:(phase:string,value:unknown)=>unknown}):Subd14Owner;

export interface Subd14MeshPolicy {sourceBrep:unknown;open:boolean;bodies:{body:unknown;id:string;kind:string;shells:{shell:unknown;shellId:string;closed:boolean}[]}[];policy:string}
export function subd14MeshPolicy(brep:unknown):Subd14MeshPolicy;

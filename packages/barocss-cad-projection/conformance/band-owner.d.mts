import type {ExactCapture} from './exact-source.mjs';
export const BAND_PRODUCER_NAMES:readonly ['evaluateCadPart','bandSurface'];
export const BAND_REPORT_QUERY_NAMES:readonly ['checkBrep','surfaceAreaOf'];
export const BAND_QUERY_NAMES:readonly ['evaluateCurve','evaluateSurface','outputOf','evaluateSurfaceD1'];
export interface BandCounter {callback:number;api:string;module?:string;scope:'producer'|'report-query'|'query-counter-only';attempted:number;invoked:number;returned:number;threw:number;notInvoked:number}
export interface BandProducerGroup {
 ordinal:number;attempt:number;call:number;callback:number;api:string;module?:string;kind:'part'|'directBandResult';result:unknown;breps:unknown[];complete:boolean;
 snapshot?:ExactCapture['snapshots'][number];outputs?:ExactCapture['snapshots'][number]['outputs'];occurrences?:ExactCapture['snapshots'][number]['occurrences'];brep?:unknown;
}
export interface BandProducerAttempt {ordinal:number;call:number;callback:number;api:string;module?:string;callRow:ExactCapture['calls'][number];bindingAttempted:boolean;returnedEvent:boolean;group?:BandProducerGroup}
export interface BandCapture extends Omit<ExactCapture,'sourceProof'> {
 sourceProof?:{unit:'band';owner:string;sha256:string;wholeNonImportBodyUnchanged:true;imports:unknown[]};
 observationScope:'producer-and-original-report-records-other-query-counters-and-throw-references-only';producerAttempts:BandProducerAttempt[];producerGroups:BandProducerGroup[];reportQueries:ExactCapture['calls'];counters:BandCounter[];
 queryThrows:{callback:number;api:string;module?:string;reasonPresent:true;reason:unknown}[];counterOnlyQueriesHaveArgumentOrResultRecords:false;
}
export interface BandOwner {
 capture:BandCapture;test:(name:string,callback:()=>unknown)=>void;
 call:<Args extends unknown[],Result>(name:string,fn:(...args:Args)=>Result,args:Args,module?:string)=>Result;
 markNotInvoked:(expected:number,reason:unknown)=>void;runCallbacks:(expected:number)=>Promise<BandCapture>;
}
export function createBandOwner(options?:{onEvent?:(phase:string,value:unknown)=>unknown}):BandOwner;

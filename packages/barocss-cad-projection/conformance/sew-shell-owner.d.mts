import type {ExactCapture} from './exact-source.mjs';
export type SewShellUnit = 'sew' | 'shell-walls';
export const SEW_SHELL_MODELS: readonly string[];
export const SEW_SHELL_DIRECT: readonly string[];
export const SEW_SHELL_REPORTS: readonly string[];
export const SEW_SHELL_EXCHANGES: readonly string[];
export type SewShellCall = ExactCapture['calls'][number];
export interface SewShellGroup {
  ordinal:number; attempt:number; call:number; callback:number; api:string; module?:string;
  result:unknown; kind:'model'|'brep'; complete:boolean;
  snapshot?:ExactCapture['snapshots'][number]; outputs?:ExactCapture['snapshots'][number]['outputs'];
  occurrences?:ExactCapture['snapshots'][number]['occurrences']; breps?:readonly unknown[];
}
export interface SewShellAttempt {
  ordinal:number; call:number; callback:number; api:string; module?:string;
  callRow:SewShellCall; bindingAttempted:boolean; group?:SewShellGroup;
}
export interface SewShellCounter {
  callback:number; api:string; module?:string; attempted:number; invoked:number;
  returned:number; threw:number; notInvoked:number;
}
export interface SewShellCapture extends Omit<ExactCapture,'sourceProof'|'observationErrors'> {
  sourceProof?:{unit:SewShellUnit; owner:string; sha256:string; wholeNonImportBodyUnchanged:true;
    registrations:number; imports:unknown[]};
  observationErrors:{phase:string;reason:unknown;tagged?:Error}[];
  producerAttempts:SewShellAttempt[]; producerGroups:SewShellGroup[];
  reportRows:SewShellCall[]; exchangeRows:SewShellCall[]; counters:SewShellCounter[];
  observationScope:string;
}
export interface SewShellOwner {
  capture:SewShellCapture;
  test:(name:string,callback:()=>unknown)=>void;
  call:<Args extends unknown[],Result>(name:string,fn:(...args:Args)=>Result,args:Args,module?:string)=>Result;
  markNotInvoked:(expected:number,reason:unknown)=>void;
  runCallbacks:(expected:number)=>Promise<SewShellCapture>;
}
export function createSewShellOwner(options?:{onEvent?:(phase:string,value:unknown)=>unknown}):SewShellOwner;

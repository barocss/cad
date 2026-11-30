import type * as cad from '@barocss/cad';
import type * as ts from 'typescript';
export type ExactUnit='arc'|'straight';
type Snapshot=ReturnType<typeof cad.evaluateCadPart>;
type Output=Snapshot['outputs'][number];
type NativeName='brepMassProperties'|'brepSurfaceArea'|'CadPartError'|'checkOutput'|'coedgeVertices'|'curveDomain'|'evaluateCadPart'|'evaluateCurve'|'evaluateSurface'|'loadCadPart'|'massPropertiesOf'|'measureBrepEdgeContinuity'|'reevaluate'|'saveCadPart'|'surfaceDomain';
export type ExactNativeAPI=Pick<typeof cad,NativeName>;
export interface ExactInternalAPI {evaluateSurfaceD1:typeof import('../../barocss-cad/src/core/derivatives.js').evaluateSurfaceD1;brepBounds:typeof import('../../barocss-cad/src/brep/brep-bounds.js').brepBounds}
export interface ExactCapture {
 registered:{ordinal:number;name:string;callback:()=>unknown}[];
 callbacks:{ordinal:number;name:string;invoked:boolean;settled:boolean;rejected:boolean;reasonPresent:boolean;reason?:unknown;resolutionPresent:boolean;resolution?:unknown;originalFailed:boolean}[];
 calls:{ordinal:number;callback:number;name:string;module?:string;args:unknown[];invoked:boolean;outcome:string;value?:unknown;reasonPresent?:boolean;reason?:unknown}[];
 snapshots:{ordinal:number;call:number;callback:number;api:string;snapshot:Snapshot;outputs?:readonly Output[];occurrences:{snapshot:number;index:number;output:Output;brep?:cad.Brep}[];breps:cad.Brep[];complete:boolean}[];
 outputs:{snapshot:number;index:number;output:Output;brep?:cad.Brep}[];
 observationErrors:{phase:string;reason:unknown;tagged:Error}[];
 lifecycleErrors:{stage:string;reason:unknown}[];
 notInvoked?:{ordinal:number;name:string|null;registered:boolean;invoked:false;reasonPresent:true;reason:unknown}[];
 sourceBefore?:unknown;sourceBeforePassed?:boolean;sourceAfter?:unknown;sourceAfterExact?:boolean;initialized:boolean;callbacksSettled:boolean;cleanupPassed:boolean;nativePassed:boolean;
 cleanupReasonPresent?:boolean;cleanupReason?:unknown;acceptanceMode?:'in-memory-original-assertions';
 sourceProof?:{unit:ExactUnit;owner:string;sha256:string;wholeNonImportBodyUnchanged:true;imports:unknown[]};
}
export interface ExactOwner {capture:ExactCapture;test:(name:string,callback:()=>unknown)=>void;call:(name:string,fn:(...args:unknown[])=>unknown,args:unknown[],module?:string)=>unknown;markNotInvoked:(expected:number,reason:unknown)=>void;runCallbacks:(expected:number)=>Promise<ExactCapture>}
export function createExactOwner(options?:{onEvent?:(phase:string,value:unknown)=>unknown}):ExactOwner;
export const EXACT_OWNER_UNITS:Record<ExactUnit,{name:string;sha256:string;registrations:number}>;
export function assertExactSource(unit:ExactUnit,source:string):void;
export function rewriteOwner(source:string,parser:typeof ts):{body:string;generated:string;inverseWholeSource:string;registrations:number;changes:{start:number;end:number;original:string;replacement:string;transformedStart:number;transformedEnd:number}[]};
export function settleExactMemoryOwner(options:{owner:ExactOwner;initialize:()=>unknown;expectedRegistrations:number;sourceGuard:()=>unknown;cleanup:()=>void}):Promise<ExactCapture>;
export function runOriginalExactSweep(options:{unit:ExactUnit;repositoryRoot:string;nativeAPI:ExactNativeAPI;internalAPI:ExactInternalAPI;onEvent?:(phase:string,value:unknown)=>unknown}):Promise<ExactCapture>;

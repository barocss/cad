import type * as cad from '@barocss/cad';
type Snapshot=ReturnType<typeof cad.evaluateCadPart>;
type Output=Snapshot['outputs'][number];
export interface SweepCapture {
 calls:{name:string;args:unknown[];invoked:boolean;outcome:string;value?:unknown;reason?:unknown}[];
 snapshots:{snapshot:Snapshot;outputs?:readonly Output[];complete:boolean}[];
 outputs:Output[];breps:cad.Brep[];observerErrors:unknown[];
 callbackInvoked:boolean;callbackSettled:boolean;callbackReasonPresent:boolean;callbackReason?:unknown;originalFailed:boolean;deferredReasonPresent:boolean;deferredReason?:unknown;nativePassed:boolean;
 cleanupReasonPresent?:boolean;cleanupReason?:unknown;
 sourceProof:{ownerSHA256:string;prefixSHA256:string;callbackSHA256:string;wholeCallbackUnchanged:boolean;sourceRepresentation:string;exactTorusClaim:false};
}
export function assertSweepSource(source:string):void;
export function runOriginalSweep(options:{repositoryRoot:string;nativeAPI:Pick<typeof cad,'evaluateCadPart'|'checkBrep'|'massPropertiesOf'|'CadPartError'>}):Promise<SweepCapture>;

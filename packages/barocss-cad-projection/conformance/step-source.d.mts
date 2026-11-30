import type * as cad from '@barocss/cad';
export type NativeAPI=Pick<typeof cad,'evaluateCadPart'|'exportStep'|'importStep'|'checkBrep'|'brepMassProperties'|'massPropertiesOf'|'BrepError'>;
type Snapshot=ReturnType<typeof cad.evaluateCadPart>;
type Output=Snapshot['outputs'][number];
export interface StepCapture {
 calls: {ordinal:number;name:string;args:unknown[];invoked:boolean;outcome:string;value?:unknown;reason?:unknown}[];
 imports:cad.Brep[];
 snapshots:{snapshot:Snapshot;outputs:readonly Output[];breps:cad.Brep[];complete:boolean}[];
 allOutputs:Output[];
 producers:{name:string;text:string}[];
 inputTexts:string[];exportTexts:string[];observerErrors:unknown[];
 batches:{id:string;breps:cad.Brep[];snapshot?:Snapshot;outputs?:Output[];complete?:boolean}[];
 callbackInvoked:boolean;callbackSettled:boolean;callbackRejected:boolean;callbackReasonPresent:boolean;callbackReason?:unknown;
 originalFailed:boolean;deferredReasonPresent:boolean;deferredReason?:unknown;nativePassed:boolean;qualification:string;
 cleanupReasonPresent?:boolean;cleanupReason?:unknown;
 sourceProof:{ownerSHA256:string;selectedRegistrationSHA256:string;prefixSHA256:string;fixtureSHA256:Record<string,string>;wholeCallbackUnchanged:boolean;awaitedFixtureImports:number;temporaryCopiesNeverNativeInputs:boolean};
}
export function runOriginalStep(options:{repositoryRoot:string;nativeAPI:NativeAPI}):Promise<StepCapture>;

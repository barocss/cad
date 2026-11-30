export interface PartialSweepCapture {
 calls:{name:string;args:unknown[];invoked:boolean;outcome:string;value?:unknown;reason?:unknown}[];
 snapshots:{snapshot:unknown;outputs:unknown;complete:boolean}[];outputs:unknown[];breps:unknown[];observerErrors:unknown[];
 callbackInvoked:boolean;callbackSettled:boolean;callbackReasonPresent:boolean;callbackReason?:unknown;originalFailed:boolean;deferredReasonPresent:boolean;nativePassed:boolean;
}
export function createSweepOwner():{inspect():PartialSweepCapture;test(name:string,callback:()=>unknown|Promise<unknown>):void;call<A extends unknown[],R>(name:string,fn:(...args:A)=>R,args:A):R;run():Promise<PartialSweepCapture>};

export interface PartialCapture {
 calls:{ordinal:number;name:string;args:unknown[];invoked:boolean;outcome:string;value?:unknown;reason?:unknown}[];
 imports:unknown[];snapshots:{snapshot:unknown;outputs:unknown;breps:unknown[];complete:boolean}[];
 producers:{name:string;text:string}[];observerErrors:unknown[];
 callbackInvoked:boolean;callbackSettled:boolean;originalFailed:boolean;callbackReasonPresent:boolean;callbackReason?:unknown;deferredReasonPresent:boolean;nativePassed:boolean;
}
export function createStepOwner():{
 inspect():PartialCapture;
 test(name:string,callback:()=>unknown|Promise<unknown>):void;
 produce<A extends unknown[]>(name:string,fn:(...args:A)=>string,args:A):string;
 call<A extends unknown[],R>(name:string,fn:(...args:A)=>R,args:A):R;
 run():Promise<PartialCapture>;
};

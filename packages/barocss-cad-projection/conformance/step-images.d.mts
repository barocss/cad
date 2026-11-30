import type {StepCapture} from './step-source.mjs';
import type * as projection from '../src/index.js';
export interface StepImageReceipt {
 status:string;nativeCalls:number;nativeSourceSegments:number;projectionCalls:number;renderCalls:number;
 cases:{id:string;nativeInputs:number;assets:number}[];
 originalNativeAssertions:boolean;sparseThroughHoleImageWitnesses:boolean;wholeImageQualified:false;generalPhysicalQualified:false;analyticArcQualification:string;
}
export function assertStepPublicImages(capture:StepCapture,api:Pick<typeof projection,'projectBreps'|'projectFourViews'|'renderSvg'|'renderPng'>,options?:{asset?:(name:string,value:string|Uint8Array)=>void|Promise<void>}):Promise<StepImageReceipt>;

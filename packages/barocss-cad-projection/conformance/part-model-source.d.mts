import type * as cad from '@barocss/cad';
import type {PartOwner,PartCapture} from './part-model-owner.mjs';
export type PartNativeAPI=Pick<typeof cad,'evaluateCadPart'|'loadCadPart'|'reevaluate'|'tessellateBrep'|'emptyCadPart'|'exportStl'|'saveCadPart'|'checkBrep'|'brepMassProperties'|'massPropertiesOf'|'checkOutput'|'outputOf'|'CadPartError'>;
export const PART_MODEL_OWNER:{name:string;sha256:string;directRegistrations:42;queuedRegistrations:47};
export function assertPartModelSource(source:string):void;
export function settlePartModelMemoryOwner(options:{owner:PartOwner;initialize:()=>unknown;expectedRegistrations:number;sourceGuard:()=>unknown;cleanup:()=>void}):Promise<PartCapture>;
export function runOriginalPartModel(options:{repositoryRoot:string;nativeAPI:PartNativeAPI;onEvent?:(phase:string,value:unknown)=>unknown}):Promise<PartCapture>;

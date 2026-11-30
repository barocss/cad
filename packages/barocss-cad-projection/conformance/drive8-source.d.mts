import type * as cad from '@barocss/cad';
import type * as ts from 'typescript';
import type {Drive8Owner,Drive8Capture} from './drive8-owner.mjs';
export type Drive8NativeAPI=Pick<typeof cad,'sprocket'|'sprocketPitchDiameter'|'timingPitchDiameter'|'pulley'|'openBeltLength'|'chainLinks'|'beltBand'|'couplingEnvelope'|'driveRowProblem'|'isDriveError'|'checkBrep'|'brepMassProperties'|'evaluateSurface'|'surfaceDomain'|'evaluateCadPart'|'outputOf'>;
export const DRIVE8_OWNER:Readonly<{name:'r12c-drive.test.mjs';sha256:string;directRegistrations:8;queuedRegistrations:8}>;
export function assertDrive8Source(source:string):void;
export function rewriteDrive8Owner(source:string,parser:typeof ts):ReturnType<typeof import('./exact-source.mjs').rewriteOwner>;
export function settleDrive8MemoryOwner(options:{owner:Drive8Owner;initialize:()=>unknown;expectedRegistrations:number;sourceGuard:()=>unknown;cleanup:()=>void}):Promise<Drive8Capture>;
export function runOriginalDrive8(options:{repositoryRoot:string;nativeAPI:Drive8NativeAPI;onEvent?:(phase:string,value:unknown)=>unknown}):Promise<Drive8Capture>;

import type * as cad from '@barocss/cad';
import type {SewShellOwner,SewShellCapture,SewShellUnit} from './sew-shell-owner.mjs';
export type SewShellNativeAPI = Pick<typeof cad,'evaluateCadPart'|'reevaluate'|'loadCadPart'|'importStep'|
  'checkBrep'|'faceGeometry'|'massPropertiesOf'|'brepMassProperties'|'brepSurfaceArea'|'exportStep'|'saveCadPart'|'CadPartError'>;
export const SEW_SHELL_UNITS:Readonly<Record<SewShellUnit,{name:string;sha256:string;registrations:number}>>;
export function assertSewShellSource(unit:SewShellUnit,source:string):void;
export function settleSewShellMemoryOwner(options:{owner:SewShellOwner;initialize:()=>unknown;
  expectedRegistrations:number;sourceGuard:()=>unknown;cleanup:()=>void}):Promise<SewShellCapture>;
export function runOriginalSewShell(options:{unit:SewShellUnit;repositoryRoot:string;nativeAPI:SewShellNativeAPI;
  onEvent?:(phase:string,value:unknown)=>unknown}):Promise<SewShellCapture>;

import type * as cad from '@barocss/cad';
import type * as ts from 'typescript';
import type {BandCapture,BandOwner} from './band-owner.mjs';
export type BandSourceCapture=BandCapture;
export type BandNativeAPI=Pick<typeof cad,'evaluateCadPart'|'checkBrep'|'surfaceAreaOf'|'evaluateCurve'|'evaluateSurface'|'outputOf'|'CadPartError'>;
export interface BandInternalAPI {evaluateSurfaceD1:typeof import('../../barocss-cad/src/core/derivatives.js').evaluateSurfaceD1;bandSurface:typeof import('../../barocss-cad/src/features/band-surface.js').bandSurface;BandError:typeof import('../../barocss-cad/src/features/band-surface.js').BandError}
export const BAND_OWNER:{name:string;sha256:string;registrations:19};
export function assertBandSource(source:string):void;
export function rewriteBandOwner(source:string,parser:typeof ts):ReturnType<typeof import('./exact-source.mjs').rewriteOwner>;
export function runOriginalBand(options:{repositoryRoot:string;nativeAPI:BandNativeAPI;internalAPI:BandInternalAPI;onEvent?:(phase:string,value:unknown)=>unknown}):Promise<BandSourceCapture>;
export function settleBandMemoryOwner(options:{owner:BandOwner;initialize:()=>unknown;expectedRegistrations:number;sourceGuard:()=>unknown;cleanup:()=>void}):Promise<BandCapture>;

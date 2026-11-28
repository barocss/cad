import type {CadPartSnapshot} from '@barocss/cad';
import type {PrismaticNativeProof} from './operation-matrix-prismatic.js';
export function verifyFiniteNative(kind:'rib'|'profile-relief'|'blind-drill-hole',snapshot:CadPartSnapshot):PrismaticNativeProof;
export function expectedMass(kind:'rib'|'profile-relief'|'blind-drill-hole'):{volume:number;centroid:number[];formula:string;tipHeight?:number;apexZ?:number};

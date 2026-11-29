import type {SweepCapture} from './sweep-source.mjs';
import type * as projection from '../src/index.js';
type Point=readonly number[];
type Polygon=readonly Point[];
export interface RawFrontDocument {views:readonly {id:string;projection:{right:readonly number[];up:readonly number[]};fills?:readonly {polygons:readonly Polygon[]}[]}[]}

export function assertRawSweepFront(document:RawFrontDocument):{label:string;world:number[];material:boolean;rgb:number[];point:number[]}[];
export function assertSweepPublicImages(capture:SweepCapture,api:Pick<typeof projection,'projectBreps'|'projectFourViews'|'renderSvg'|'renderPng'>,options?:{asset?:(name:string,value:string|Uint8Array)=>void|Promise<void>}):Promise<{nativeCalls:number;projectionCalls:number;renderCalls:number;sourceRepresentation:string;sparseFrontWitnesses:boolean;wholeImageQualified:false;generalPhysicalQualified:false;exactTorusClaim:false}>;

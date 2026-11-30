import type {Mesh4Capture,Mesh4Group} from './mesh4-owner.mjs';
import type * as projection from '../src/index.js';
export function mesh4SceneItems(group:Mesh4Group):projection.ProjectionItem[];
export interface Mesh4Render {layout:string;format:string;outcome:string;value?:string|Uint8Array;validated:boolean;
 sinkReturned?:boolean;reasonPresent?:boolean;reason?:unknown;sinkReasonPresent?:boolean;sinkReason?:unknown}
export interface Mesh4Document {id:string;outcome:string;document?:projection.GeometryProjectionDocument;
 reasonPresent?:boolean;reason?:unknown}
export interface Mesh4Images {
 cases:{group:number;kind:string;result:unknown;items?:projection.ProjectionItem[];documents:Mesh4Document[];renders:Mesh4Render[]}[];
 errors:{stage:string;reasonPresent:true;reason:unknown;group?:number;id?:string;layout?:string;format?:string}[];
 groupsObserved:number;projectionAttempts:number;projectionReturns:number;projectionValidated:number;
 renderAttempts:number;renderReturns:number;renderValidated:number;assetAttempts:number;assetReturns:number;
 emptyGroups:number;directBrepGroups:number;meshGroups:number;
 wholeImageQualified:false;generalPhysicalQualified:false;sparseCIImplemented:false;
}
export function assertMesh4PublicImages(capture:Mesh4Capture,
 api:Pick<typeof projection,'projectGeometry'|'projectGeometryFourViews'|'renderSvg'|'renderPng'>,
 options?:{document?:(group:number,id:string,value:projection.GeometryProjectionDocument)=>unknown;
 asset?:(group:number,name:string,value:string|Uint8Array)=>unknown}):Promise<Mesh4Images>;

import type {Subd14Capture,Subd14Group} from './subd14-owner.mjs';
import type * as projection from '../src/index.js';
export function subd14SceneItems(group:Subd14Group):projection.ProjectionItem[];
export interface Subd14Render {
  layout:string;format:string;outcome:string;value?:string|Uint8Array;validated:boolean;sinkReturned?:boolean;
  reasonPresent?:boolean;reason?:unknown;sinkReasonPresent?:boolean;sinkReason?:unknown;
}
export interface Subd14Document {
  id:string;outcome:string;document?:projection.GeometryProjectionDocument;reasonPresent?:boolean;reason?:unknown;
}
export interface Subd14Images {
  cases:{group:number;kind:string;result:unknown;items?:projection.ProjectionItem[];
    documents:Subd14Document[];renders:Subd14Render[]}[];
  errors:{stage:string;reasonPresent:true;reason:unknown;group?:number;id?:string;layout?:string;format?:string}[];
  groupsObserved:number;projectionAttempts:number;projectionReturns:number;projectionValidated:number;
  renderAttempts:number;renderReturns:number;renderValidated:number;assetAttempts:number;assetReturns:number;
  emptyGroups:number;directBrepGroups:number;
  wholeImageQualified:false;generalPhysicalQualified:false;sparseCIImplemented:false;
}
export function assertSubd14PublicImages(capture:Subd14Capture,
  api:Pick<typeof projection,'projectGeometry'|'projectGeometryFourViews'|'renderSvg'|'renderPng'>,
  options?:{document?:(group:number,id:string,value:projection.GeometryProjectionDocument)=>unknown;
    asset?:(group:number,name:string,value:string|Uint8Array)=>unknown}):Promise<Subd14Images>;

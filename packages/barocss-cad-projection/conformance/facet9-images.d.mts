import type {Facet9Capture,Facet9Group} from './facet9-owner.mjs';
import type * as projection from '../src/index.js';
export function facet9SceneItems(group:Facet9Group):projection.ProjectionItem[];
export interface Facet9Render {
  layout:string;format:string;outcome:string;value?:string|Uint8Array;validated:boolean;sinkReturned?:boolean;
  reasonPresent?:boolean;reason?:unknown;sinkReasonPresent?:boolean;sinkReason?:unknown;
}
export interface Facet9Document {
  id:string;outcome:string;document?:projection.GeometryProjectionDocument;reasonPresent?:boolean;reason?:unknown;
}
export interface Facet9Images {
  cases:{group:number;kind:string;result:unknown;items?:projection.ProjectionItem[];
    documents:Facet9Document[];renders:Facet9Render[]}[];
  errors:{stage:string;reasonPresent:true;reason:unknown;group?:number;id?:string;layout?:string;format?:string}[];
  groupsObserved:number;projectionAttempts:number;projectionReturns:number;projectionValidated:number;
  renderAttempts:number;renderReturns:number;renderValidated:number;assetAttempts:number;assetReturns:number;
  emptyGroups:number;directBrepGroups:number;
  wholeImageQualified:false;generalPhysicalQualified:false;sparseCIImplemented:false;
}
export function assertFacet9PublicImages(capture:Facet9Capture,
  api:Pick<typeof projection,'projectGeometry'|'projectGeometryFourViews'|'renderSvg'|'renderPng'>,
  options?:{document?:(group:number,id:string,value:projection.GeometryProjectionDocument)=>unknown;
    asset?:(group:number,name:string,value:string|Uint8Array)=>unknown}):Promise<Facet9Images>;

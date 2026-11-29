import type {SewShellCapture,SewShellGroup,SewShellUnit} from './sew-shell-owner.mjs';
import type * as projection from '../src/index.js';
export function sewShellSceneItems(group:SewShellGroup):projection.ProjectionItem[];
export interface SewShellRender {
  layout:string;format:string;outcome:string;value?:string|Uint8Array;validated:boolean;sinkReturned?:boolean;
  reasonPresent?:boolean;reason?:unknown;sinkReasonPresent?:boolean;sinkReason?:unknown;
}
export interface SewShellDocument {
  id:string;outcome:string;document?:projection.GeometryProjectionDocument;reasonPresent?:boolean;reason?:unknown;
}
export interface SewShellImages {
  cases:{group:number;kind:string;result:unknown;items?:projection.ProjectionItem[];
    documents:SewShellDocument[];renders:SewShellRender[]}[];
  errors:{stage:string;reasonPresent:true;reason:unknown;group?:number;id?:string;layout?:string;format?:string}[];
  groupsObserved:number;projectionAttempts:number;projectionReturns:number;projectionValidated:number;
  renderAttempts:number;renderReturns:number;renderValidated:number;assetAttempts:number;assetReturns:number;
  emptyGroups:number;directBrepGroups:number;
  wholeImageQualified:false;generalPhysicalQualified:false;sparseCIImplemented:false;
}
export function assertSewShellPublicImages(capture:SewShellCapture,
  api:Pick<typeof projection,'projectGeometry'|'projectGeometryFourViews'|'renderSvg'|'renderPng'>,
  options:{unit:SewShellUnit;document?:(group:number,id:string,value:projection.GeometryProjectionDocument)=>unknown;
    asset?:(group:number,name:string,value:string|Uint8Array)=>unknown}):Promise<SewShellImages>;

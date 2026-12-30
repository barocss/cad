import { evaluateOriginalCurveD1State as d1, isUVInAffineRectangle as inRectangle, makeAffinePlaneUVMapper, makeMapAffineParameter, makeCurvePlaneModelAdopter, makeCurveDomainRestrictor, toUVSplitProvenance as uvProvenance } from './own-plane-clip-shared.js';
import { makeDualLabelSnapshot } from '../core/proof-own-helpers.js';
import { isDeepSame as same, makeCheckedDot } from '../core/internal-hygiene.js';
import { CadNumericPolicy, linearToleranceMM, geometryScaleMM } from '../numeric-policy.js';
import { validateCurve, evaluateCurve, evaluateSurface } from '../core/math.js';

import type { CurveParameterSplitProvenance } from '../nurbs/curves/curve-parameter-split.js';
import { validateCurveAffinePlaneIntersection } from './own-multispan-curve-plane.js';
import type { CurveAffinePlaneIntersectionResult, CurvePlanePointEvent } from './own-multispan-curve-plane.js';
import type { CurveAffinePlaneAxes, CurvePlaneD1State } from './own-curve-plane-intersection.js';
import { createHomogeneousBernsteinEquation, solveHomogeneousBernsteinEquation } from './own-homogeneous-bernstein-roots.js';
import type { HomogeneousBernsteinEquation } from './own-homogeneous-bernstein-roots.js';
import { copyCadData } from '../data-copy.js';
import type { Curve, Model, Point } from '../types.js';

import { EXACT_FIELDS_REQUIRED, OWN_RECORD, makeLabelAsciiIdValidator, makeLabelOwnRecordValidator, makeLabelFiniteGuard, makeLabelCheck, type LabelAssert } from '../core/own-data.js';

export type PlaneClipBoundary='u-min'|'u-max'|'v-min'|'v-max';
export interface CurvePlaneCoincidentClipOptions { evaluationId:string;pieceIds:string[];contactIds:string[];spanBindingIds:string[];pieceBindingIds:string[] }
export interface PlaneClipBoundaryContribution {
  spanId:string;boundary:PlaneClipBoundary;parameter:number;normalizedParameter:number;bracket:[number,number];
  normalizedBracket:[number,number];iterations:number;touch:boolean;dimensionlessBoundaryResidual:number;
  spanPointMM:Point;originalPointMM:Point;originalSpanDifferenceMM:number;spanPlaneUV:Point;originalPlaneUV:Point;dimensionlessBindingDifference:number;spanCurveD1:CurvePlaneD1State;
}
export interface PlaneClipContact {
  contactId:string;parameter:number;pointMM:Point;planeUV:Point;finiteDomainAdmitted:boolean;planePointMM:Point|null;
  originalCurveD1:CurvePlaneD1State;supportResidualMM:number;contributions:PlaneClipBoundaryContribution[];
}
export interface PlaneClipSpan {
  spanId:string;domain:[number,number];uvCurve:Curve;coordinateSystem:'uv';
  equations:{boundary:PlaneClipBoundary;equation:HomogeneousBernsteinEquation}[];overlapBoundaries:PlaneClipBoundary[];
  outsideIntervals:[number,number][];
}
export interface PlaneClipEndpointApproximation {
  parameter:number;rootEstimate:number;parameterOffset:number;bracket:[number,number];
  policy:'represented-inward-root-bracket-endpoint';dimensionlessBoundaryResiduals:{boundary:PlaneClipBoundary;residual:number}[];
}
export interface PlaneClipBindingObservation {
  parameter:number;originalPointMM:Point;piecePointMM:Point;planeUV:Point;planePointMM:Point;
  originalPieceDifferenceMM:number;surfaceBindingDifferenceMM:number;originalPlaneUV:Point;dimensionlessBindingDifference:number;originalCurveD1:CurvePlaneD1State;pieceCurveD1:CurvePlaneD1State;
}
export interface PlaneClipUVSplitProvenance {
  sourceCurveId:string;parameter:number;firstRefinedKnotIndex:number;refinement:{kind:'knot-insertion'|'direct-copy';insertions:number};
  lower:CurveParameterSplitProvenance['lower'];upper:CurveParameterSplitProvenance['upper'];
  shared:{refinedPoleIndex:number;lowerPoleIndex:number;upperPoleIndex:number;pointUV:Point;weight:number};
}
export interface PlaneClipPiece {
  pieceId:string;spanId:string;domain:[number,number];curve:Curve;uvCurve:Curve;coordinateSystem:'uv';
  bindings:PlaneClipBindingObservation[];endpointApproximations:[PlaneClipEndpointApproximation|null,PlaneClipEndpointApproximation|null];
  provenance:{xyz:CurveParameterSplitProvenance[];uv:PlaneClipUVSplitProvenance[]};
  overlapBoundaries:PlaneClipBoundary[];source:string;sourceVersion:0;model:Model;
}
export interface CurvePlaneCoincidentClipReport {
  family:'own-coincident-curve-finite-affine-plane-clip';kind:CurvePlaneCoincidentClipResult['kind'];evaluationId:string;
  originalCurveId:string;planeId:string;parentEvaluationId:string;coincidentSpanCount:number;pieceCount:number;contactCount:number;
  boundaryContributionCount:number;isolatedContactIds:string[];referencedEventIds:string[];outsideIntervalCount:number;
  authority:'original-complete-curve-coefficients';geometricValidity:'not-certified';topologyCertified:false;solid:false;
  numericPolicy:{parameterWidthTarget:1e-12;maximumRootSteps:64;pointBindingComparisonMM:number;exactParameterDedupOnly:true;
    intervalClassification:'all-native-boundary-roots-and-original-midpoint';uvBindingUnits:'dimensionless-not-mm-source';uvNumericBounds:'inherited-native-curve-coefficient-split-bounds'};
  limits:{maximumPieces:32;maximumBoundaryContributions:64;maximumSpans:8;maximumTemporaryPoles:16;snapshotValues:131072;snapshotDepth:24;resultRecordFields:32};
}
export interface CurvePlaneCoincidentClipResult {
  kind:'pieces'|'finite-disjoint'|'isolated-contacts'|'overlap-boundary'|'mixed'|'no-coincident-spans';
  parent:CurveAffinePlaneIntersectionResult;options:CurvePlaneCoincidentClipOptions;source:string;sourceVersion:0;model:Model;
  spans:PlaneClipSpan[];contacts:PlaneClipContact[];pieces:PlaneClipPiece[];referencedEvents:CurvePlanePointEvent[];report:CurvePlaneCoincidentClipReport;
}
const LABEL='Own coincident Curve-plane interval clip',UV_TOL=CadNumericPolicy.uvBindingTolerance,WIDTH=1e-12;
const check: LabelAssert = makeLabelCheck(LABEL);
const finite = makeLabelFiniteGuard(check, 'finite native homogeneous/Gram arithmetic required');
const snapshot = makeDualLabelSnapshot(check);
const record = makeLabelOwnRecordValidator(check, OWN_RECORD, EXACT_FIELDS_REQUIRED);
const id = makeLabelAsciiIdValidator(check, 'ASCII ID1..48 required');

function delta(a:Point,b:Point):Point{return a.map((x,i)=>finite(x-b[i])) as Point;}
const dot = makeCheckedDot(finite, check);
const mapParameter = makeMapAffineParameter(finite);

const uvOf = makeAffinePlaneUVMapper(delta, dot, finite);

const adopt = makeCurvePlaneModelAdopter(LABEL, check);

const BOUNDARIES:PlaneClipBoundary[]=['u-min','u-max','v-min','v-max'];
function coordinate(boundary:PlaneClipBoundary):0|1{return boundary.startsWith('u')?0:1;}
function limit(boundary:PlaneClipBoundary,axes:CurveAffinePlaneAxes):number {return axes.domains[boundary.startsWith('u')?'u':'v'][boundary.endsWith('min')?0:1];}
function boundaryResidual(uv:Point,boundary:PlaneClipBoundary,axes:CurveAffinePlaneAxes):number{return Math.abs(finite(uv[coordinate(boundary)]-limit(boundary,axes)));}
const restrict = makeCurveDomainRestrictor(check);

/** Clip actual coincident spans; UV coefficients remain dimensionless binding artifacts. */
export function clipCurvePlaneCoincidentIntervals(parentInput:CurveAffinePlaneIntersectionResult,inputOptions:CurvePlaneCoincidentClipOptions):CurvePlaneCoincidentClipResult {
  const parentData=snapshot(parentInput,true),optionData=snapshot(inputOptions),parent=parentData as CurveAffinePlaneIntersectionResult;
  validateCurveAffinePlaneIntersection(parent); // Original640 rebuild checks all coefficients, extraction, sources and events.
  const original=parent.curve,plane=parent.plane,axes=parent.report.planeAxes,coincident=parent.spans.filter(span=>span.intersection.report.coincident.support);
  const tol=linearToleranceMM(geometryScaleMM(original.controlPoints,plane.controlPoints.flat()));
  const o=record(optionData,['evaluationId','pieceIds','contactIds','spanBindingIds','pieceBindingIds']);
  check(Array.isArray(o.pieceIds)&&o.pieceIds.length>=1&&o.pieceIds.length<=32,'1..32 explicit piece IDs required');
  check(Array.isArray(o.contactIds)&&o.contactIds.length>=1&&o.contactIds.length<=64,'1..64 explicit contact IDs required');
  check(Array.isArray(o.spanBindingIds)&&o.spanBindingIds.length===coincident.length,'one explicit UV binding ID per coincident span required');
  check(Array.isArray(o.pieceBindingIds)&&o.pieceBindingIds.length===o.pieceIds.length,'one explicit UV binding ID per piece capacity required');
  const options:CurvePlaneCoincidentClipOptions={evaluationId:id(o.evaluationId),pieceIds:o.pieceIds.map(id),contactIds:o.contactIds.map(id),spanBindingIds:o.spanBindingIds.map(id),pieceBindingIds:o.pieceBindingIds.map(id)};
  const requested=[options.evaluationId,...options.pieceIds,...options.contactIds,...options.spanBindingIds,...options.pieceBindingIds],reserved=new Set<string>();
  const identities=(v:unknown):void=>{if(Array.isArray(v)){v.forEach(identities);return;}if(v!==null&&typeof v==='object')for(const[k,x]of Object.entries(v)){if(typeof x==='string'&&(k==='id'||k==='eventId'||k==='spanId'||k==='evaluationId'||k==='name'||k.endsWith('CurveId')))reserved.add(x);else if(k==='derivedSpanIds'||k==='pointEventIds')(x as string[]).forEach(value=>reserved.add(value));else identities(x);}};
  identities(parent);check(new Set(requested).size===requested.length&&requested.every(value=>!reserved.has(value)),'explicit clip identities collide with each other or parent identities');requested.forEach(value=>reserved.add(value));
  let serial=0;const temporary=():string=>{let value:string;do{check(++serial<=1024,'bounded temporary identity allocation');value='__coincident_clip_tmp_'+serial;}while(reserved.has(value));reserved.add(value);return value;};
  const spans:PlaneClipSpan[]=[],pieces:PlaneClipPiece[]=[],contactGroups:{parameter:number;contributions:PlaneClipBoundaryContribution[]}[]=[];
  let boundaryContributionCount=0;
  for(const [spanIndex,span]of coincident.entries()){
    const uvCurve:Curve={kind:'curve',id:options.spanBindingIds[spanIndex],degree:span.curve.degree,knots:copyCadData(span.curve.knots),controlPoints:span.curve.controlPoints.map(point=>uvOf(point,axes)),weights:copyCadData(span.curve.weights)};
    validateCurve(uvCurve);const domain=span.domain,width=finite(domain[1]-domain[0]),target=Math.min(WIDTH,WIDTH/width);check(target>0&&Number.isFinite(target),'normalized boundary-root target not represented');
    const equations:PlaneClipSpan['equations']=[],overlapBoundaries:PlaneClipBoundary[]=[],roots:PlaneClipBoundaryContribution[]=[];
    for(const boundary of BOUNDARIES){
      const values=uvCurve.controlPoints.map((point,i)=>{const distance=finite(point[coordinate(boundary)]-limit(boundary,axes)),coefficient=finite(distance*uvCurve.weights[i]);check(distance===0||coefficient!==0,'nonzero dimensionless boundary/weight coefficient underflowed to zero');return coefficient;});
      const equation=createHomogeneousBernsteinEquation(values,LABEL);equations.push({boundary,equation});
      if(equation.degree==='zero'){overlapBoundaries.push(boundary);continue;}
      for(const root of solveHomogeneousBernsteinEquation(equation,{parameterWidthTarget:target,label:LABEL})){
        check(++boundaryContributionCount<=64,'boundary contribution capacity exceeded');
        const parameter=mapParameter(domain,root.t),bracket:[number,number]=[mapParameter(domain,root.bracket[0]),mapParameter(domain,root.bracket[1])];
        check(root.t===0||root.t===1||parameter>domain[0]&&parameter<domain[1],'boundary root rounded to a span endpoint');
        check(root.bracket[0]===root.bracket[1]||bracket[0]<bracket[1],'boundary root bracket not represented');check(bracket[1]-bracket[0]<=WIDTH,'original boundary-root bracket unresolved');
        const uv=evaluateCurve(uvCurve,parameter),residual=boundaryResidual(uv,boundary,axes);check(residual<=UV_TOL,'dimensionless boundary-root residual exceeds local policy');
        const spanPointMM=evaluateCurve(span.curve,parameter),originalPointMM=evaluateCurve(original,parameter),originalPlaneUV=uvOf(originalPointMM,axes),originalSpanDifferenceMM=finite(Math.hypot(...delta(originalPointMM,spanPointMM))),dimensionlessBindingDifference=finite(Math.hypot(...delta(originalPlaneUV,uv)));
        check(originalSpanDifferenceMM<=tol&&dimensionlessBindingDifference<=UV_TOL,'actual original/span boundary contact binding exceeds local policy');
        const contribution:PlaneClipBoundaryContribution={spanId:span.spanId,boundary,parameter,normalizedParameter:root.t,bracket,normalizedBracket:root.bracket,iterations:root.iterations,touch:root.touch,dimensionlessBoundaryResidual:residual,spanPointMM,originalPointMM,originalSpanDifferenceMM,spanPlaneUV:uv,originalPlaneUV,dimensionlessBindingDifference,spanCurveD1:d1(span.curve,parameter)};roots.push(contribution);
        let contact=contactGroups.find(item=>item.parameter===parameter);if(!contact){contact={parameter,contributions:[]};contactGroups.push(contact);}contact.contributions.push(contribution);
      }
    }
    const partitions:{parameter:number;contributions:PlaneClipBoundaryContribution[]}[]=[{parameter:domain[0],contributions:[]},{parameter:domain[1],contributions:[]}];
    for(const root of roots){let part=partitions.find(item=>item.parameter===root.parameter);if(!part){part={parameter:root.parameter,contributions:[]};partitions.push(part);}part.contributions.push(root);}
    partitions.sort((a,b)=>a.parameter<b.parameter?-1:a.parameter>b.parameter?1:0);
    for(let i=1;i<partitions.length;i++){
      const left=partitions[i-1],right=partitions[i];check(left.parameter<right.parameter,'distinct boundary partition order unresolved');
      const leftUpper=Math.max(left.parameter,...left.contributions.map(c=>c.bracket[1])),rightLower=Math.min(right.parameter,...right.contributions.map(c=>c.bracket[0]));
      check(leftUpper<rightLower,'different nearby boundary roots/brackets cannot be merged');
    }
    const outsideIntervals:[number,number][]=[],spanRecord:PlaneClipSpan={spanId:span.spanId,domain,uvCurve,coordinateSystem:'uv',equations,overlapBoundaries,outsideIntervals};spans.push(spanRecord);
    for(let i=1;i<partitions.length;i++){
      const left=partitions[i-1],right=partitions[i],mid=finite(left.parameter+finite(right.parameter-left.parameter)/2);check(mid>left.parameter&&mid<right.parameter,'native partition midpoint not represented');
      const originalMid=evaluateCurve(original,mid),midUV=uvOf(originalMid,axes),boundMid=evaluateCurve(uvCurve,mid);
      check(finite(Math.hypot(...delta(midUV,boundMid)))<=UV_TOL,'original/dimensionless UV span binding difference exceeds local policy');
      if(!inRectangle(midUV,axes)){outsideIntervals.push([left.parameter,right.parameter]);continue;}
      const low=left.contributions.length?Math.max(...left.contributions.map(c=>c.bracket[1])):left.parameter;
      const high=right.contributions.length?Math.min(...right.contributions.map(c=>c.bracket[0])):right.parameter;
      check(low<mid&&mid<high,'inward boundary-root endpoints leave no represented accepted interval');
      for(const t of [low,high])check(inRectangle(uvOf(evaluateCurve(original,t),axes),axes)&&inRectangle(evaluateCurve(uvCurve,t),axes),'inward native endpoint is not admitted by the finite Plane domain');
      check(pieces.length<32&&pieces.length<options.pieceIds.length,'explicit piece capacity exceeded');const index=pieces.length,pieceDomain:[number,number]=[low,high];
      const xyz=restrict(span.curve,pieceDomain,options.pieceIds[index],temporary),uv=restrict(uvCurve,pieceDomain,options.pieceBindingIds[index],temporary);
      const approximation=(part:typeof left,t:number):PlaneClipEndpointApproximation|null=>part.contributions.length?{parameter:t,rootEstimate:part.parameter,parameterOffset:finite(t-part.parameter),bracket:[Math.min(...part.contributions.map(c=>c.bracket[0])),Math.max(...part.contributions.map(c=>c.bracket[1]))],policy:'represented-inward-root-bracket-endpoint',dimensionlessBoundaryResiduals:part.contributions.map(c=>({boundary:c.boundary,residual:boundaryResidual(evaluateCurve(uvCurve,t),c.boundary,axes)}))}:null;
      const bindings:PlaneClipBindingObservation[]=[low,mid,high].map(t=>{
        const originalPointMM=evaluateCurve(original,t),piecePointMM=evaluateCurve(xyz.curve,t),planeUV=evaluateCurve(uv.curve,t),originalPlaneUV=uvOf(originalPointMM,axes);
        check(inRectangle(planeUV,axes)&&inRectangle(originalPlaneUV,axes),'actual restricted UV binding outside finite native Plane domain');const planePointMM=evaluateSurface(plane,planeUV[0],planeUV[1]);
        const originalPieceDifferenceMM=finite(Math.hypot(...delta(originalPointMM,piecePointMM))),surfaceBindingDifferenceMM=finite(Math.hypot(...delta(originalPointMM,planePointMM))),dimensionlessBindingDifference=finite(Math.hypot(...delta(originalPlaneUV,planeUV)));
        check(originalPieceDifferenceMM<=tol&&surfaceBindingDifferenceMM<=tol&&dimensionlessBindingDifference<=UV_TOL,'actual original/restricted Curve/Plane UV binding exceeds local policy');
        return{parameter:t,originalPointMM,piecePointMM,planeUV,planePointMM,originalPieceDifferenceMM,surfaceBindingDifferenceMM,originalPlaneUV,dimensionlessBindingDifference,originalCurveD1:d1(original,t),pieceCurveD1:d1(xyz.curve,t)};
      });
      const file=adopt(xyz.curve,plane,temporary());pieces.push({pieceId:xyz.curve.id,spanId:span.spanId,domain:pieceDomain,curve:file.model.objects[0] as Curve,uvCurve:uv.curve,coordinateSystem:'uv',bindings,endpointApproximations:[approximation(left,low),approximation(right,high)],provenance:{xyz:xyz.provenance,uv:uvProvenance(uv.provenance)},overlapBoundaries:copyCadData(overlapBoundaries),...file,sourceVersion:0});
    }
  }
  contactGroups.sort((a,b)=>a.parameter<b.parameter?-1:a.parameter>b.parameter?1:0);check(contactGroups.length<=options.contactIds.length,'explicit contact capacity exceeded');
  const contacts:PlaneClipContact[]=contactGroups.map((group,index)=>{
    const pointMM=evaluateCurve(original,group.parameter),planeUV=uvOf(pointMM,axes),finiteDomainAdmitted=inRectangle(planeUV,axes),planePointMM=finiteDomainAdmitted?evaluateSurface(plane,planeUV[0],planeUV[1]):null;
    if(planePointMM!==null)check(finite(Math.hypot(...delta(pointMM,planePointMM)))<=tol,'actual original contact/Plane binding exceeds local policy');
    const supportResidualMM=Math.abs(dot(axes.unitNormal,delta(pointMM,axes.originMM)));check(supportResidualMM<=tol,'actual original contact support residual exceeds local policy');
    return{contactId:options.contactIds[index],parameter:group.parameter,pointMM,planeUV,finiteDomainAdmitted,planePointMM,originalCurveD1:d1(original,group.parameter),supportResidualMM,contributions:group.contributions};
  });
  const isolatedContactIds=contacts.filter(contact=>contact.finiteDomainAdmitted&&!pieces.some(piece=>contact.contributions.some(c=>c.spanId===piece.spanId)&&contact.parameter>=Math.min(piece.domain[0],...(piece.endpointApproximations[0]?[piece.endpointApproximations[0].rootEstimate]:[]))&&contact.parameter<=Math.max(piece.domain[1],...(piece.endpointApproximations[1]?[piece.endpointApproximations[1].rootEstimate]:[])))).map(contact=>contact.contactId);
  const overlap=pieces.some(piece=>piece.overlapBoundaries.length>0),outsideIntervalCount=spans.reduce((n,span)=>n+span.outsideIntervals.length,0),kind:CurvePlaneCoincidentClipResult['kind']=!coincident.length?'no-coincident-spans':pieces.length?outsideIntervalCount||isolatedContactIds.length?'mixed':overlap?'overlap-boundary':'pieces':isolatedContactIds.length?'isolated-contacts':'finite-disjoint';
  const file=adopt(original,plane,options.evaluationId);
  const result:CurvePlaneCoincidentClipResult=copyCadData({kind,parent,options,...file,sourceVersion:0,spans,contacts,pieces,referencedEvents:parent.events,report:{family:'own-coincident-curve-finite-affine-plane-clip',kind,evaluationId:options.evaluationId,originalCurveId:original.id,planeId:plane.id,parentEvaluationId:parent.options.evaluationId,coincidentSpanCount:spans.length,pieceCount:pieces.length,contactCount:contacts.length,boundaryContributionCount,isolatedContactIds,referencedEventIds:parent.events.map(event=>event.eventId),outsideIntervalCount,authority:'original-complete-curve-coefficients',geometricValidity:'not-certified',topologyCertified:false,solid:false,numericPolicy:{parameterWidthTarget:WIDTH,maximumRootSteps:64,pointBindingComparisonMM:tol,exactParameterDedupOnly:true,intervalClassification:'all-native-boundary-roots-and-original-midpoint',uvBindingUnits:'dimensionless-not-mm-source',uvNumericBounds:'inherited-native-curve-coefficient-split-bounds'},limits:{maximumPieces:32,maximumBoundaryContributions:64,maximumSpans:8,maximumTemporaryPoles:16,snapshotValues:131072,snapshotDepth:24,resultRecordFields:32}}});
  return snapshot(result,true) as CurvePlaneCoincidentClipResult;
}
/** Rebuild the actual parent and every accepted interval/UV/contact/source binding. */
export function validateCurvePlaneCoincidentClip(input:CurvePlaneCoincidentClipResult):CurvePlaneCoincidentClipReport {
  const owned=snapshot(input,true) as CurvePlaneCoincidentClipResult;check(owned!==null&&typeof owned==='object'&&!Array.isArray(owned),'owned coincident clip result required');
  const expected=clipCurvePlaneCoincidentIntervals(owned.parent,owned.options);check(same(owned,expected),'owned parent/interval/UV/root/lineage/source/report mismatch');return copyCadData(expected.report);
}

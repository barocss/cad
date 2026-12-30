import type { SimpleD1State } from '../core/internal-hygiene.js';
import { evaluateOriginalCurveD1State as d1, isUVInAffineRectangle as inRectangle, makeAffinePlaneUVMapper, makeMapAffineParameter, makeCurvePlaneModelAdopter } from './own-plane-clip-shared.js';
import { makeDualLabelSnapshot } from '../core/proof-own-helpers.js';
import { isDeepSame as same, makeCheckedDot } from '../core/internal-hygiene.js';
import { linearToleranceMM, geometryScaleMM } from '../numeric-policy.js';
import { createHomogeneousBernsteinEquation, solveHomogeneousBernsteinEquation } from './own-homogeneous-bernstein-roots.js';
import type { HomogeneousBernsteinEquation, HomogeneousBernsteinRoot } from './own-homogeneous-bernstein-roots.js';
import { validateCurve, validateSurface, curveDomain, surfaceDomain, evaluateCurve, evaluateSurface } from '../core/math.js';
import type { CurveD1Result } from '../core/derivatives.js';
import { copyCadData } from '../data-copy.js';
import type { Curve, Surface, Model, Point } from '../types.js';
import { EXACT_FIELDS_REQUIRED, OWN_RECORD, makeLabelAsciiIdValidator, makeLabelOwnRecordValidator, makeLabelFiniteGuard, makeLabelCheck, type LabelAssert } from '../core/own-data.js';

export interface BezierCurveAffinePlaneIntersectionOptions { evaluationId: string; pointEventIds: string[] }
export interface CurveAffinePlaneAxes {
  originMM: Point; uDirectionMM: Point; vDirectionMM: Point; unitNormal: Point;
  gram: { uu: number; uv: number; vv: number; determinant: number; unsafeThreshold: number };
  domains: { u: [number,number]; v: [number,number] };
}
export type CurvePlaneD1State = SimpleD1State<CurveD1Result>;
export interface BezierCurvePlanePointEvent {
  eventId:string; parameter:number; normalizedParameter:number; bracket:[number,number]; normalizedBracket:[number,number]; iterations:number;
  kind:'crossing'|'touch'|'endpoint'; rootTouch:boolean; pointMM:Point; planeUV:Point; planePointMM:Point|null; residualMM:number;
  classification:'finite-domain-admitted'|'outside-domain'; finiteDomainAdmitted:boolean;
  sideObservations:{parameter:number;signedDistanceMM:number}[]; curveD1:CurvePlaneD1State;
  semantics:'original-curve-point-at-numerical-root-not-projected-or-sewn';
}
export interface BezierCurveAffinePlaneIntersectionReport {
  family:'own-bezier-curve-affine-plane-surface'; kind:BezierCurveAffinePlaneIntersectionResult['kind']; evaluationId:string;
  curveId:string; planeId:string; curveDomain:[number,number]; curveDegree:1|2; planeAxes:CurveAffinePlaneAxes; equation:HomogeneousBernsteinEquation;
  supportEventCount:number; finiteEventCount:number; outsideEventCount:number;
  coincident:{support:boolean;finiteContainment:'control-hull-contained'|'not-proven'|'not-applicable';controlPoleUV:Point[]};
  numericPolicy:{parameterWidthTarget:1e-12;normalizedParameterWidthTarget:number;maximumRootSteps:64;pointBindingComparisonMM:number;
    uvBoundaryPolicy:'original-estimate-and-bracket-domain-agreement-no-clamp';gramPolicy:'64-epsilon-scaled-determinant-refusal';exactParameterDedupOnly:true};
  geometricValidity:'not-certified';topologyCertified:false;solid:false;
  limits:{maximumEvents:4;snapshotValues:4096;snapshotDepth:8;arrayElements:64;recordFields:16;authoredIdCharacters:48};
}
export interface BezierCurveAffinePlaneIntersectionResult {
  kind:'isolated'|'support-disjoint'|'finite-disjoint'|'coincident-support'; curve:Curve; plane:Surface; options:BezierCurveAffinePlaneIntersectionOptions;
  source:string;sourceVersion:0;model:Model;events:BezierCurvePlanePointEvent[];report:BezierCurveAffinePlaneIntersectionReport;
}
const LABEL='Own Bezier Curve-plane intersection',WIDTH=1e-12;
const check: LabelAssert = makeLabelCheck(LABEL);
const finite = makeLabelFiniteGuard(check, 'finite native homogeneous/Gram arithmetic required');
const snapshot = makeDualLabelSnapshot(check);
const record = makeLabelOwnRecordValidator(check, OWN_RECORD, EXACT_FIELDS_REQUIRED);
const id = makeLabelAsciiIdValidator(check, 'ASCII ID1..48 required');

function delta(a:Point,b:Point):Point{return a.map((x,i)=>finite(x-b[i])) as Point;}
const dot = makeCheckedDot(finite, check);
function cross(a:Point,b:Point):Point{return[finite(a[1]*b[2]-a[2]*b[1]),finite(a[2]*b[0]-a[0]*b[2]),finite(a[0]*b[1]-a[1]*b[0])];}
const mapParameter = makeMapAffineParameter(finite);

const uvOf = makeAffinePlaneUVMapper(delta, dot, finite);

const adopt = makeCurvePlaneModelAdopter(LABEL, check);
/** Trusted shared original affine-plane admission and axes; caller snapshots exact fields first. */
export function prepareCurvePlaneAxesTrusted(p:Surface):CurveAffinePlaneAxes {
  check(p.kind==='surface'&&p.degreeU===1&&p.degreeV===1,'original degree1x1 affine Plane Surface required');id(p.id);validateSurface(p);check(p.controlPoints.length===2&&p.controlPoints.every(row=>row.length===2)&&p.weights.every(row=>row.every(w=>Object.is(w,p.weights[0][0]))),'four-pole equal represented-weight original plane required');
  const domains=surfaceDomain(p);check(Number.isFinite(domains.u[1]-domains.u[0])&&domains.u[1]>domains.u[0]&&Number.isFinite(domains.v[1]-domains.v[0])&&domains.v[1]>domains.v[0],'positive represented native Plane parameter spans');const O=p.controlPoints[0][0],A=delta(p.controlPoints[1][0],O),B=delta(p.controlPoints[0][1],O),affine=O.map((x,i)=>finite(finite(x+A[i])+B[i])) as Point;check(p.controlPoints[1][1].every((x,i)=>x===affine[i]),'non-affine bilinear patch unsupported');
  const uu=dot(A,A),vv=dot(B,B),uv=dot(A,B),product=finite(uu*vv),squared=finite(uv*uv),determinant=finite(product-squared),unsafeThreshold=finite(64*Number.EPSILON*(Math.abs(product)+Math.abs(squared))),N=cross(A,B),magnitude=finite(Math.hypot(...N));check(uu>0&&vv>0&&magnitude>0&&determinant>unsafeThreshold,'independent safely represented original plane axes required');const axes:CurveAffinePlaneAxes={originMM:O,uDirectionMM:A,vDirectionMM:B,unitNormal:N.map(x=>finite(x/magnitude)) as Point,gram:{uu,uv,vv,determinant,unsafeThreshold},domains};
  return axes;
}

/** Trusted original homogeneous plane projection; weights and coordinates are never normalized. */
export function curvePlaneCoefficientsTrusted(c:Curve,axes:CurveAffinePlaneAxes):number[] {
  const O=axes.originMM;
  const values=c.controlPoints.map((point,i)=>{const distance=dot(axes.unitNormal,delta(point,O)),coefficient=finite(distance*c.weights[i]);check(distance===0||coefficient!==0,'nonzero native signed-distance/weight coefficient underflowed to zero');return coefficient;});
  return values;
}

/** Trusted shared binding of numerical roots to original native points/UV and unchanged bracket policy. */
export function bindCurvePlaneRootsTrusted(c:Curve,p:Surface,domain:[number,number],axes:CurveAffinePlaneAxes,
  roots:HomogeneousBernsteinRoot[],pointEventIds:string[]):BezierCurvePlanePointEvent[] {
  // CadNumericPolicy: the 1e-7 mm floor, scaled with the geometry beyond the modeling range.
  const tol=linearToleranceMM(geometryScaleMM(c.controlPoints,p.controlPoints.flat()));
  const {domains,originMM:O}=axes;
  const events:BezierCurvePlanePointEvent[]=roots.map((root,index)=>{const parameter=mapParameter(domain,root.t),bracket:[number,number]=[mapParameter(domain,root.bracket[0]),mapParameter(domain,root.bracket[1])];check(root.t===0||root.t===1||parameter>domain[0]&&parameter<domain[1],'interior root cannot round to an original endpoint');check(root.bracket[0]===root.bracket[1]||bracket[0]<bracket[1],'original root bracket is not represented');check(bracket[1]-bracket[0]<=WIDTH,'original-domain root bracket width unresolved');const point=evaluateCurve(c,parameter),planeUV=uvOf(point,axes),signed=dot(axes.unitNormal,delta(point,O)),residualMM=Math.abs(signed);check(residualMM<=tol,'actual original Curve support residual exceeds local policy');
    const samples=[...new Set([bracket[0],parameter,bracket[1]])].map(t=>({parameter:t,point:evaluateCurve(c,t),uv:uvOf(evaluateCurve(c,t),axes)}));const inside=samples.every(sample=>inRectangle(sample.uv,axes)),outside=samples.every(sample=>sample.uv[0]<domains.u[0])||samples.every(sample=>sample.uv[0]>domains.u[1])||samples.every(sample=>sample.uv[1]<domains.v[0])||samples.every(sample=>sample.uv[1]>domains.v[1]);check(inside||outside,'finite UV boundary classification unresolved across original root bracket');const planePointMM=inside?evaluateSurface(p,planeUV[0],planeUV[1]):null;if(planePointMM!==null)check(finite(Math.hypot(...delta(point,planePointMM)))<=tol,'actual original Surface UV binding residual exceeds local policy');
    return{eventId:pointEventIds[index],parameter,normalizedParameter:root.t,bracket,normalizedBracket:root.bracket,iterations:root.iterations,kind:root.t===0||root.t===1?'endpoint':root.touch?'touch':'crossing',rootTouch:root.touch,pointMM:point,planeUV,planePointMM,residualMM,classification:inside?'finite-domain-admitted':'outside-domain',finiteDomainAdmitted:inside,sideObservations:samples.map(sample=>({parameter:sample.parameter,signedDistanceMM:dot(axes.unitNormal,delta(sample.point,O))})),curveD1:d1(c,parameter),semantics:'original-curve-point-at-numerical-root-not-projected-or-sewn'};});
  for(let i=1;i<events.length;i++)check(events[i-1].parameter<events[i].parameter&&events[i-1].bracket[1]<events[i].bracket[0],'distinct close native roots/order must not be merged');
  return events;
}

/** Trusted shared support/finite-containment classification; no coincident clipping is inferred. */
export function classifyCurvePlaneSupportTrusted(c:Curve,axes:CurveAffinePlaneAxes,coincident:boolean,
  events:BezierCurvePlanePointEvent[]):{controlPoleUV:Point[];contained:boolean;finiteCount:number;kind:BezierCurveAffinePlaneIntersectionResult['kind']} {
  const controlPoleUV=c.controlPoints.map(point=>uvOf(point,axes)),contained=coincident&&controlPoleUV.every(point=>inRectangle(point,axes)),finiteCount=events.filter(e=>e.finiteDomainAdmitted).length,kind=coincident?'coincident-support':events.length===0?'support-disjoint':finiteCount?'isolated':'finite-disjoint';
  return{controlPoleUV,contained,finiteCount,kind};
}

/** Own homogeneous support roots; original Curve points are never projected/clamped. */
export function intersectBezierCurveWithAffinePlaneSurface(curveInput:Curve,planeInput:Surface,inputOptions:BezierCurveAffinePlaneIntersectionOptions):BezierCurveAffinePlaneIntersectionResult {
  const curveData=snapshot(curveInput),planeData=snapshot(planeInput),optionData=snapshot(inputOptions),c=record(curveData,['kind','id','degree','knots','controlPoints','weights']) as unknown as Curve,p=record(planeData,['kind','id','degreeU','degreeV','knotsU','knotsV','controlPoints','weights']) as unknown as Surface;
  check(c.kind==='curve'&&(c.degree===1||c.degree===2),'original degree1/2 Curve required');id(c.id);validateCurve(c);check(c.controlPoints.length===c.degree+1&&c.knots.length===2*(c.degree+1),'original single clamped Bezier span required');const domain=curveDomain(c),span=finite(domain[1]-domain[0]);check(span>0,'positive represented original Curve span');
  const axes=prepareCurvePlaneAxesTrusted(p);
  const opts=record(optionData,['evaluationId','pointEventIds']);const evaluationId=id(opts.evaluationId);check(Array.isArray(opts.pointEventIds)&&opts.pointEventIds.length>=1&&opts.pointEventIds.length<=4,'1..4 explicit point-event IDs required');const pointEventIds=opts.pointEventIds.map(id);check(new Set([c.id,p.id,evaluationId,...pointEventIds]).size===3+pointEventIds.length,'original/evaluation/event identities must be distinct');const options:BezierCurveAffinePlaneIntersectionOptions={evaluationId,pointEventIds};
  const values=curvePlaneCoefficientsTrusted(c,axes),equation=createHomogeneousBernsteinEquation(values,LABEL),normalizedTarget=Math.min(WIDTH,WIDTH/span);check(Number.isFinite(normalizedTarget)&&normalizedTarget>0,'normalized root target not representable');const roots=solveHomogeneousBernsteinEquation(equation,{parameterWidthTarget:normalizedTarget,label:LABEL});check(roots.length<=4&&roots.length<=pointEventIds.length,'explicit isolated event capacity exceeded');
  const events=bindCurvePlaneRootsTrusted(c,p,domain,axes,roots,pointEventIds);
  const coincident=equation.degree==='zero',{controlPoleUV,contained,finiteCount,kind}=classifyCurvePlaneSupportTrusted(c,axes,coincident,events),file=adopt(c,p,evaluationId);
  return copyCadData({kind,curve:file.model.objects[0] as Curve,plane:file.model.objects[1] as Surface,options,...file,sourceVersion:0,events,report:{family:'own-bezier-curve-affine-plane-surface',kind,evaluationId,curveId:c.id,planeId:p.id,curveDomain:domain,curveDegree:c.degree,planeAxes:axes,equation,supportEventCount:events.length,finiteEventCount:finiteCount,outsideEventCount:events.length-finiteCount,coincident:{support:coincident,finiteContainment:coincident?contained?'control-hull-contained':'not-proven':'not-applicable',controlPoleUV},numericPolicy:{parameterWidthTarget:WIDTH,normalizedParameterWidthTarget:normalizedTarget,maximumRootSteps:64,pointBindingComparisonMM:linearToleranceMM(geometryScaleMM(c.controlPoints,p.controlPoints.flat())),uvBoundaryPolicy:'original-estimate-and-bracket-domain-agreement-no-clamp',gramPolicy:'64-epsilon-scaled-determinant-refusal',exactParameterDedupOnly:true},geometricValidity:'not-certified',topologyCertified:false,solid:false,limits:{maximumEvents:4,snapshotValues:4096,snapshotDepth:8,arrayElements:64,recordFields:16,authoredIdCharacters:48}}});
}
/** Original geometry/options rebuild; altered event/UV/bracket/source data refuses. */
export function validateBezierCurveAffinePlaneIntersection(input:BezierCurveAffinePlaneIntersectionResult):BezierCurveAffinePlaneIntersectionReport {
  const owned=snapshot(input,true) as BezierCurveAffinePlaneIntersectionResult;check(owned!==null&&typeof owned==='object'&&!Array.isArray(owned),'owned Curve-plane result required');const expected=intersectBezierCurveWithAffinePlaneSurface(owned.curve,owned.plane,owned.options);check(same(owned,expected),'owned original geometry/events/UV/bracket/context/source/report mismatch');return copyCadData(expected.report);
}

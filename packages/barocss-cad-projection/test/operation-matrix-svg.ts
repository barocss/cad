// Independent, DOM-free parser for the actual SVG path syntax. No renderer imports.
import assert from 'node:assert/strict';
type M = number[];
const I = [1,0,0,1,0,0];
const mul = (a:M,b:M):M => [a[0]*b[0]+a[2]*b[1],a[1]*b[0]+a[3]*b[1],a[0]*b[2]+a[2]*b[3],a[1]*b[2]+a[3]*b[3],a[0]*b[4]+a[2]*b[5]+a[4],a[1]*b[4]+a[3]*b[5]+a[5]];
const point = (a:M,p:number[]) => [a[0]*p[0]+a[2]*p[1]+a[4],a[1]*p[0]+a[3]*p[1]+a[5]];
function transform(s='') { let m=I;for(const x of s.matchAll(/(matrix|translate|scale)\(([^)]*)\)/g)){const v=x[2].trim().split(/[ ,]+/).map(Number);m=mul(m,x[1]==='matrix'?v:x[1]==='translate'?[1,0,0,1,v[0],v[1]??0]:[v[0],0,0,v[1]??v[0],0,0]);}return m; }
export interface Arc { edge:string;c:number[];u:number[];v:number[];t:number;d:number }
export const inAngle = (a:number,t:number,d:number,eps=1e-9) => {const p=2*Math.PI,q=((d>=0?a-t:t-a)%p+p)%p;return q<=Math.abs(d)+eps||p-q<=eps;};
export function onArc(a:Arc,p:number[],eps=1e-7) {const x=p[0]-a.c[0],y=p[1]-a.c[1],det=a.u[0]*a.v[1]-a.u[1]*a.v[0];if(Math.abs(det)<1e-14)return false;const co=(x*a.v[1]-y*a.v[0])/det,si=(a.u[0]*y-a.u[1]*x)/det;return Math.abs(Math.hypot(co,si)-1)*Math.max(Math.hypot(...a.u),Math.hypot(...a.v))<=eps&&inAngle(Math.atan2(si,co),a.t,a.d,eps/Math.max(1,Math.hypot(...a.u)));}
export const parsedLines: {edge:string;a:number[];b:number[]}[]=[];
export function parseBlackArcs(svg:string):Arc[] {
 parsedLines.length=0;
 const stack:Array<{m:M;fill:string|undefined;stroke:string|undefined;edge:string}>=[{m:I,fill:undefined,stroke:undefined,edge:''}],arcs:Arc[]=[];
 for(const tag of svg.match(/<[^>]*>/g)??[]) {if(tag.startsWith('</')){if(/^<\/(?:svg|g)>/.test(tag))stack.pop();continue;}
 const kind=/^<([\w:-]+)/.exec(tag)?.[1];if(!kind)continue;const at:Record<string,string>={};for(const a of tag.matchAll(/([\w:-]+)="([^"]*)"/g))at[a[1]]=a[2];const prev=stack.at(-1)!;const state={m:mul(prev.m,transform(at.transform)),fill:at.fill??prev.fill,stroke:at.stroke??prev.stroke,edge:at['data-edge']??prev.edge};
 if(kind==='svg'||kind==='g'){stack.push(state);continue;}if(kind!=='path'||state.stroke!=='#1e2026'||state.fill!=='none')continue;
 const tokens=(at.d??'').match(/[MLAZmlaz]|[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/g)??[];let j=0,p=[0,0];
 while(j<tokens.length){const cmd=tokens[j++];assert.ok(['M','L','A'].includes(cmd),`Unsupported black path command ${cmd}`);if(cmd==='M'||cmd==='L'){const q=[+tokens[j++],+tokens[j++]];if(cmd==='L')parsedLines.push({edge:state.edge,a:point(state.m,p),b:point(state.m,q)});p=q;continue;}
 let rx=Math.abs(+tokens[j++]),ry=Math.abs(+tokens[j++]);const phi=+tokens[j++]*Math.PI/180,large=+tokens[j++],sweep=+tokens[j++],q=[+tokens[j++],+tokens[j++]],c=Math.cos(phi),s=Math.sin(phi),dx=(p[0]-q[0])/2,dy=(p[1]-q[1])/2,x=c*dx+s*dy,y=-s*dx+c*dy;
 assert.ok(rx>0&&ry>0);const lam=x*x/(rx*rx)+y*y/(ry*ry);if(lam>1){rx*=Math.sqrt(lam);ry*=Math.sqrt(lam);}const den=rx*rx*y*y+ry*ry*x*x,k=(large===sweep?-1:1)*Math.sqrt(Math.max(0,(rx*rx*ry*ry-den)/den)),cx=k*rx*y/ry,cy=-k*ry*x/rx,center=[c*cx-s*cy+(p[0]+q[0])/2,s*cx+c*cy+(p[1]+q[1])/2],t=Math.atan2((y-cy)/ry,(x-cx)/rx),end=Math.atan2((-y-cy)/ry,(-x-cx)/rx);let d=end-t;if(sweep&&d<0)d+=2*Math.PI;if(!sweep&&d>0)d-=2*Math.PI;
 const C=point(state.m,center),U=point(state.m,[center[0]+rx*c,center[1]+rx*s]),V=point(state.m,[center[0]-ry*s,center[1]+ry*c]);arcs.push({edge:state.edge,c:C,u:U.map((v,i)=>v-C[i]),v:V.map((v,i)=>v-C[i]),t,d});p=q;
 }
 }
 assert.equal(stack.length,1,'Unbalanced SVG groups');return arcs;
}

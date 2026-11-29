import type * as ts from 'typescript';
export const MESH4_OWNER:{name:string;sha256:string;registrations:4};
export interface Mesh4Change {start:number;end:number;original:string;replacement:string;transformedStart?:number;transformedEnd?:number}
export function assertMesh4Source(source:string):void;
export function adaptMesh4Import(source:string,parser:typeof ts):{body:string;change:Mesh4Change};
export function rewriteMesh4Owner(source:string,parser:typeof ts):{body:string;generated:string;changes:Mesh4Change[];
 inverseWholeSource:string;staticImportReplacements:3;dynamicImportExpressionReplacements:1;registrations:4};

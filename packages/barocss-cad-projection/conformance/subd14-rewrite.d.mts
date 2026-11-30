import type * as ts from 'typescript';
export const SUBD14_OWNER:Readonly<{name:'subd.test.mjs';sha256:string;registrations:14;fixture:string;fixtureSHA256:string;stages:string;stagesSHA256:string}>;
export const SUBD14_PUBLIC:readonly string[];
export function assertSubd14Source(source:string):void;
export interface Subd14Rewrite {body:string;generated:string;inverseWholeSource:string;registrations:14;staticImportReplacements:5;dynamicImportExpressionReplacements:3;sourceURLExpressionReplacements:1;changes:{kind:string;start:number;end:number;original:string;replacement:string;transformedStart:number;transformedEnd:number}[]}
export function rewriteSubd14Owner(source:string,parser:typeof ts):Subd14Rewrite;

import type * as ts from 'typescript';
export const FACET9_OWNER:Readonly<{name:'facet-brep.test.mjs';sha256:string;registrations:9}>;
export const FACET9_CONSTANTS:readonly string[];
export const FACET9_BINDINGS:readonly string[];
export function assertFacet9Source(source:string):void;
export interface Facet9Rewrite {body:string;generated:string;inverseWholeSource:string;registrations:9;constantBindings:string[];changes:{start:number;end:number;original:string;replacement:string;transformedStart:number;transformedEnd:number}[]}
export function rewriteFacet9Owner(source:string,parser:typeof ts):Facet9Rewrite;

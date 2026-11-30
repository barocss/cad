import type * as cad from '@barocss/cad';
import type {Facet9Owner,Facet9Capture} from './facet9-owner.mjs';
export {FACET9_OWNER,assertFacet9Source,rewriteFacet9Owner} from './facet9-rewrite.mjs';
export type Facet9NativeAPI=Pick<typeof cad,'classifyPointInFacets'|'facetBrepFromTriangles'|'facetBrepsFromTriangles'|'facetPieces'|'FACET_PREVIEW_TRIANGLES'|'brepFromTriangles'|'readObj'|'brepMassProperties'|'brepSurfaceArea'|'checkBrep'|'exportStep'|'importStep'|'tessellateBrep'|'transformBrep'|'evaluateCadPart'|'CadPartError'|'FACET_EXPLODE_TRIANGLES'|'isMeshBrepError'|'faceGeometry'|'facetArea'|'outputOf'|'massPropertiesOf'|'checkOutput'|'saveCadPart'|'reevaluate'>;
export function settleFacet9MemoryOwner(options:{owner:Facet9Owner;initialize:()=>unknown;expectedRegistrations:number;sourceGuard:()=>unknown;cleanup:()=>void}):Promise<Facet9Capture>;
export function runOriginalFacet9(options:{repositoryRoot:string;nativeAPI:Facet9NativeAPI;onEvent?:(phase:string,value:unknown)=>unknown}):Promise<Facet9Capture>;

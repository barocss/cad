// Facet-specific static import spans only. The shared default rewrite is unchanged.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {rewriteOwner} from './exact-rewrite.mjs';
export const FACET9_OWNER=Object.freeze({name:'facet-brep.test.mjs',sha256:'0c0049df3a0d1d57f2f515c185e7257c573adb4c9c3b05b9a45add373fbe6f56',registrations:9});
export const FACET9_CONSTANTS=Object.freeze(['FACET_PREVIEW_TRIANGLES','FACET_EXPLODE_TRIANGLES']);
export const FACET9_BINDINGS=Object.freeze(['classifyPointInFacets','facetBrepFromTriangles','facetBrepsFromTriangles','facetPieces','FACET_PREVIEW_TRIANGLES','brepFromTriangles','readObj','brepMassProperties','brepSurfaceArea','checkBrep','exportStep','importStep','tessellateBrep','transformBrep','evaluateCadPart','CadPartError','FACET_EXPLODE_TRIANGLES','isMeshBrepError','faceGeometry','facetArea','outputOf','massPropertiesOf','checkOutput','saveCadPart','reevaluate']);
export function assertFacet9Source(source){
 assert.equal(createHash('sha256').update(source).digest('hex'),FACET9_OWNER.sha256,'Review the whole original Facet9 owner before changing its source pin.');
}
export function rewriteFacet9Owner(source,ts){
 assertFacet9Source(source);
 const ast=ts.createSourceFile('facet-brep.test.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
 assert.equal(ast.parseDiagnostics.length,0);
 const imports=ast.statements.filter(ts.isImportDeclaration);
 assert.equal(imports.length,3);
 assert.deepEqual(imports.map(node=>node.moduleSpecifier.text),['node:test','node:assert/strict','../dist/index.js']);
 const bindings=imports[2].importClause;
 assert.ok(bindings&&!bindings.name&&bindings.namedBindings&&ts.isNamedImports(bindings.namedBindings));
 assert.ok(bindings.namedBindings.elements.every(item=>!item.propertyName));
 assert.deepEqual(bindings.namedBindings.elements.map(item=>item.name.text),FACET9_BINDINGS);
 // The exact whole-source hash also rejects dynamic imports, changed loops, caps, tolerances and helpers.
 const original=rewriteOwner(source,ts);
 assert.equal(original.inverseWholeSource,source);assert.equal(original.registrations,9);assert.equal(original.changes.length,3);
 const changes=original.changes.map(change=>({...change}));
 const cad=changes[2];assert.equal(cad.original,source.slice(imports[2].getStart(ast),imports[2].end));
 for(const name of FACET9_CONSTANTS){
  const old=`assertAPI.equal(typeof nativeAPI.${name},'function');const ${name}=(...args)=>owner.call(${JSON.stringify(name)},nativeAPI.${name},args,"../dist/index.js");`;
  assert.equal(cad.replacement.split(old).length,2,'Expected one complete default constant-wrapper stanza.');
  const replacement=`const ${name}=nativeAPI.${name};assertAPI.equal(typeof ${name},'number');assertAPI.ok(Number.isFinite(${name}));owner.capture.constantBindings.push({name:${JSON.stringify(name)},value:${name}});`;
  cad.replacement=cad.replacement.replace(old,replacement);
 }
 let cursor=0,body='';
 for(const change of changes){body+=source.slice(cursor,change.start);change.transformedStart=body.length;body+=change.replacement;change.transformedEnd=body.length;cursor=change.end;}
 body+=source.slice(cursor);
 let inverse=body;
 for(const change of [...changes].reverse()){
  assert.equal(inverse.slice(change.transformedStart,change.transformedEnd),change.replacement);
  inverse=inverse.slice(0,change.transformedStart)+change.original+inverse.slice(change.transformedEnd);
 }
 assert.equal(inverse,source);
 return{body,changes,inverseWholeSource:inverse,registrations:9,constantBindings:[...FACET9_CONSTANTS],
  generated:'export async function initializeOriginal({owner,assertAPI,nativeAPI,internalAPI}){\n'+body+'\n}\n'};
}

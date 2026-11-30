// AST import replacement only. TypeScript is supplied by the Root caller/parser.
import assert from 'node:assert/strict';
export function rewriteOwner(source,ts,{bandSurface=false,brepTessellate=false}={}){
 assert.equal(typeof bandSurface,'boolean');
 assert.equal(typeof brepTessellate,'boolean');
 const ast=ts.createSourceFile('owner.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);assert.equal(ast.parseDiagnostics.length,0);const changes=[];
 for(const node of ast.statements.filter(ts.isImportDeclaration)){
  const module=node.moduleSpecifier.text,clause=node.importClause;assert.ok(clause);let replacement;
  if(module==='node:assert/strict'){assert.ok(clause.name&&!clause.namedBindings);replacement=`const ${clause.name.text}=assertAPI;`;}
  else if(module==='node:test'){assert.ok(clause.name&&!clause.namedBindings);replacement=`const ${clause.name.text}=owner.test;`;}
  else{
   assert.ok(!clause.name&&clause.namedBindings&&ts.isNamedImports(clause.namedBindings));const internal=module==='../dist/core/derivatives.js'||module==='../dist/brep/brep-bounds.js'||(bandSurface&&module==='../dist/features/band-surface.js')||(brepTessellate&&module==='../dist/brep/brep-tessellate.js');assert.ok(internal||module==='../dist/index.js','Unsupported original dependency must be mapped explicitly.');
   replacement=clause.namedBindings.elements.map(item=>{const imported=(item.propertyName??item.name).text,local=item.name.text,namespace=internal?'internalAPI':'nativeAPI';if(imported==='CadPartError'||(bandSurface&&module==='../dist/features/band-surface.js'&&imported==='BandError'))return`assertAPI.equal(typeof ${namespace}.${imported},'function');const ${local}=${namespace}.${imported};`;return`assertAPI.equal(typeof ${namespace}.${imported},'function');const ${local}=(...args)=>owner.call(${JSON.stringify(imported)},${namespace}.${imported},args,${JSON.stringify(module)});`;}).join('\n');
  }
  changes.push({start:node.getStart(ast),end:node.end,original:source.slice(node.getStart(ast),node.end),replacement});
 }
 let cursor=0,body='';for(const change of changes){body+=source.slice(cursor,change.start);change.transformedStart=body.length;body+=change.replacement;change.transformedEnd=body.length;cursor=change.end;}body+=source.slice(cursor);
 let inverse=body;for(const change of [...changes].reverse()){assert.equal(inverse.slice(change.transformedStart,change.transformedEnd),change.replacement);inverse=inverse.slice(0,change.transformedStart)+change.original+inverse.slice(change.transformedEnd);}assert.equal(inverse,source);
 const registrations=ast.statements.filter(row=>ts.isExpressionStatement(row)&&ts.isCallExpression(row.expression)&&row.expression.expression.getText(ast)==='test').length;
 return{body,changes,inverseWholeSource:inverse,registrations,generated:'export async function initializeOriginal({owner,assertAPI,nativeAPI,internalAPI}){\n'+body+'\n}\n'};
}

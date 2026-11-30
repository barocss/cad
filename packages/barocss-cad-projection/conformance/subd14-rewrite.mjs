// Nine mechanical spans; shared default rewriteOwner remains unchanged.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {rewriteOwner} from './exact-rewrite.mjs';
export const SUBD14_OWNER=Object.freeze({name:'subd.test.mjs',sha256:'5a9fd26d9eba80c121d1fd581877b6e81fa7fa6b03d5cfcc73aa3032639b0ffd',registrations:14,
 fixture:'packages/barocss-cad/conformance/r8/subd-pipe-clamp.json',fixtureSHA256:'d4b6c6bf78ba9c542447e3a7e3dac44e4a3f5248ac6901dce7f70be92660ab34',
 stages:'packages/barocss-cad/scripts/rb/stages.mjs',stagesSHA256:'6146478bea9269303c39fb0876d755daab20d4e8f22647bfc3948e3df4951588'});
export const SUBD14_PUBLIC=Object.freeze(['subdBrep','subdReport','tessellateBrep','evaluateSurfaceD1','SubdError','checkBrep','brepMassProperties','brepSurfaceArea','evaluateCadPart','exportStep','importStep','evaluateSurface','outputOf','checkOutput','massPropertiesOf']);
export function assertSubd14Source(source){assert.equal(createHash('sha256').update(source).digest('hex'),SUBD14_OWNER.sha256);}
export function rewriteSubd14Owner(source,ts){
 assertSubd14Source(source);const ast=ts.createSourceFile('subd.test.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);assert.equal(ast.parseDiagnostics.length,0);
 const imports=ast.statements.filter(ts.isImportDeclaration),tests=ast.statements.filter(n=>ts.isExpressionStatement(n)&&ts.isCallExpression(n.expression)&&n.expression.expression.getText(ast)==='test');
 assert.equal(imports.length,5);assert.equal(tests.length,14);
 assert.deepEqual(imports.map(n=>n.moduleSpecifier.text),['node:test','node:assert/strict','../dist/index.js','../scripts/rb/stages.mjs','../dist/brep/brep-tessellate.js']);
 const expected=[null,null,SUBD14_PUBLIC,['openEdges'],['tessellateBrepWithParameters']],changes=[];
 for(let index=0;index<imports.length;index++){
  const node=imports[index],original=source.slice(node.getStart(ast),node.end);let replacement;
  if(index>=2){const clause=node.importClause;assert.ok(clause&&!clause.name&&clause.namedBindings&&ts.isNamedImports(clause.namedBindings));assert.ok(clause.namedBindings.elements.every(n=>!n.propertyName));assert.deepEqual(clause.namedBindings.elements.map(n=>n.name.text),expected[index]);}
  if(index<3){const rewritten=rewriteOwner(original,ts);assert.equal(rewritten.inverseWholeSource,original);assert.equal(rewritten.changes.length,1);assert.equal(rewritten.registrations,0);replacement=rewritten.changes[0].replacement;
   if(index===2){const old='assertAPI.equal(typeof nativeAPI.SubdError,\'function\');const SubdError=(...args)=>owner.call("SubdError",nativeAPI.SubdError,args,"../dist/index.js");';assert.equal(replacement.split(old).length,2);replacement=replacement.replace(old,"assertAPI.equal(typeof nativeAPI.SubdError,'function');const SubdError=nativeAPI.SubdError;");}
  }else{const name=expected[index][0],space=index===3?'externalAPI':'internalAPI';replacement=`assertAPI.equal(typeof ${space}.${name},'function');const ${name}=(...args)=>owner.call(${JSON.stringify(name)},${space}.${name},args,${JSON.stringify(node.moduleSpecifier.text)});`;}
  changes.push({kind:'static-import',start:node.getStart(ast),end:node.end,original,replacement});
 }
 const dynamic=[],urls=[];
 function visit(node){if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword)dynamic.push(node);if(ts.isPropertyAccessExpression(node)&&ts.isMetaProperty(node.expression))urls.push(node);ts.forEachChild(node,visit);}visit(ast);
 assert.equal(dynamic.length,3);assert.equal(urls.length,1);
 for(let i=0;i<3;i++){
  const node=dynamic[i],specifier=i<2?'../dist/features/subd.js':'node:fs',name=i<2?'buildSubd':'readFileSync';assert.equal(node.arguments.length,1);assert.ok(ts.isStringLiteral(node.arguments[0]));assert.equal(node.arguments[0].text,specifier);assert.ok(ts.isAwaitExpression(node.parent));
  const declaration=node.parent.parent;assert.ok(ts.isVariableDeclaration(declaration)&&declaration.initializer===node.parent&&ts.isObjectBindingPattern(declaration.name));assert.equal(declaration.name.elements.length,1);
  const element=declaration.name.elements[0];assert.ok(ts.isIdentifier(element.name));assert.equal(element.name.text,name);assert.equal(element.propertyName,undefined);assert.equal(element.initializer,undefined);assert.equal(element.dotDotDotToken,undefined);
  const list=declaration.parent;assert.ok(ts.isVariableDeclarationList(list));assert.equal(list.declarations.length,1);const statement=list.parent;assert.ok(ts.isVariableStatement(statement));
  const callback=tests[11+i].expression.arguments[1];assert.ok(ts.isArrowFunction(callback)&&callback.modifiers?.some(n=>n.kind===ts.SyntaxKind.AsyncKeyword));assert.ok(ts.isBlock(callback.body));assert.equal(statement.parent,callback.body);assert.equal(callback.body.statements[0],statement);
  changes.push({kind:'awaited-import-expression',start:node.getStart(ast),end:node.end,original:node.getText(ast),replacement:`owner.importOriginal(${JSON.stringify(specifier)})`});
 }
 const url=urls[0];assert.equal(url.getText(ast),'import.meta.url');const constructor=url.parent;assert.ok(ts.isNewExpression(constructor));assert.equal(constructor.expression.getText(ast),'URL');assert.equal(constructor.arguments.length,2);assert.equal(constructor.arguments[1],url);assert.ok(ts.isStringLiteral(constructor.arguments[0]));assert.equal(constructor.arguments[0].text,'../conformance/r8/subd-pipe-clamp.json');
 const read=constructor.parent;assert.ok(ts.isCallExpression(read));assert.equal(read.expression.getText(ast),'readFileSync');assert.equal(read.arguments.length,2);assert.equal(read.arguments[0],constructor);assert.equal(read.arguments[1].getText(ast),"'utf8'");
 changes.push({kind:'source-url-expression',start:url.getStart(ast),end:url.end,original:url.getText(ast),replacement:'originalModuleURL'});
 changes.sort((a,b)=>a.start-b.start);let body='',cursor=0;
 for(const row of changes){assert.ok(row.start>=cursor);assert.equal(source.slice(row.start,row.end),row.original);body+=source.slice(cursor,row.start);row.transformedStart=body.length;body+=row.replacement;row.transformedEnd=body.length;cursor=row.end;}body+=source.slice(cursor);
 let inverse=body;for(const row of [...changes].reverse()){assert.equal(inverse.slice(row.transformedStart,row.transformedEnd),row.replacement);inverse=inverse.slice(0,row.transformedStart)+row.original+inverse.slice(row.transformedEnd);}assert.equal(inverse,source);
 return{body,changes,inverseWholeSource:inverse,registrations:14,staticImportReplacements:5,dynamicImportExpressionReplacements:3,sourceURLExpressionReplacements:1,
  generated:'export async function initializeOriginal({owner,assertAPI,nativeAPI,internalAPI,externalAPI,originalModuleURL}){\n'+body+'\n}\n'};
}

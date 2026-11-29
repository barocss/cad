// Mechanical AST admission only. Root supplies the installed parser; no original body is evaluated here.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {rewriteOwner} from './exact-rewrite.mjs';
export const MESH4_OWNER={name:'mesh-brep.test.mjs',sha256:'d73bf4523ba91be7faf2e8c6a0412d0933d472801705ebe0d4db0d53a261714b',registrations:4};
export function assertMesh4Source(source){
  assert.equal(createHash('sha256').update(source).digest('hex'),MESH4_OWNER.sha256,
    'Review the complete original Mesh4 owner before changing its source pin.');
}
export function adaptMesh4Import(source,ts){
  const ast=ts.createSourceFile('mesh-brep.test.mjs',source,ts.ScriptTarget.Latest,true,ts.ScriptKind.JS);
  assert.equal(ast.parseDiagnostics.length,0);
  assert.equal(ast.statements.filter(ts.isImportDeclaration).length,3);
  const tests=ast.statements.filter(node=>ts.isExpressionStatement(node)&&ts.isCallExpression(node.expression)&&node.expression.expression.getText(ast)==='test');
  assert.equal(tests.length,4);
  const imports=[];
  function visit(node){
    if(ts.isCallExpression(node)&&node.expression.kind===ts.SyntaxKind.ImportKeyword)imports.push(node);
    ts.forEachChild(node,visit);
  }
  visit(ast);assert.equal(imports.length,1,'Exactly one original dynamic import is admitted.');
  const node=imports[0];assert.equal(node.arguments.length,1);
  assert.ok(ts.isStringLiteral(node.arguments[0]));assert.equal(node.arguments[0].text,'../dist/index.js');
  assert.ok(ts.isAwaitExpression(node.parent));
  const declaration=node.parent.parent;assert.ok(ts.isVariableDeclaration(declaration));
  assert.equal(declaration.initializer,node.parent);assert.ok(ts.isObjectBindingPattern(declaration.name));
  const elements=declaration.name.elements;assert.equal(elements.length,1);
  const element=elements[0];assert.ok(ts.isIdentifier(element.name));assert.equal(element.name.text,'evaluateCadPart');
  assert.equal(element.propertyName,undefined);assert.equal(element.initializer,undefined);assert.equal(element.dotDotDotToken,undefined);
  const list=declaration.parent;assert.ok(ts.isVariableDeclarationList(list));assert.equal(list.declarations.length,1);
  const statement=list.parent;assert.ok(ts.isVariableStatement(statement));
  const test=tests[3].expression;assert.equal(test.arguments.length,2);
  const callback=test.arguments[1];assert.ok(ts.isArrowFunction(callback));
  assert.ok(callback.modifiers?.some(modifier=>modifier.kind===ts.SyntaxKind.AsyncKeyword));
  assert.ok(ts.isBlock(callback.body));assert.equal(statement.parent,callback.body);assert.equal(callback.body.statements[0],statement);
  const start=node.getStart(ast),end=node.end,original=source.slice(start,end);
  assert.equal(original,"import('../dist/index.js')");
  const replacement="owner.importPublic('../dist/index.js')";
  const body=source.slice(0,start)+replacement+source.slice(end);
  assert.equal(body.slice(0,start)+original+body.slice(start+replacement.length),source);
  return{body,change:{start,end,original,replacement}};
}
export function rewriteMesh4Owner(source,ts){
  assertMesh4Source(source);
  const dynamic=adaptMesh4Import(source,ts),rewritten=rewriteOwner(dynamic.body,ts);
  assert.equal(rewritten.registrations,4);assert.equal(rewritten.changes.length,3);
  assert.equal(rewritten.inverseWholeSource,dynamic.body);
  const change=dynamic.change;
  assert.equal(rewritten.inverseWholeSource.slice(0,change.start)+change.original+
    rewritten.inverseWholeSource.slice(change.start+change.replacement.length),source);
  const changes=[...rewritten.changes.map(({start,end,original,replacement})=>({start,end,original,replacement})),change].sort((a,b)=>a.start-b.start);
  // All three static imports precede the single original dynamic span. Compose the exact source offsets.
  assert.ok(changes.slice(0,3).every(row=>row.end<=change.start));
  let body='',cursor=0;
  for(const row of changes){
    assert.equal(source.slice(row.start,row.end),row.original);
    body+=source.slice(cursor,row.start);row.transformedStart=body.length;body+=row.replacement;
    row.transformedEnd=body.length;cursor=row.end;
  }
  body+=source.slice(cursor);assert.equal(body,rewritten.body);
  let inverse=body;
  for(const row of [...changes].reverse()){
    assert.equal(inverse.slice(row.transformedStart,row.transformedEnd),row.replacement);
    inverse=inverse.slice(0,row.transformedStart)+row.original+inverse.slice(row.transformedEnd);
  }
  assert.equal(inverse,source);
  return{body,generated:rewritten.generated,changes,inverseWholeSource:inverse,
    staticImportReplacements:3,dynamicImportExpressionReplacements:1,registrations:4};
}

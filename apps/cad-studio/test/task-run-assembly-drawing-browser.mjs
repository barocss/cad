// #793. Run on desktop with an external, empty evidence directory.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join, relative, resolve, sep } from 'node:path';
import { createFlow, sha256 } from './flow-helper.mjs';
import { taskRunStudioApprovalFlow } from './task-run-studio-approval-flow.mjs';

const paired = process.argv[3] === '--pair';
const output = resolve(process.argv[2]);
assert.ok(relative(resolve(import.meta.dirname, '../../..'), output).startsWith('..' + sep));
const port = createServer().listen(0, '127.0.0.1');
await once(port, 'listening');
process.env.CAD_STUDIO_CHAT_PORT = String(port.address().port);
await new Promise(done => port.close(done));

const f = await createFlow({
  name: 'task-run-assembly-drawing', envFrozen: 'ASSEMBLY_DRAWING_TASK_FROZEN', output, studioOriginOnly: true,
  qualification: 'One Studio-controlled integration through native Save, fresh Open, a second height edit and assembly SVG',
  initialFiles: ['apps/cad-studio/test/task-run-assembly-drawing-browser.mjs', 'apps/cad-studio/test/task-run-studio-approval-flow.mjs',
    'apps/cad-studio/server/taskRun/host.ts', 'packages/barocss-cad-model/src/team/taskExecution.ts', 'packages/barocss-cad-model/src/io/svg.ts'],
  inspectorSource: `
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fixtureDoc } from './test/task-run-fixture';
import { defaultDrawing, readDrawing } from '@barocss/cad-model/drawing/types';
import { checkSpec } from '@barocss/cad-model/chat/spec';
import { evaluatePart } from '@barocss/cad-model/engine/evaluate';
import { toPartDocument } from '@barocss/cad-model/engine/part';
import { evaluateCadPart, checkOutput, massPropertiesOf } from '@barocss/cad';
import { digestOf } from '@barocss/cad-model/util/digest';
import { inspectLocalHeightPlan } from '@barocss/cad-model/team/localHeightPlan';
import { encodeStudioFile, readStudioFile } from '@barocss/cad-model/engine/container';
import { readCandidateReview } from './src/files/taskCandidateReview';
import { encodeTaskRunHandoff } from './src/files/taskRunHandoff';
let document = JSON.parse(readFileSync(process.argv[2], 'utf8'));
if (process.argv[3]) {
  const candidate = readCandidateReview(readFileSync(JSON.parse(process.argv[3]), 'utf8'), document);
  assert.ok(!('error' in candidate), JSON.stringify(candidate.error));
  document = candidate.doc;
}
if (document.instances) {
  const facts = [];
  for (const {id, doc} of document.instances) {
    const {outputs} = evaluateCadPart(toPartDocument(doc));
    assert.equal(outputs.length, 1);
    const [body] = outputs;
    assert.ok(checkOutput(body).valid);
    const {volume, centroid} = massPropertiesOf(body);
    const evaluate = async part => evaluatePart(part, 1);
    const result = await evaluate(doc);
    assert.ok(result.ok);
    const {outcomes} = await checkSpec(doc, result.bodies, evaluate);
    facts.push({id, volume, centroid, vertices: body.brep.vertices.map(v => v.point), heightCheck: outcomes.get('height')});
  }
  console.log(JSON.stringify(facts));
} else {
  let doc = fixtureDoc();
  const [riser, gauge] = doc.instances;
  riser.name = 'Mounting riser'; riser.doc.nodes[0].max = [28,14];
  gauge.name = 'Gauge block';
  doc.brief.purpose = {value:'Set the riser height against a separate gauge block', basis:'stated',
    source:'Review both available height changes and integrate only the mounting riser.'};
  riser.doc.requirements[0].source = 'Set the mounting riser height to 6 mm in its local Z frame.';
  gauge.doc.requirements[0].source = 'Set the gauge block height to 4 mm in its local Z frame.';
  doc.drawing = readDrawing({...defaultDrawing(), scope: {kind:'assembly'}, scale:1, title:'Riser and gauge block'});
  const read = await readStudioFile(encodeStudioFile(doc));
  assert.ok(!('error' in read));
  doc = read.doc;
  const occurrences = [riser.id,gauge.id];
  const plan = inspectLocalHeightPlan(doc, occurrences, { projectId:'studio', documentId:'working-model' });
  assert.ok(!('error' in plan) && plan.issues.length === 0);
  const native = Buffer.from(encodeStudioFile(doc));
  const bytes = await encodeTaskRunHandoff({occurrences, targets:plan.targets, revision:digestOf(doc)}, native);
  console.log(JSON.stringify({doc, targets:plan.targets, native:native.toString('base64'), handoff:Buffer.from(bytes).toString('base64')}));
}`,
  oracleSource: `import json, sys, math, xml.etree.ElementTree as ET
d = json.load(sys.stdin)
height = d['height']
gauge = d.get('gauge',3)
def close(a,b):
    assert math.isclose(a,b,abs_tol=1e-8,rel_tol=0), (a,b)
for fact, (part,w,length,h) in zip(d['facts'], [('p1',28,14,height),('p2',12,8,gauge)], strict=True):
    assert fact['id'] == part
    close(fact['volume'], w*length*h)
    close(fact['heightCheck']['measured'],h)
    target = 6 if part == 'p1' else 4
    assert fact['heightCheck']['status'] == ('pass' if h == target else 'fail')
    for a,b in zip(fact['centroid'], [w/2,length/2,h/2], strict=True): close(a,b)
    expected = sorted((x,y,z) for x in [0,w] for y in [0,length] for z in [0,h])
    for p,q in zip(sorted(fact['vertices']),expected,strict=True):
        for a,b in zip(p,q,strict=True): close(a,b)
if 'svg' not in d:
    print(json.dumps({'status':'PASS','volumesMm3':[392*height,96*gauge]}))
    sys.exit(0)
ns={'s':'http://www.w3.org/2000/svg'}
root=ET.fromstring(d['svg'])
front,=root.findall(".//s:g[@class='view'][@data-view='front']",ns)
lines=front.findall('s:line',ns)
points=[(float(l.attrib['x'+i]),float(l.attrib['y'+i])) for l in lines for i in ['1','2']]
left=min(x for x,y in points)
bottom=max(y for x,y in points)
def pt(l,i):
    return (round(float(l.attrib['x'+i])-left,4),round(bottom-float(l.attrib['y'+i]),4))
edges={tuple(sorted((pt(l,'1'),pt(l,'2')))) for l in lines}
want=set()
for x,w,h in [(0,28,height),(45,12,gauge)]:
    corners=[(x,0),(x+w,0),(x+w,h),(x,h)]
    want.update(tuple(sorted((corners[i-1],corners[i]))) for i in range(4))
assert edges==want, (edges,want)
print(json.dumps({'status':'PASS','frontEdges':len(edges),'riserMm':height,'volumesMm3':[28*14*height,96*gauge]}))
`,
});

const button = name => f.page.getByRole('button', { name, exact: true });
const openFile = (name, buffer) => f.page.getByLabel('Model file', { exact: true }).setInputFiles({name, mimeType:'application/octet-stream', buffer});

async function readStage(label, doc, height, gauge = 3) {
  f.phase = label;
  await f.same(doc);
  const placed = await f.page.waitForFunction(h => {
    const rows = window.__studioInstanceBounds?.();
    return rows?.length === 2 && rows.find(row => row.id === 'p1')?.max[2] === h && rows;
  }, height);
  const rows = await placed.jsonValue();
  assert.deepEqual(rows.map(({id,min,max}) => ({id,min,max})), [
    {id:'p1',min:[0,0,0],max:[28,14,height]}, {id:'p2',min:[45,0,0],max:[57,8,gauge]},
  ]);
  const stageStart = performance.now();
  const facts = await f.inspect(label + '-native', doc);
  await button('Draw').click();
  await f.page.getByRole('tab', {name:'Export',exact:true}).click();
  const [download] = await Promise.all([f.page.waitForEvent('download'), button('Export SVG').click()]);
  const file = join(output, label + '.svg');
  await download.saveAs(file);
  const svg = await readFile(file, 'utf8');
  await f.runOracle({height, gauge, facts, svg}, label);
  await f.snapshot(label + '-drawing');
  await button('Design').click();
  f.report.observations.push({stage:label, nativeAndDrawingMs:performance.now() - stageStart, svgSHA256:sha256(svg)});
}

await f.run(async () => {
  const started = performance.now();
  const origin = new URL(f.server.resolvedUrls.local[0]).origin;
  const chat = spawn(process.execPath, [join(f.app, 'scripts/chat-server.mjs')], {
    cwd: f.app, env: {...process.env, CAD_STUDIO_CHAT_ORIGINS:origin, CAD_STUDIO_CLAUDE:'/usr/bin/false',
      CAD_STUDIO_TASK_RUN_DIR:join(output,'runs')}, stdio:['ignore','pipe','inherit'],
  });
  const closed = once(chat, 'close');
  try {
    const [banner] = await Promise.race([once(chat.stdout,'data'), closed]);
    assert.match(String(banner), /chat server on/);
    const {doc:source, handoff, native:baseline} = await f.inspect('source', {});
    const bytes = Buffer.from(handoff,'base64'), saved = Buffer.from(baseline,'base64');
    await writeFile(join(output,'source.bcad'),saved);
    await f.newPage();
    await openFile('riser.bcad',saved);
    await readStage('baseline',source,5);

    f.phase = 'Start the pinned local plan and review both candidates';
    const dispatchStart = performance.now();
    const response = await f.page.request.post(origin+'/api/chat/task-runs/start', {
      headers:{origin,'content-type':'application/octet-stream','x-barocss-task-run':'start'}, data:bytes,
    });
    assert.equal(response.status(),200,await response.text());
    const launch = await response.json();
    f.report.observations.push({localStartAndWorkersMs:performance.now() - dispatchStart});
    const ledger = join(launch.directory,'run.json');
    const originalLedger = await readFile(ledger);
    const initial = JSON.parse(originalLedger).record;
    await writeFile(join(output, 'held-run.json'), originalLedger);
    assert.equal(initial.accepted.sha256,sha256(saved));
    assert.deepEqual(initial.commits,[]);
    if (paired) {
      assert.equal(initial.accepted.sha256,'2cf39456304a4fa0f93cf315a4e0d710c912a1cf8583e80d1f1bac05b9882c3c');
      assert.equal(initial.state.specRevision,'70a6cc5a0dfea3083ba080088e3f7948d8a7a4503d90076672a63c98c7ac5b81');
    }
    assert.deepEqual(initial.state.tasks.map(task => task.candidate.geometry.volumeMm3),[2352,384]);
    for (const task of launch.tasks) {
      assert.equal(task.phase, 'awaiting-decision');
      const request = {runKey:launch.runKey, runId:launch.runId, baselineDigest:launch.baselineDigest,
        taskId:task.id, ...task.review};
      const reviewed = await f.page.request.post(origin + '/api/chat/task-runs/review', {
        headers:{origin,'x-barocss-task-run':'review'}, data:request,
      });
      assert.equal(reviewed.status(), 200, await reviewed.text());
      const {review} = await reviewed.json();
      const {receipt} = JSON.parse(review);
      assert.equal(receipt.submission.specRevision, initial.state.specRevision);
      assert.equal(receipt.baseline.sha256, sha256(saved));
      assert.equal(receipt.candidateDigest, task.review.candidateDigest);
      assert.deepEqual(receipt.scope, {occurrence:task.id, feature:'n1', field:'height'});
      const reviewFile = join(output, task.id + '.bcad-candidate');
      await writeFile(reviewFile, review);
      const facts = await f.inspect('candidate-' + task.id, source, reviewFile);
      await f.runOracle({facts, height:task.id === 'p1' ? 6 : 5, gauge:task.id === 'p2' ? 4 : 3}, 'candidate-' + task.id);
    }
    assert.deepEqual(await readFile(ledger), originalLedger);
    await openFile('riser.bcad-task',bytes);
    const row = f.page.getByRole('region',{name:'Reopened task run',exact:true});
    if (paired) {
      await row.getByRole('button', {name:'Review both candidates'}).click();
      const review = f.page.getByRole('region', {name:'Worker candidate review'});
      for (const line of ['Task p1 · p1/n1', 'Height · 5 mm → 6 mm', 'Task p2 · p2/n1', 'Height · 3 mm → 4 mm'])
        await review.getByText(line, {exact:true}).waitFor();
      await f.same(source);
      assert.deepEqual(await readFile(ledger),originalLedger);
      await f.snapshot('joint-review');
      const [response] = await Promise.all([f.page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/approve')),
        review.getByRole('button', {name:'Approve both candidates'}).click()]);
      assert.equal(response.status(),200,await response.text());
      const status = await response.json();
      assert.deepEqual(status.tasks.map(t => t.phase),['completed','completed']);
      const after = JSON.parse(await readFile(ledger,'utf8')).record;
      assert.equal(after.commits.length,1);
      assert.deepEqual(after.commits[0].pair.map(r => r.candidateDigest),initial.state.tasks.map(t => t.candidate.candidateDigest));
      assert.equal(after.commits[0].from.sha256,sha256(saved));
      await row.getByRole('button',{name:'Open approved checkpoint'}).click();
      await f.page.waitForFunction(() => window.__studioDoc?.instances?.every((p,i) => p.doc.nodes[1].height === [6,4][i]));
    } else await taskRunStudioApprovalFlow({f,row,launch,source,saved,bytes,openFile});
    const accepted = await f.doc();
    const expected = structuredClone(source.instances);
    expected[0].doc.nodes[1].height = 6;
    const gauge = paired ? 4 : 3;
    expected[1].doc.nodes[1].height = gauge;
    assert.deepEqual(accepted.instances,expected);
    assert.deepEqual(accepted.drawing,source.drawing);
    assert.equal(accepted.history.filter(event => event.kind === 'accept').length,1);
    const record = await readFile(ledger);
    await readStage('approved',accepted,6,gauge);
    const native = await f.save('approved-riser');
    assert.equal(sha256(await readFile(native.file)), JSON.parse(record).record.accepted.sha256);
    await f.freshOpen(native.file,accepted,'fresh-approved-assembly');
    await readStage('reopened',accepted,6,gauge);

    f.phase = 'Edit the same driving extrusion in the reopened riser';
    await f.page.locator('.ol.instance').filter({hasText:'Mounting riser'}).click();
    await button('Edit part').click();
    await f.same(accepted.instances[0].doc);
    await f.openFeatureEditor(1,'riser extrusion');
    const distance = f.editor().getByRole('spinbutton',{name:'Distance',exact:true});
    assert.equal(await distance.inputValue(),'6');
    await distance.fill('8');
    await f.editor().getByRole('button',{name:'Apply',exact:true}).click();
    await f.changed(accepted.instances[0].doc);
    await f.closeEditor();
    await f.page.getByRole('status',{name:'Editing a part in place'}).getByRole('button',{name:'Finish'}).click();
    await f.page.waitForFunction(() => window.__studioDoc?.instances?.[0].doc.nodes[1].height === 8);
    const edited = await f.doc();
    expected[0].doc.nodes[1].height = 8;
    assert.deepEqual(edited.instances,expected);
    assert.deepEqual(edited.drawing,source.drawing);
    assert.deepEqual(edited.history,accepted.history);
    await readStage('reedited',edited,8,gauge);
    const finalFile = await f.save('reedited-riser');
    await f.freshOpen(finalFile.file, edited, 'fresh-reedited-assembly');
    assert.deepEqual(await readFile(ledger),record);
    assert.deepEqual(await readFile(join(output,'source.bcad')),saved);
    f.report.observations.push({wallMs:performance.now()-started,baselineSHA256:sha256(saved),
      savedSHA256:sha256(await readFile(native.file)),approval:paired ? 'Desktop automation clicked Approve both candidates once' : 'Desktop test clicked Approve candidate once'});
  } finally {
    chat.kill();
    await closed;
  }
});

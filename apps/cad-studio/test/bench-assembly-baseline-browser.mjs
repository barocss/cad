import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { loadavg, release, totalmem } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createFlow, sha256 } from './flow-helper.mjs';
import { placedBrackets } from './bench/placed-brackets.mjs';

const fixture = placedBrackets(), bytes = Buffer.from(JSON.stringify(fixture));
const input = { name: 'placed-brackets.bcad', mimeType: 'application/json', buffer: bytes };
const count = fixture.instances.length, selected = 'i60', target = [215, 106, 6], witness = [232, 106, 6];
const exec = promisify(execFile), mib = 1024 ** 2;
const output = process.argv[2];
const f = await createFlow({
  name: 'placed-brackets-baseline', output, envFrozen: 'ASSEMBLY_BENCH_FROZEN',
  initialFiles: [import.meta.filename, 'apps/cad-studio/test/bench/placed-brackets.mjs', 'apps/cad-studio/test/bench-browser.mjs',
    'apps/cad-studio/src/viewport/SceneViewport.tsx', 'apps/cad-studio/src/viewport/Viewport.tsx', 'apps/cad-studio/src/assembly/useInstanceGizmo.ts'],
  qualification: 'Measure the fixed 120-bracket desktop fixture and confirm shape, placement, selection and persistence.',
  headless: false, studioOriginOnly: true, navigationTimeoutMs: 120000,
  inspectorSource: `
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { partBreps } from '@barocss/cad-model/engine/evaluate';
import { digestOf } from '@barocss/cad-model/util/digest';
import { brepMassProperties, checkBrep } from '@barocss/cad';
const doc = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const first = doc.instances[0];
assert.equal(doc.instances.length,120);
for (const instance of doc.instances) {
  assert.deepEqual(instance.doc,first.doc);
  assert.deepEqual(instance.part,{id:'bracket',rev:'A'});
}
const [{brep}] = partBreps(first.doc);
assert.equal(checkBrep(brep,{strict:true}).valid,true);
const bounds = ['min','max'].map(which => [0,1,2].map(axis => Math[which](...brep.vertices.map(v=>v.point[axis]))));
assert.deepEqual(bounds,[[0,0,0],[30,12,6]]);
const volume = brepMassProperties(brep,1).volume;
assert.ok(Math.abs(volume-(30*12*6-2*Math.PI*2**2*6))<1e-7);
console.log(JSON.stringify({digest:digestOf(brep),bounds,volume,placements:doc.instances.map(({id,position,rotation})=>({id,position,rotation}))}));
`,
});

// Record frame timestamps that submit WebGPU work. The probe never requests a draw or waits for the GPU.
function installFrameProbe() {
  const raf = window.requestAnimationFrame.bind(window), submit = GPUQueue.prototype.submit;
  let stamp = null, trace = null;
  window.requestAnimationFrame = callback => raf(time => {
    const previous = stamp;
    stamp = time;
    try { callback(time); } finally { stamp = previous; }
  });
  GPUQueue.prototype.submit = function (commands) {
    const result = submit.call(this, commands);
    if (trace) {
      if (stamp === null) trace.outsideFrame++;
      else if (trace.frames.at(-1) !== stamp) trace.frames.push(stamp);
    }
    return result;
  };
  window.__placedBracketTrace = {
    begin: () => { trace = { frames: [], outsideFrame: 0 }; },
    end: () => { const result = trace; trace = null; return result; },
  };
}

const row = () => f.page.locator(`[data-browser-instance-path="${selected}"]`);
const waitFrames = () => f.page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
const view = name => f.page.getByRole('group', { name: 'Views', exact: true }).getByRole('button', { name, exact: true });
const readBounds = () => f.page.evaluate(() => window.__studioInstanceBounds());
const measure = async run => { const start = performance.now(); const data = await run(); return { ms: performance.now() - start, data }; };
const expectedBounds = fixture.instances.map(({id, position}) => ({ id, min: position, max: position.map((v,i)=>v+[30,12,6][i]) }));

async function setupCamera(name) {
  await view(name).click();
  if (await view('Ortho').getAttribute('aria-pressed') !== 'true') await view('Ortho').click();
  await f.page.getByTitle('Frame all (F)', { exact: true }).click();
  return f.page.evaluate(() => new Promise(done => {
    let previous = '', stable = 0;
    function frame() {
      const camera = window.__studioCamera(), state = JSON.stringify(camera);
      stable = state === previous ? stable + 1 : 0;
      previous = state;
      if (stable >= 8) done(camera); else requestAnimationFrame(frame);
    }
    frame();
  }));
}

async function open(file) {
  await f.page.getByLabel('Model file', { exact: true }).setInputFiles(file);
  await f.page.waitForFunction(n => window.__studioFresh && window.__studioDoc?.instances?.length === n
    && window.__studioInstanceBounds?.().length === n && window.__studioBodies?.().massReady, count);
  await waitFrames();
}

async function trace(action) {
  await f.page.evaluate(() => window.__placedBracketTrace.begin());
  const timing = await measure(action);
  const frames = await f.page.evaluate(() => window.__placedBracketTrace.end());
  return { ms: timing.ms, ...frames };
}

async function orbitAndHover(camera) {
  const { x,y,width,height } = await f.page.locator('canvas.vp-canvas').boundingBox();
  const centre = [x + width / 2, y + height / 2];
  await f.page.mouse.move(...centre);
  const orbit = await trace(async () => {
    await f.page.mouse.down({ button: 'right' });
    for (let i=1;i<=60;i++) {
      await f.page.mouse.move(centre[0] + 3*i, centre[1] + i%5);
      await f.page.waitForTimeout(16);
    }
    await f.page.mouse.up({ button: 'right' });
    await waitFrames();
  });
  assert.ok(orbit.frames.length >= 20, 'the drag must submit a sequence of frames');
  assert.notDeepEqual(await f.page.evaluate(()=>window.__studioCamera()), camera);
  const hover = await trace(async () => {
    for (let i=0;i<60;i++) {
      await f.page.mouse.move(centre[0]-280+9*i, centre[1]-40+(i%7)*12);
      await f.page.waitForTimeout(16);
    }
    await waitFrames();
  });
  return { orbit, hover };
}

async function pickAndPlace(before, sample) {
  const pick = await f.page.evaluate(p=>({ xy:window.__studioScreenOf(p), id:window.__studioInstanceAt(p)?.id }), target);
  assert.equal(pick.id,selected);
  // Mount the middle occurrence in the virtual tree before timing the canvas pick.
  if (!await row().count()) {
    await f.page.locator('.left-nav-scroll').evaluate(el => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2; });
    await row().waitFor();
    await waitFrames();
  }
  assert.equal(await row().evaluate(el=>el.classList.contains('sel')),false);
  const pickMS = (await measure(async () => {
    await f.page.mouse.click(...pick.xy);
    await f.page.locator(`[data-browser-instance-path="${selected}"].sel`).waitFor();
    await waitFrames();
  })).ms;
  if (sample===0) await f.snapshot('02-bracket-picked');

  const handle = f.page.locator('[data-gizmo="moveX"]');
  const aim = await handle.evaluate((mark,p)=>{
    const svg = mark.closest('svg').getBoundingClientRect();
    const tips = [...mark.querySelector('polygon').points];
    const start = [svg.left+tips.reduce((n,v)=>n+v.x,0)/tips.length, svg.top+tips.reduce((n,v)=>n+v.y,0)/tips.length];
    const a = window.__studioProject(p), b = window.__studioProject([p[0]+6,p[1],p[2]]);
    return { start, end:[start[0]+b[0]-a[0],start[1]+b[1]-a[1]], onCanvas:document.elementFromPoint(...start)?.matches('canvas.vp-canvas') };
  },target);
  assert.equal(aim.onCanvas,true);
  assert.equal(await f.page.evaluate(p=>window.__studioInstanceAt(p)?.id??null,witness),null);
  await f.page.mouse.move(...aim.start);
  await f.page.locator('[data-gizmo="moveX"][data-active="true"]').waitFor();
  await f.page.mouse.down();
  const preview = await trace(async () => {
    await f.page.mouse.move(...aim.end,{ steps:4 });
    await f.page.locator('[data-gizmo="moveX"][data-dragging="true"]').waitFor();
    await waitFrames();
  });
  assert.ok(preview.frames.length>0);
  assert.deepEqual(await f.doc(),before);
  assert.equal(await f.page.evaluate(p=>window.__studioInstanceAt(p)?.id,witness),selected);
  if (sample===0) await f.snapshot('03-placement-preview');

  const applyMS = (await measure(async () => {
    await f.page.mouse.up();
    await f.page.waitForFunction(id=>window.__studioFresh && window.__studioDoc.instances.find(i=>i.id===id)?.position[0]===206,selected);
    await waitFrames();
  })).ms;
  const accepted = await f.doc();
  const moved = structuredClone(before);
  moved.instances.find(i=>i.id===selected).position[0] = 206;
  assert.deepEqual(accepted,moved);
  const movedBounds = structuredClone(expectedBounds);
  const bounds = movedBounds.find(b=>b.id===selected);
  bounds.min[0]+=6; bounds.max[0]+=6;
  assert.deepEqual(await readBounds(),movedBounds);
  await f.undo(); await f.same(before);
  assert.deepEqual(await readBounds(),expectedBounds);
  return { pickMS, previewMS:preview.ms, applyMS };
}

async function readRss(cdp) {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
  const pids = processInfo.map(p=>p.id);
  const { stdout } = await exec('/bin/ps',['-o','rss=','-p',pids.join(',')]);
  const rss = stdout.trim().split(/\s+/).map(Number);
  assert.ok(rss.length>0 && rss.every(n=>Number.isFinite(n)&&n>0));
  return { rssMiB:rss.reduce((a,b)=>a+b,0)/1024, processes:rss.length };
}

await f.run(async () => {
  const cdp = await f.browser.newBrowserCDPSession();
  const { stdout:hardware } = await exec('/usr/sbin/sysctl',['-n','hw.model','machdep.cpu.brand_string']);
  const results = { node:process.version, chrome:f.browser.version(), hardware:hardware.trim().split('\n'), darwin:release(),
    ramGiB:totalmem()/(1024*mib), viewport:[1440,1000], dpr:1, backend:'webgpu', loadStart:loadavg(),
    fixture:{sha256:sha256(bytes),bytes:bytes.length,placements:count,selected,target}, samples:[] };
  const native = await f.inspect('native-original',fixture);
  const savedPath = join(f.output,'measurements.json');
  let accepted;
  for (let sample=0;sample<5;sample++) {
    f.phase = `sample ${sample+1} fresh context`;
    await f.newPage();
    await f.page.evaluate(installFrameProbe);
    const memory = [];
    let measuring = true;
    const poll = async () => {
      while (measuring) {
        try { memory.push({ atMS:performance.now(), ...await readRss(cdp) }); }
        catch (error) { memory.push({ atMS:performance.now(), error:error.message }); }
        if (measuring) await new Promise(resolve=>setTimeout(resolve,250));
      }
    };
    const nextSample = poll();
    try {
      const coldOpenMS = (await measure(()=>open(input))).ms;
      const current = await f.doc();
      if (accepted) assert.deepEqual(current,accepted); else accepted = current;
      assert.deepEqual(await readBounds(),expectedBounds);
      const camera = await setupCamera('Iso');
      if (sample===0) await f.snapshot('01-placed-brackets');
      f.phase = `sample ${sample+1} orbit and hover`;
      const { orbit, hover } = await orbitAndHover(camera);
      await setupCamera('Top');
      f.phase = `sample ${sample+1} pick and placement`;
      const placement = await pickAndPlace(accepted,sample);
      const saved = await measure(()=>f.save(`brackets-${sample+1}`));
      const savedBytes = await readFile(saved.data.file);
      assert.deepEqual(saved.data.doc,accepted);
      await f.page.getByRole('button',{name:'New part',exact:true}).click();
      await f.page.waitForFunction(()=>!(window.__studioDoc?.instances?.length));
      await f.ready();
      const warmOpenMS = (await measure(()=>open(saved.data.file))).ms;
      await f.same(accepted);
      await f.newPage();
      const freshOpenMS = (await measure(()=>open(saved.data.file))).ms;
      await f.same(accepted);
      assert.deepEqual(await readBounds(),expectedBounds);
      assert.equal(await f.page.evaluate(p=>window.__studioInstanceAt(p)?.id,target),selected);
      if (sample===4) {
        assert.deepEqual(await f.inspect('native-reopened',await f.doc()),native);
        await setupCamera('Iso');
        await f.snapshot('04-assembly-reopened');
      }
      results.samples.push({ sample:sample+1, camera, coldOpenMS, warmOpenMS, saveMS:saved.ms, freshOpenMS, ...placement,
        savedBytes:savedBytes.length, savedDigest:sha256(savedBytes), orbit, hover, memory });
      await writeFile(savedPath, JSON.stringify(results,null,2));
      process.stdout.write(`Sample ${sample+1}/5 verified: ${orbit.frames.length} submitted orbit frames.\n`);
    } finally {
      measuring=false;
      await nextSample;
    }
  }
  await cdp.detach();
  assert.ok(results.samples.every(sample=>sample.memory.some(row=>row.rssMiB>0)));
  results.loadEnd = loadavg();
  await writeFile(savedPath, JSON.stringify(results,null,2));
  f.report.observations.push({ samples:results.samples.length, fixture:results.fixture, nativeDigest:native.digest });
});

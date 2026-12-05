import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { placedBrackets } from './bench/placed-brackets.mjs';

const { chromium } = createRequire(join(process.env.PW_DIR ?? '/Users/user/.cache/barocss-playwright', 'package.json'))('playwright');
const output = process.argv[2];
assert.ok(output, 'Pass a proof output directory');
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: false, args: ['--enable-unsafe-webgpu'] });
const fixture = placedBrackets();
const tilt = Number(process.env.PROBE_TILT ?? 0);
const backend = process.env.PROBE_BACKEND ?? 'webgl2';
const stack = process.env.PROBE_STACK === '1';
assert.ok(!stack || tilt === 0, 'stack fixture is axis-aligned');
const world = ([x,y,z], degrees = tilt) => {
  const a = degrees * Math.PI / 180, c = Math.cos(a), s = Math.sin(a);
  return [200+x, 100+c*y-s*z, s*y+c*z];
};
fixture.instances[60] = { ...fixture.instances[60], rotation: [tilt, 0, 0] };
const page = await browser.newPage({ viewport: { width: 1440, height: 1000 }, deviceScaleFactor: Number(process.env.PROBE_DPR ?? 2) });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
try {
  await page.addInitScript(() => {
    window.probe = [];
    const proto = WebGL2RenderingContext.prototype, original = proto.readPixels;
    proto.readPixels = function(x,y,w,h,fmt,typ,buffer,...rest) {
      const r = original.apply(this,arguments);
      if (window.probeEnabled && w===1 && h===1 && buffer instanceof Uint8Array) window.probe.push({pixel:[x,y],value:Array.from(buffer),backing:[this.canvas.width,this.canvas.height],client:[this.canvas.clientWidth,this.canvas.clientHeight]});
      return r;
    };
    window.addEventListener('pointerup',e=>{
      if (window.probeEnabled && e.target.matches('canvas.vp-canvas')) {
        const r=e.target.getBoundingClientRect();
        window.probe.push({local:[e.clientX-r.x,e.clientY-r.y],rect:[r.x,r.y],dpr:devicePixelRatio});
      }
    },true);
  });
  await page.goto(process.env.STUDIO_URL ?? 'http://127.0.0.1:5199/app/?renderer=webgl2');
  await page.locator('.viewport[data-renderer="' + backend + '"]').waitFor();
  const input = page.getByLabel('Model file', { exact: true });
  await input.setInputFiles({ name: 'placed-brackets.bcad', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(fixture)) });
  await page.waitForFunction(() => window.__studioFresh && window.__studioInstanceBounds?.().length === 120);
  const view = name => page.getByRole('group', { name: 'Views', exact: true }).getByRole('button', { name, exact: true });
  await view('Top').click();
  if (await view('Ortho').getAttribute('aria-pressed') !== 'true') await view('Ortho').click();
  await page.getByTitle('Frame all (F)', { exact: true }).click();
  const canvas = page.locator('canvas.vp-canvas');
  await page.waitForFunction(() => window.__studioCamera().ortho && window.__studioCameraBasis().forward[2] < -0.99999);
  await page.locator('.left-nav-scroll').evaluate(el => { el.scrollTop = (el.scrollHeight - el.clientHeight) / 2; });
  const row = page.locator('button[data-browser-instance-path="i60"]');
  await row.waitFor();
  const frame = () => page.evaluate(() => new Promise(resolve => {
    let n = 0; let prev = '';
    const loop = () => {
      const now = JSON.stringify(window.__studioCamera());
      n = now === prev ? n + 1 : 0; prev = now;
      if (n >= 8) resolve(); else requestAnimationFrame(loop);
    };
    loop();
  }));
  await frame();
  // Find a real integer CSS click inside both native rims but outside the 32-sided entrance polygon.
  // Compute it from the independently authored circle, before reading any renderer pick.
  const findClick = () => page.evaluate(({ top, bottom, dx, dy, backend }) => {
    const a = window.__studioProject(top), b = window.__studioProject(bottom);
    const x = window.__studioProject(dx), y = window.__studioProject(dy);
    const bx = [x[0]-a[0],x[1]-a[1]], by = [y[0]-a[0],y[1]-a[1]];
    const scale = Math.hypot(...bx), d = bx[0]*by[1]-bx[1]*by[0];
    const c = document.querySelector('canvas.vp-canvas'), r = c.getBoundingClientRect();
    const dpr=c.width/c.clientWidth;
    const insideCanvas = (x,y) => document.elementFromPoint(x,y)?.matches('canvas.vp-canvas');
    const normalize = (px,py,c) => [((px-r.x-c[0])*by[1]-(py-r.y-c[1])*by[0])/d,
      (bx[0]*(py-r.y-c[1])-bx[1]*(px-r.x-c[0]))/d];
    const step = Math.PI/16, polygonLimit = 2*Math.cos(step/2);
    for (let px=Math.floor(r.x+a[0]-2*scale);px<=r.x+a[0]+2*scale;px++) {
      for (let py=Math.floor(r.y+a[1]-2*scale);py<=r.y+a[1]+2*scale;py++) {
        const p=normalize(px,py,a), q=normalize(px,py,b);
        const sx=Math.floor((px-r.x)*dpr), sy=Math.floor(c.height-(py-r.y)*dpr);
        const sc=[r.x+(sx+.5)/dpr,r.y+(c.height-sy-.5)/dpr];
        const u=normalize(...sc,a), v=normalize(...sc,b);
        const chord=w=>{ const t=Math.atan2(w[1],w[0]), m=(Math.floor(t/step)+.5)*step;
          return w[0]*Math.cos(m)+w[1]*Math.sin(m); };
        if (backend === 'webgl2' && (Math.hypot(...u)>=1.9999 || Math.hypot(...v)>=1.9999 || chord(u)<=polygonLimit+1e-5)) continue;
        if (Math.hypot(...p)<1.9999 && Math.hypot(...q)<1.9999 &&
          chord(p)>polygonLimit+1e-5 && insideCanvas(px,py))
          return { px,py, at:top.map((value,i)=>value+(dx[i]-value)*p[0]+(dy[i]-value)*p[1]), radii:[Math.hypot(...p),Math.hypot(...q)], sampleRadii:[Math.hypot(...u),Math.hypot(...v)], chord:[chord(p),chord(u)], samplePixel:[sx,sy], dpr };
      }
    }
    return null;
  }, { top:world([6,6,6]), bottom:world([6,6,0]), dx:world([7,6,6]), dy:world([6,7,6]), backend });
  let chosen = null;
  for (let zoom=0;zoom<18 && !chosen;zoom++) {
    chosen = await findClick();
    if (!chosen) {
      const bounds = await canvas.boundingBox();
      const p = await page.evaluate(p => window.__studioProject(p), world([6,6,6]));
      await page.mouse.move(bounds.x+p[0],bounds.y+p[1]);
      await page.mouse.wheel(0,-110);
      await frame();
    }
  }
  assert.ok(chosen,'native circle must have an integer around-rim witness');
  const startTrace = () => page.evaluate(() => { window.probe = []; window.probeEnabled = true; });
  const stopTrace = () => page.evaluate(() => { window.probeEnabled = false; return window.probe; });
  const readSample = async point => {
    await startTrace();
    await page.mouse.click(point.px, point.py);
    const trace = await stopTrace();
    const reads = trace.filter(event => event.pixel);
    if (backend === 'webgl2') assert.ok(reads.some(read => read.pixel[0] === point.samplePixel[0] && read.pixel[1] === point.samplePixel[1]));
    return reads;
  };
  await row.click();
  assert.match(await row.getAttribute('class'), /\bsel\b/);
  const before = await page.evaluate(() => JSON.stringify(window.__studioDoc));
  const frontReads = await readSample(chosen);
  const result = await page.evaluate(point => window.__studioInstanceAt(point), chosen.at);
  if (process.env.BASELINE === '1') {
    console.log(JSON.stringify({ tilt, backend, chosen, frontReads, diagnostic:result, row:await row.getAttribute('class') }));
    assert.ok(frontReads.some(read => read.value.some(v => v !== 0)), 'baseline samples the false front hit');
    assert.match(await row.getAttribute('class'), /\bsel\b/);
    console.log(JSON.stringify({ tilt, backend, chosen, frontReads, incorrectlySelected: 'i60' }));
    await page.screenshot({ path: join(output, 'baseline-front-bracket-retained.png') });
  } else {
    await page.waitForFunction(() => !document.querySelector('button[data-browser-instance-path="i60"]').classList.contains('sel'));
  }
  assert.equal(await page.evaluate(() => JSON.stringify(window.__studioDoc)), before);
  const broad = await page.evaluate(p => window.__studioProject(p), world([15,6,6]));
  const rect = await canvas.boundingBox();
  await page.mouse.click(Math.round(rect.x+broad[0]), Math.round(rect.y+broad[1]));
  await page.waitForFunction(() => document.querySelector('button[data-browser-instance-path="i60"]').classList.contains('sel'));
  console.log(JSON.stringify({ chosen, frontReads, stockControl: 'i60' }));
  if (process.env.BASELINE !== '1') {
    const behind = {
      id:'behind', name:'catch plate', position:[202,100,-4], rotation:[0,0,0], part:{id:'catch',rev:'A'},
      doc:{...fixture.instances[0].doc,nodes:[
        {kind:'sketch',profile:'rectangle',min:[0,0],max:[8,8]},
        {kind:'extrude',sketch:0,height:2},
      ],outputs:{b1:{node:1,side:'solid'}}},
    };
    const middle = { ...fixture.instances[60], id:'middle-bored', name:'second bored plate', position:[200,100,-7] };
    if (stack) behind.position = [202,100,-12];
    const withBehind = {...fixture,instances:[...fixture.instances,...(stack ? [middle] : []),behind]};
    await input.setInputFiles({name:'placed-brackets-with-catch.bcad',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(withBehind))});
    await page.waitForFunction(n => window.__studioFresh && window.__studioInstanceBounds?.().length === n, withBehind.instances.length);
    await view('Top').click();
    await frame();
    let rearClick = await findClick();
    for(let zoom=0;zoom<18 && !rearClick;zoom++) {
      const bounds=await canvas.boundingBox();
      const p=await page.evaluate(p => window.__studioProject(p), world([6,6,6]));
      await page.mouse.move(bounds.x+p[0],bounds.y+p[1]);
      await page.mouse.wheel(0,-110);
      await frame();
      rearClick=await findClick();
    }
    await page.locator('.left-nav-scroll').evaluate(el=>{el.scrollTop=el.scrollHeight;});
    await page.locator('[data-browser-instance-path=behind]').waitFor({timeout:4000});
    assert.ok(rearClick, 'the rear plate fixture must have a real near-rim click');
    const rearRow = page.locator('[data-browser-instance-path=behind]');
    const withRearBefore = await page.evaluate(() => JSON.stringify(window.__studioDoc));
    const rearReads = await readSample(rearClick);
    await page.waitForFunction(() => document.querySelector('[data-browser-instance-path=behind]').classList.contains('sel'));
    assert.match(await rearRow.getAttribute('class'), /\bsel\b/);
    assert.equal(await page.evaluate(() => JSON.stringify(window.__studioDoc)), withRearBefore);
    console.log(JSON.stringify({ rearClick, rearReads, selected: 'behind' }));
    await page.screenshot({ path: join(output, 'rear-plate-picked-through-bore.png') });

    if (stack) {
      // On this left-rim click, moving the middle bracket +0.5 mm makes the ray hit its solid.
      assert.ok(rearClick.at[0] < 205, 'use the left edge of the front bore for the middle-wall control');
      const blocked = { ...withBehind, instances: withBehind.instances.map(it => it.id === middle.id
        ? { ...it, position:[200.5,100,-7] } : it) };
      await input.setInputFiles({name:'placed-brackets-with-middle-wall.bcad',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(blocked))});
      await page.waitForFunction(() => window.__studioFresh && window.__studioDoc.instances?.find(it => it.id==='middle-bored')?.position[0] === 200.5);
      await view('Top').click();
      await frame();
      let wallClick = await findClick();
      for (let zoom=0;zoom<18&&!wallClick;zoom++) {
        const b=await canvas.boundingBox(), p=await page.evaluate(point=>window.__studioProject(point), world([6,6,6]));
        await page.mouse.move(b.x+p[0],b.y+p[1]);
        await page.mouse.wheel(0,-110);
        await frame();
        wallClick=await findClick();
      }
      assert.ok(wallClick && wallClick.at[0]<205.9);
      await page.locator('.left-nav-scroll').evaluate(el=>{el.scrollTop=el.scrollHeight;});
      await page.locator('[data-browser-instance-path=middle-bored]').waitFor();
      await readSample(wallClick);
      await page.waitForFunction(()=>document.querySelector('[data-browser-instance-path=middle-bored]').classList.contains('sel'));
      console.log(JSON.stringify({wallClick, selected:'middle-bored', behindNotSelected:true}));
      await page.screenshot({path:join(output,'middle-stock-stops-selection.png')});
    }
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}

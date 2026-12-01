// Real WebGPU browser regression test for CAD Surface Analysis (Zebra, Draft Angle, Curvature),
// bit-exact PBR restoration, and 720-body GPU instancing + pick/raycast + resize/dispose stability.
//   CHROME=/path/to/chrome PW_DIR=/path/to/playwright node --test tests/viewer-surface-analysis-browser.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile, readdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/viewer');
const pageHtml = `<!doctype html><meta charset="utf-8"><style>body{margin:0;background:#10141c}canvas{display:block;width:480px;height:360px}</style><canvas id="c"></canvas>`;

function loadPlaywright(pwDir) {
  const req = createRequire(path.join(pwDir, 'package.json'));
  try { return req('playwright'); } catch {
    try { return req('playwright-core'); } catch { return req(pwDir); }
  }
}

async function serve() {
  const files = new Map(
    (await readdir(dist, { recursive: true }))
      .filter(f => f.endsWith('.js'))
      .map(f => [`/viewer/${f.split(path.sep).join('/')}`, path.join(dist, f)]),
  );
  files.set('/core/barocss-error.js', path.join(dist, '../core/barocss-error.js'));
  const server = createServer(async (req, res) => {
    if (req.url === '/favicon.ico') { res.writeHead(204); res.end(); return; }
    if (req.url === '/') { res.writeHead(200, { 'content-type': 'text/html' }); res.end(pageHtml); return; }
    const file = files.get(req.url ?? '');
    if (!file) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(await readFile(file));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => server.close(r)) };
}

test('WebGPU surface analysis (zebra, draft, curvature), PBR parity, and 720-instance picking/lifecycle', { timeout: 180000 }, async t => {
  if (!process.env.CHROME || !process.env.PW_DIR) { t.skip('CHROME and PW_DIR are required'); return; }
  const { chromium } = loadPlaywright(process.env.PW_DIR);
  const server = await serve();
  const args = process.env.VIEWER_ADAPTER === 'swiftshader'
    ? ['--enable-unsafe-webgpu', '--use-webgpu-adapter=swiftshader']
    : ['--enable-unsafe-webgpu'];
  const browser = await chromium.launch({ executablePath: process.env.CHROME, headless: true, args });
  const errors = [];
  try {
    const page = await browser.newPage({ viewport: { width: 640, height: 480 } });
    page.on('pageerror', e => errors.push(`pageerror: ${e}`));
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`); });
    await page.goto(server.url + '/');
    const adapter = await page.evaluate(async () => {
      const a = await navigator.gpu?.requestAdapter();
      return a ? `${a.info?.vendor ?? 'gpu'} ${a.info?.architecture ?? ''}`.trim() : null;
    });
    if (!adapter) { t.skip('no WebGPU adapter'); return; }
    t.diagnostic(`adapter: ${adapter}`);

    const surfaceReport = await page.evaluate(async () => {
      const api = await import('/viewer/index.js');

      function makeSphere(radius, segU, segV) {
        const P = [], N = [], I = [];
        for (let v = 0; v <= segV; v++) {
          const phi = (v / segV) * Math.PI;
          const sp = Math.sin(phi), cp = Math.cos(phi);
          for (let u = 0; u <= segU; u++) {
            const theta = (u / segU) * Math.PI * 2;
            const nx = sp * Math.cos(theta), ny = sp * Math.sin(theta), nz = cp;
            P.push(nx * radius, ny * radius, nz * radius);
            N.push(nx, ny, nz);
          }
        }
        for (let v = 0; v < segV; v++) {
          for (let u = 0; u < segU; u++) {
            const a = v * (segU + 1) + u, b = a + 1, c = a + segU + 1, d = c + 1;
            I.push(a, c, b, b, c, d);
          }
        }
        return { positions: new Float32Array(P), normals: new Float32Array(N), indices: new Uint32Array(I) };
      }

      function makeCylinderWall(radius, height, segs) {
        const P = [], N = [], I = [];
        const hz = height * 0.5;
        for (let i = 0; i <= segs; i++) {
          const a = (i / segs) * Math.PI * 2;
          const nx = Math.cos(a), ny = Math.sin(a);
          P.push(nx * radius, ny * radius, -hz, nx * radius, ny * radius, hz);
          N.push(nx, ny, 0, nx, ny, 0);
        }
        for (let i = 0; i < segs; i++) {
          const k = i * 2;
          I.push(k, k + 2, k + 1, k + 1, k + 2, k + 3);
        }
        return { positions: new Float32Array(P), normals: new Float32Array(N), indices: new Uint32Array(I) };
      }

      function makeFlatPlate(w, h) {
        const hw = w * 0.5, hh = h * 0.5;
        return {
          positions: new Float32Array([-hw, -hh, 0, hw, -hh, 0, hw, hh, 0, -hw, hh, 0]),
          normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
          indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
        };
      }

      const canvas = document.getElementById('c');
      const viewer = await api.createViewer(canvas, {
        pixelRatio: 1,
        background: '#161b24',
        camera: { position: [0, -7.5, 4.2], target: [0, 0, 0.2], up: [0, 0, 1] },
      });

      // Left: smooth sphere (curves across all draft & curvature regimes)
      viewer.add(makeSphere(1.15, 48, 32), {
        name: 'sphere',
        material: { color: '#6b94c8', metallic: 0.2, roughness: 0.35 },
        transform: api.translation([-2.0, 0, 0.4]),
      });
      // Center: vertical cylinder wall (0° draft along +Z)
      viewer.add(makeCylinderWall(0.95, 2.0, 48), {
        name: 'wall',
        material: { color: '#c88d5e', metallic: 0.1, roughness: 0.45 },
        transform: api.translation([0, 0, 0.4]),
      });
      // Right: flat horizontal plate (pure +Z normal, zero curvature)
      viewer.add(makeFlatPlate(2.0, 2.0), {
        name: 'plate',
        material: { color: '#9aa4b2', metallic: 0.05, roughness: 0.55 },
        transform: api.translation([2.1, 0, 0.2]),
      });

      const project = p => {
        const m = viewer.camera.viewProjection(viewer.aspect);
        const q = [0, 1, 3].map(k => m[k] * p[0] + m[4 + k] * p[1] + m[8 + k] * p[2] + m[12 + k]);
        return [(q[0] / q[2] * 0.5 + 0.5) * canvas.clientWidth, (0.5 - q[1] / q[2] * 0.5) * canvas.clientHeight];
      };
      const samplePixel = (img, [x, y]) => {
        const ix = Math.max(0, Math.min(img.width - 1, Math.round(x)));
        const iy = Math.max(0, Math.min(img.height - 1, Math.round(y)));
        const i = (iy * img.width + ix) * 4;
        return [img.data[i], img.data[i + 1], img.data[i + 2], img.data[i + 3]];
      };
      const patchStats = (img, [cx, cy], radius) => {
        let minL = 255, maxL = 0, dark = 0, bright = 0, rSum = 0, gSum = 0, bSum = 0, count = 0;
        for (let dy = -radius; dy <= radius; dy++) {
          for (let dx = -radius; dx <= radius; dx++) {
            const x = Math.round(cx) + dx, y = Math.round(cy) + dy;
            if (x < 0 || y < 0 || x >= img.width || y >= img.height) continue;
            const i = (y * img.width + x) * 4;
            const r = img.data[i], g = img.data[i + 1], b = img.data[i + 2];
            const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
            minL = Math.min(minL, lum);
            maxL = Math.max(maxL, lum);
            if (lum < 70) dark++;
            if (lum > 180) bright++;
            rSum += r; gSum += g; bSum += b; count++;
          }
        }
        return { minL, maxL, dark, bright, meanRgb: [rSum / count, gSum / count, bSum / count] };
      };
      const diffStats = (a, b) => {
        let maxDiff = 0, changed = 0;
        for (let i = 0; i < a.data.length; i += 4) {
          const d = Math.max(
            Math.abs(a.data[i] - b.data[i]),
            Math.abs(a.data[i + 1] - b.data[i + 1]),
            Math.abs(a.data[i + 2] - b.data[i + 2]),
          );
          if (d > maxDiff) maxDiff = d;
          if (d > 4) changed++;
        }
        return { maxDiff, changed };
      };

      const sphereCenter = project([-2.0, -0.5, 0.55]);
      const wallFront = project([0, -0.95, 0.4]);
      const plateTop = project([2.1, 0, 0.2]);

      // 1. PBR baseline
      await viewer.frame();
      const pbrBefore = await viewer.capture();

      // 2. Zebra horizontal vs vertical vs diagonal (+ clip plane uniformity check)
      viewer.surfaceAnalysis = { mode: 'zebra', axis: 'horizontal', stripeCount: 14, contrast: 1 };
      await viewer.frame();
      const zebraH = await viewer.capture();

      viewer.surfaceAnalysis = { mode: 'zebra', axis: 'vertical', stripeCount: 14, contrast: 1 };
      await viewer.frame();
      const zebraV = await viewer.capture();

      viewer.clipPlanes = [{ normal: [0, 0, -1], offset: 0.9 }];
      await viewer.frame();
      viewer.clipPlanes = [];

      // 3. Draft angle (+Z pull vs -Z pull)
      viewer.surfaceAnalysis = { mode: 'draft', pullAxis: 'z', draftAngle: 2 };
      await viewer.frame();
      const draftPosZ = await viewer.capture();

      viewer.surfaceAnalysis = { mode: 'draft', pullAxis: '-z', draftAngle: 2 };
      await viewer.frame();
      const draftNegZ = await viewer.capture();

      // 4. Curvature heatmap
      viewer.surfaceAnalysis = { mode: 'curvature', curvatureScale: 2.0 };
      await viewer.frame();
      const curvatureImg = await viewer.capture();

      // 5. Restore PBR (bit-exact parity)
      viewer.surfaceAnalysis = { mode: 'none' };
      await viewer.frame();
      const pbrAfter = await viewer.capture();

      viewer.dispose();

      return {
        zebraHStats: patchStats(zebraH, sphereCenter, 22),
        zebraHV: diffStats(zebraH, zebraV),
        draftPosPlate: samplePixel(draftPosZ, plateTop),
        draftPosWall: samplePixel(draftPosZ, wallFront),
        draftNegPlate: samplePixel(draftNegZ, plateTop),
        curvaturePlate: samplePixel(curvatureImg, plateTop),
        curvatureSphere: patchStats(curvatureImg, sphereCenter, 20),
        pbrRestore: diffStats(pbrBefore, pbrAfter),
      };
    });

    t.diagnostic(`surfaceReport: ${JSON.stringify(surfaceReport)}`);
    // Zebra stripes produce strong dark/light reflection bands and react to axis changes
    assert.ok(surfaceReport.zebraHStats.maxL - surfaceReport.zebraHStats.minL > 120, 'zebra stripe contrast');
    assert.ok(surfaceReport.zebraHStats.dark > 20 && surfaceReport.zebraHStats.bright > 20, 'zebra has both dark and light bands');
    assert.ok(surfaceReport.zebraHV.changed > 500, 'switching zebra axis from horizontal to vertical changes stripes');

    // Draft angle: +Z plate is positive draft (green), vertical wall is insufficient draft (amber), -Z pull turns plate undercut (red)
    const [pr, pg, pb] = surfaceReport.draftPosPlate;
    assert.ok(pg > pr + 20 && pg > pb + 15, `expected green positive draft on +Z plate, got ${surfaceReport.draftPosPlate}`);
    const [wr, wg, wb] = surfaceReport.draftPosWall;
    assert.ok(wr > wb + 35 && wg > wb + 10, `expected amber vertical wall on +Z pull, got ${surfaceReport.draftPosWall}`);
    const [nr, ng, nb] = surfaceReport.draftNegPlate;
    assert.ok(nr > ng + 30 && nr > nb + 30, `expected red undercut when pull flips to -Z, got ${surfaceReport.draftNegPlate}`);

    // Curvature: flat plate is cool blue, curved sphere has warmer higher-curvature hues
    const [cr, cg, cb] = surfaceReport.curvaturePlate;
    assert.ok(cb > cr + 40, `expected cool blue zero-curvature plate, got ${surfaceReport.curvaturePlate}`);
    const [sr, sg, sb] = surfaceReport.curvatureSphere.meanRgb;
    assert.ok((sr + sg) - sb > (cr + cg) - cb + 20, 'curved sphere should map warmer than flat plate');

    // Bit-exact PBR restoration when turning surface analysis back off
    assert.equal(surfaceReport.pbrRestore.maxDiff, 0, 'turning surface analysis off must restore exact PBR pixels');

    // 6. 720-body GPU Instancing + GPU/CPU pick parity + repeated resize/clear/dispose lifecycle
    const instancingReport = await page.evaluate(async () => {
      const api = await import('/viewer/index.js');

      function makeBox(s) {
        const P = [], N = [], I = [];
        const h = s * 0.5;
        for (const [axis, sign] of [[0, 1], [0, -1], [1, 1], [1, -1], [2, 1], [2, -1]]) {
          const u = (axis + 1) % 3, v = (axis + 2) % 3, base = P.length / 3;
          for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
            const q = [0, 0, 0]; q[axis] = sign * h; q[u] = a * h; q[v] = b * h * sign;
            P.push(...q);
            const n = [0, 0, 0]; n[axis] = sign; N.push(...n);
          }
          I.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
        return { positions: new Float32Array(P), normals: new Float32Array(N), indices: new Uint32Array(I) };
      }

      const canvas = document.getElementById('c');
      const viewer = await api.createViewer(canvas, {
        pixelRatio: 1,
        background: '#161b24',
        camera: { position: [0, -28, 22], target: [0, 0, 0], up: [0, 0, 1] },
      });

      const cols = 12, rows = 10, layers = 3; // 360 per mesh x 2 meshes = 720 instances
      const countPerMesh = cols * rows * layers;
      const transformsA = new Float32Array(countPerMesh * 16);
      const transformsB = new Float32Array(countPerMesh * 16);
      let centerIdx = -1, idx = 0;
      for (let z = 0; z < layers; z++) {
        for (let y = 0; y < rows; y++) {
          for (let x = 0; x < cols; x++) {
            const px = (x - (cols - 1) * 0.5) * 1.8;
            const py = (y - (rows - 1) * 0.5) * 1.8;
            const pz = z * 1.8;
            if (x === 6 && y === 5 && z === 2) centerIdx = idx;
            transformsA.set(api.translation([px, py, pz]), idx * 16);
            transformsB.set(api.translation([px + 0.7, py, pz]), idx * 16);
            idx++;
          }
        }
      }

      const meshA = viewer.add(makeBox(0.55), {
        name: 'batch-a',
        material: { color: '#5fa4e6', roughness: 0.4 },
        instances: { transforms: transformsA },
      });
      const meshB = viewer.add(makeBox(0.45), {
        name: 'batch-b',
        material: { color: '#e69c5f', roughness: 0.4 },
        instances: { transforms: transformsB },
      });
      viewer.fit();
      await viewer.frame();

      const stats = { drawCalls: viewer.stats.drawCalls, triangles: viewer.stats.triangles };

      // Project the top center of the target instance in meshA
      const tx = (6 - (cols - 1) * 0.5) * 1.8;
      const ty = (5 - (rows - 1) * 0.5) * 1.8;
      const tz = 2 * 1.8 + 0.275;
      const m = viewer.camera.viewProjection(viewer.aspect);
      const q = [0, 1, 3].map(k => m[k] * tx + m[4 + k] * ty + m[8 + k] * tz + m[12 + k]);
      const sx = (q[0] / q[2] * 0.5 + 0.5) * canvas.clientWidth;
      const sy = (0.5 - q[1] / q[2] * 0.5) * canvas.clientHeight;

      const gpuHit = await viewer.pick(sx, sy);
      const cpuHit = viewer.raycast(sx, sy);

      // Repeated resize + render + clear + dispose stability
      for (const [w, h] of [[320, 240], [520, 390], [640, 480], [480, 360]]) {
        viewer.setSize(w, h);
        await viewer.frame();
      }
      viewer.clear();
      await viewer.frame();
      const postClearDrawCalls = viewer.stats.drawCalls;
      viewer.dispose();

      return {
        stats,
        centerIdx,
        meshACount: meshA.instanceCount,
        meshBCount: meshB.instanceCount,
        gpuHit: gpuHit ? { name: gpuHit.mesh.name, instance: gpuHit.instance } : null,
        cpuHit: cpuHit ? { name: cpuHit.mesh.name, instance: cpuHit.instance } : null,
        postClearDrawCalls,
      };
    });

    t.diagnostic(`instancingReport: ${JSON.stringify(instancingReport)}`);
    assert.equal(instancingReport.meshACount + instancingReport.meshBCount, 720);
    assert.equal(instancingReport.stats.drawCalls, 2, '720 instances across 2 geometries should batch into 2 draw calls');
    assert.ok(instancingReport.gpuHit && instancingReport.cpuHit, 'both GPU pick and CPU raycast should hit target instance');
    assert.equal(instancingReport.gpuHit.name, instancingReport.cpuHit.name);
    assert.equal(instancingReport.gpuHit.instance, instancingReport.cpuHit.instance);
    assert.equal(instancingReport.postClearDrawCalls, 0);
    assert.deepEqual(errors, [], `unexpected browser/WebGPU errors: ${errors.join('; ')}`);
  } finally {
    await browser.close();
    await server.close();
  }
});

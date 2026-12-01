<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';

const BooleanMeshView = defineAsyncComponent(() => import('../components/BooleanMeshView.vue'));

const width = ref(48);
const thickness = ref(6);
const pilotDiameter = ref(22);
const boltDiameter = ref(3.5);
const cornerFillet = ref(4);

const yaw = ref(-0.66);
const pitch = ref(-0.98);

const loading = ref(false);
const errorMsg = ref('');
const copied = ref(false);
const evalMs = ref<number | null>(null);
const faceCount = ref<number | null>(null);
const edgeCount = ref<number | null>(null);
const volumeMm3 = ref<number | null>(null);
const massG = ref<number | null>(null);
const scene = ref<any>(null);
let lastPart: any = null;
let cadApiPromise: Promise<typeof import('@barocss/cad/api')> | null = null;

function loadCadApi() {
  if (!cadApiPromise) {
    cadApiPromise = import('@barocss/cad/api');
  }
  return cadApiPromise;
}

const boltOffset = computed(() => +(width.value * 0.32).toFixed(1));
const codeSnippet = computed(() => {
  const w = width.value;
  const h = thickness.value;
  const p = pilotDiameter.value;
  const b = boltDiameter.value;
  const r = cornerFillet.value;
  const c = w / 2;
  const o = boltOffset.value;
  return `import { part } from '@barocss/cad/api';

const flange = part('NEMA17')
  .box({ w: ${w}, d: ${w}, h: ${h} })
  .hole(b => b.faces().facing('+z'), { d: ${p}, x: ${c}, y: ${c} })
  .hole(b => b.faces().facing('+z'), { d: ${b}, x: ${(c - o).toFixed(1)}, y: ${(c - o).toFixed(1)} })
  .hole(b => b.faces().facing('+z'), { d: ${b}, x: ${(c + o).toFixed(1)}, y: ${(c - o).toFixed(1)} })
  .hole(b => b.faces().facing('+z'), { d: ${b}, x: ${(c - o).toFixed(1)}, y: ${(c + o).toFixed(1)} })
  .hole(b => b.faces().facing('+z'), { d: ${b}, x: ${(c + o).toFixed(1)}, y: ${(c + o).toFixed(1)} })${r > 0 ? `\n  .fillet(b => b.edges().along('z'), { radius: ${r} })` : ''};

const stepText = flange.step(); // ISO 10303-21 STEP AP242`;
});

async function runKernel() {
  loading.value = true;
  errorMsg.value = '';
  try {
    const { part } = await loadCadApi();
    const t0 = performance.now();
    const w = width.value;
    const h = thickness.value;
    const p = pilotDiameter.value;
    const b = boltDiameter.value;
    const r = cornerFillet.value;
    const c = w / 2;
    const o = boltOffset.value;

    let model = part('NEMA17')
      .box({ w, d: w, h })
      .hole(body => body.faces().facing('+z'), { d: p, x: c, y: c })
      .hole(body => body.faces().facing('+z'), { d: b, x: c - o, y: c - o })
      .hole(body => body.faces().facing('+z'), { d: b, x: c + o, y: c - o })
      .hole(body => body.faces().facing('+z'), { d: b, x: c - o, y: c + o })
      .hole(body => body.faces().facing('+z'), { d: b, x: c + o, y: c + o });

    if (r > 0) {
      model = model.fillet(body => body.edges().along('z'), { radius: r });
    }

    const meshes = model.meshes();
    const m = meshes[0];
    const segments = m.lines ? Array.from(m.lines) : [];
    const lines: number[][] = [];
    for (let i = 0; i < segments.length; i += 6) lines.push(segments.slice(i, i + 6));
    const packed = {
      positions: Array.from(m.positions),
      normals: Array.from(m.normals),
      indices: Array.from(m.indices),
      lines,
    };
    const mass = model.mass({ density: 2.7 });
    const dt = performance.now() - t0;

    lastPart = model;
    evalMs.value = Math.round(dt);
    faceCount.value = model.select().faces().count;
    edgeCount.value = model.select().edges().count;
    volumeMm3.value = +mass.volume.toFixed(1);
    massG.value = +mass.mass.toFixed(2);
    scene.value = { inputs: [packed], results: { output: { mesh: packed } } };
  } catch (err: any) {
    errorMsg.value = err?.message || String(err);
  } finally {
    loading.value = false;
  }
}

function downloadStep() {
  if (!lastPart) return;
  const stepText = lastPart.step();
  const blob = new Blob([stepText], { type: 'application/step;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `barocss-nema17-${width.value}x${thickness.value}.step`;
  a.click();
  URL.revokeObjectURL(url);
}

async function copyCode() {
  try {
    await navigator.clipboard.writeText(codeSnippet.value);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 1800);
  } catch { /* ignore */ }
}

function onRotate([a, b]: [number, number]) {
  yaw.value = a;
  pitch.value = b;
}
</script>

<template>
  <div class="bc-pg-shell" data-ts-playground="root">
    <div class="bc-pg-header">
      <div>
        <span class="bc-pg-kicker">Zero-WASM Browser Kernel Playground</span>
        <h3>Run <code>@barocss/cad/api</code> live in your browser</h3>
      </div>
      <div class="bc-pg-actions">
        <button type="button" class="bc-pg-btn bc-pg-btn-primary" :disabled="loading" @click="runKernel">
          {{ loading ? 'Evaluating B-Rep…' : scene ? 'Rebuild B-Rep' : 'Run Pure-TS Kernel ▶' }}
        </button>
        <button type="button" class="bc-pg-btn" :disabled="!scene" @click="downloadStep">
          Download .step
        </button>
        <button type="button" class="bc-pg-btn" @click="copyCode">
          {{ copied ? 'Copied ✓' : 'Copy TS' }}
        </button>
      </div>
    </div>

    <div class="bc-pg-body">
      <div class="bc-pg-left">
        <div class="bc-pg-sliders">
          <label>
            <span>Plate Width <strong>{{ width }} mm</strong></span>
            <input v-model.number="width" type="range" min="40" max="72" step="2" @change="scene && runKernel()" />
          </label>
          <label>
            <span>Thickness <strong>{{ thickness }} mm</strong></span>
            <input v-model.number="thickness" type="range" min="3" max="14" step="1" @change="scene && runKernel()" />
          </label>
          <label>
            <span>Pilot Bore Ø <strong>{{ pilotDiameter }} mm</strong></span>
            <input v-model.number="pilotDiameter" type="range" min="12" max="28" step="1" @change="scene && runKernel()" />
          </label>
          <label>
            <span>Bolt Holes Ø <strong>{{ boltDiameter }} mm</strong></span>
            <input v-model.number="boltDiameter" type="range" min="2.5" max="5.5" step="0.5" @change="scene && runKernel()" />
          </label>
          <label>
            <span>Corner Fillet R <strong>{{ cornerFillet }} mm</strong></span>
            <input v-model.number="cornerFillet" type="range" min="0" max="8" step="1" @change="scene && runKernel()" />
          </label>
        </div>
        <pre class="bc-pg-code"><code>{{ codeSnippet }}</code></pre>
      </div>

      <div class="bc-pg-right">
        <div class="bc-pg-canvas">
          <ClientOnly>
            <BooleanMeshView
              v-if="scene"
              :scene="scene"
              :stage="4"
              operation="output"
              :yaw="yaw"
              :pitch="pitch"
              interactive
              label="Live Pure-TypeScript B-Rep output — drag to orbit"
              @rotate="onRotate"
            />
          </ClientOnly>
          <div v-if="!scene" class="bc-pg-placeholder">
            <p>Click <strong>Run Pure-TS Kernel ▶</strong> to evaluate this exact B-Rep solid directly in your browser (no WASM, no server) and export STEP AP242.</p>
            <button type="button" class="bc-pg-btn bc-pg-btn-primary" :disabled="loading" @click="runKernel">
              {{ loading ? 'Loading @barocss/cad/api…' : 'Run Pure-TS Kernel ▶' }}
            </button>
          </div>
        </div>

        <div v-if="errorMsg" class="bc-pg-error" role="alert">
          Refused cleanly: {{ errorMsg }}
        </div>
        <div v-else-if="scene" class="bc-pg-metrics" data-ts-playground="ready">
          <span>Eval <strong>{{ evalMs }} ms</strong></span>
          <span>Topology <strong>{{ faceCount }} faces · {{ edgeCount }} edges</strong></span>
          <span>Vol <strong>{{ volumeMm3 }} mm³</strong></span>
          <span>Al 6061 <strong>{{ massG }} g</strong></span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bc-pg-shell {
  margin: 24px 0;
  border-radius: 14px;
  border: 1px solid var(--bc-border);
  background: #0e121c;
  overflow: hidden;
  color: #f8fafc;
}
.bc-pg-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  background: #0b0e16;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
}
.bc-pg-kicker {
  display: block;
  font-size: 11px;
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: #fbbf24;
  margin-bottom: 3px;
}
.bc-pg-header h3 {
  margin: 0 !important;
  font-size: 16px;
  font-weight: 700;
  color: #ffffff;
}
.bc-pg-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.bc-pg-btn {
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.06);
  color: #f8fafc;
  font-size: 12.5px;
  font-weight: 600;
  cursor: pointer;
}
.bc-pg-btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}
.bc-pg-btn-primary {
  background: linear-gradient(135deg, #fbbf24, #f59e0b);
  border-color: transparent;
  color: #0b0d12;
  font-weight: 700;
}
.bc-pg-body {
  display: grid;
  grid-template-columns: minmax(0, 1.05fr) minmax(0, 1fr);
}
.bc-pg-left {
  padding: 16px;
  border-right: 1px solid rgba(255, 255, 255, 0.08);
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.bc-pg-sliders {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px 14px;
}
.bc-pg-sliders label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: #94a3b8;
}
.bc-pg-sliders span {
  display: flex;
  justify-content: space-between;
}
.bc-pg-sliders strong {
  color: #fbbf24;
  font-family: var(--vp-font-family-mono);
}
.bc-pg-sliders input[type='range'] {
  width: 100%;
  accent-color: #f59e0b;
}
.bc-pg-code {
  margin: 0 !important;
  padding: 12px !important;
  border-radius: 10px;
  background: #080b11 !important;
  border: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 11.5px;
  line-height: 1.5;
  color: #7dd3fc;
  overflow-x: auto;
}
.bc-pg-right {
  display: flex;
  flex-direction: column;
}
.bc-pg-canvas {
  position: relative;
  flex: 1;
  min-height: 310px;
  background: #0b0f18;
}
.bc-pg-placeholder {
  position: absolute;
  inset: 0;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 14px;
  padding: 24px;
  text-align: center;
  color: #cbd5e1;
  font-size: 13.5px;
}
.bc-pg-placeholder p {
  margin: 0;
  max-width: 340px;
  line-height: 1.55;
}
.bc-pg-metrics {
  display: flex;
  flex-wrap: wrap;
  gap: 10px 16px;
  padding: 10px 14px;
  background: #0b0e16;
  border-top: 1px solid rgba(255, 255, 255, 0.08);
  font-size: 12px;
  color: #94a3b8;
}
.bc-pg-metrics strong {
  color: #6ee7b7;
  font-family: var(--vp-font-family-mono);
}
.bc-pg-error {
  padding: 10px 14px;
  background: rgba(244, 63, 94, 0.14);
  border-top: 1px solid rgba(244, 63, 94, 0.4);
  color: #fda4af;
  font-size: 12px;
}
@media (max-width: 900px) {
  .bc-pg-body {
    grid-template-columns: 1fr;
  }
  .bc-pg-left {
    border-right: 0;
    border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  }
}
</style>

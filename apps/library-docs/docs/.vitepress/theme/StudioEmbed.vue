<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import { withBase } from 'vitepress';

export interface StudioEmbedProps {
  preset?: 'nema17' | 'enclosure' | 'adapter';
  chrome?: 'none' | 'minimal';
  studioOrigin?: string;
  poster?: string;
  height?: string;
  autoLoad?: boolean;
}

const props = withDefaults(defineProps<StudioEmbedProps>(), {
  preset: 'nema17',
  chrome: 'minimal',
  studioOrigin: '',
  poster: '/shots/studio/features/holes-on-a-circle.jpg',
  height: '460px',
  autoLoad: false,
});

const EMBED_CHANNEL = 'barocss-embed-v1';
const hostEl = ref<HTMLElement | null>(null);
const frameEl = ref<HTMLIFrameElement | null>(null);
const mounted = ref(false);
const ready = ref(false);
const timedOut = ref(false);
const useWebgl2Fallback = ref(false);
const renderer = ref<'webgpu' | 'webgl2' | null>(null);
const metrics = ref<{ volumeMm3: number | null; massG: number | null; boundsMm: [number, number, number] | null; health: string } | null>(null);
const currentPreset = ref<'nema17' | 'enclosure' | 'adapter'>(props.preset);

const resolvedOrigin = computed(() => {
  if (props.studioOrigin) return props.studioOrigin.replace(/\/$/, '');
  const envUrl = (import.meta as any).env?.VITE_STUDIO_URL;
  if (typeof envUrl === 'string' && envUrl.trim()) return envUrl.trim().replace(/\/$/, '');
  if (typeof window !== 'undefined') return `${window.location.origin}/app`;
  return '/app';
});

const iframeSrc = computed(() => {
  const params = new URLSearchParams({
    mode: 'quickfit',
    preset: currentPreset.value,
    embed: '1',
    chrome: props.chrome,
  });
  if (useWebgl2Fallback.value) params.set('renderer', 'webgl2');
  return `${resolvedOrigin.value}/?${params.toString()}`;
});

let readyTimer: ReturnType<typeof setTimeout> | null = null;
let observer: IntersectionObserver | null = null;

async function detectWebGpuAdapter(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('gpu' in navigator)) return false;
  try {
    const adapter = await (navigator as any).gpu?.requestAdapter?.();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function activate() {
  if (mounted.value) return;
  useWebgl2Fallback.value = !(await detectWebGpuAdapter());
  mounted.value = true;
  timedOut.value = false;
  readyTimer = setTimeout(() => {
    if (!ready.value) timedOut.value = true;
  }, 5000);
}

function selectPreset(preset: 'nema17' | 'enclosure' | 'adapter') {
  currentPreset.value = preset;
  if (ready.value && frameEl.value?.contentWindow) {
    frameEl.value.contentWindow.postMessage({ channel: EMBED_CHANNEL, type: 'setPreset', preset }, '*');
  }
}

function fitCamera() {
  if (ready.value && frameEl.value?.contentWindow) {
    frameEl.value.contentWindow.postMessage({ channel: EMBED_CHANNEL, type: 'fitCamera' }, '*');
  }
}

function onMessage(event: MessageEvent) {
  const data = event.data;
  if (!data || typeof data !== 'object' || data.channel !== EMBED_CHANNEL) return;
  if (data.type === 'ready') {
    ready.value = true;
    timedOut.value = false;
    renderer.value = data.renderer ?? null;
    if (readyTimer) { clearTimeout(readyTimer); readyTimer = null; }
  } else if (data.type === 'metrics') {
    metrics.value = {
      volumeMm3: data.volumeMm3 ?? null,
      massG: data.massG ?? null,
      boundsMm: data.boundsMm ?? null,
      health: data.health ?? 'healthy',
    };
  }
}

onMounted(() => {
  window.addEventListener('message', onMessage);
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  const narrow = window.innerWidth < 640;
  if (props.autoLoad && !reducedMotion && !narrow && hostEl.value && 'IntersectionObserver' in window) {
    observer = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) {
        activate();
        observer?.disconnect();
      }
    }, { rootMargin: '120px' });
    observer.observe(hostEl.value);
  }
});

onBeforeUnmount(() => {
  window.removeEventListener('message', onMessage);
  observer?.disconnect();
  if (readyTimer) clearTimeout(readyTimer);
});
</script>

<template>
  <div ref="hostEl" class="bc-embed-shell">
    <div class="bc-embed-bar">
      <div class="bc-embed-presets" role="group" aria-label="Studio embed presets">
        <button type="button" :class="{ active: currentPreset === 'nema17' }" @click="selectPreset('nema17')">NEMA-17 Bracket</button>
        <button type="button" :class="{ active: currentPreset === 'enclosure' }" @click="selectPreset('enclosure')">Sensor Enclosure</button>
        <button type="button" :class="{ active: currentPreset === 'adapter' }" @click="selectPreset('adapter')">Cable Adapter</button>
      </div>
      <div class="bc-embed-status">
        <span v-if="ready && metrics?.boundsMm" class="bc-embed-metric">
          {{ metrics.boundsMm.join(' × ') }} mm
          <template v-if="metrics.massG !== null"> · {{ metrics.massG }} g</template>
        </span>
        <span v-if="ready && renderer" class="bc-embed-badge">{{ renderer.toUpperCase() }}</span>
        <button v-if="ready" type="button" class="bc-embed-action" @click="fitCamera">Fit</button>
      </div>
    </div>

    <div class="bc-embed-stage" :style="{ height: props.height }">
      <iframe
        v-if="mounted && !timedOut"
        ref="frameEl"
        :src="iframeSrc"
        title="Live BaroCSS CAD Studio Quick-Fit"
        class="bc-embed-iframe"
        allow="webgpu; clipboard-write"
      />
      <div v-if="!mounted || !ready" class="bc-embed-poster">
        <img :src="withBase(props.poster)" alt="BaroCSS CAD Studio preview poster" />
        <div class="bc-embed-overlay">
          <button v-if="!mounted || timedOut" type="button" class="bc-embed-launch" @click="activate">
            {{ timedOut ? 'Retry Live 3D Studio' : 'Load Interactive 3D Studio' }}
          </button>
          <span v-else class="bc-embed-loading">Booting pure-TypeScript B-Rep Studio…</span>
          <span v-if="timedOut" class="bc-embed-hint">
            Serve Studio at <code>{{ resolvedOrigin }}</code> (or run <code>pnpm dev</code>) to enable live iframe mode.
          </span>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bc-embed-shell {
  margin: 20px 0;
  border-radius: 14px;
  border: 1px solid var(--bc-border);
  background: #0e121c;
  overflow: hidden;
}
.bc-embed-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  background: #0b0e16;
}
.bc-embed-presets {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.bc-embed-presets button {
  padding: 5px 10px;
  border-radius: 7px;
  border: 1px solid rgba(255, 255, 255, 0.12);
  background: transparent;
  color: #94a3b8;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.bc-embed-presets button.active {
  background: rgba(245, 158, 11, 0.18);
  border-color: #f59e0b;
  color: #fbbf24;
}
.bc-embed-status {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: #cbd5e1;
}
.bc-embed-badge {
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 700;
  color: #6ee7b7;
  background: rgba(16, 185, 129, 0.16);
}
.bc-embed-action {
  padding: 3px 9px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.15);
  background: transparent;
  color: #e2e8f0;
  font-size: 11.5px;
  cursor: pointer;
}
.bc-embed-stage {
  position: relative;
  width: 100%;
  background: #0b0d12;
}
.bc-embed-iframe {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
.bc-embed-poster {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
}
.bc-embed-poster img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0.45;
}
.bc-embed-overlay {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  padding: 16px 22px;
  text-align: center;
}
.bc-embed-launch {
  padding: 10px 20px;
  border-radius: 10px;
  border: 0;
  background: linear-gradient(135deg, #fbbf24, #f59e0b);
  color: #0b0d12;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
  box-shadow: 0 8px 24px rgba(245, 158, 11, 0.3);
}
.bc-embed-loading {
  padding: 8px 16px;
  border-radius: 999px;
  background: rgba(11, 13, 18, 0.88);
  border: 1px solid rgba(245, 158, 11, 0.4);
  color: #fbbf24;
  font-size: 13px;
  font-weight: 600;
}
.bc-embed-hint {
  font-size: 12px;
  color: #cbd5e1;
  background: rgba(11, 13, 18, 0.85);
  padding: 6px 12px;
  border-radius: 8px;
}
</style>

<script setup lang="ts">
import { computed, ref } from 'vue';
import { withBase } from 'vitepress';

type Discipline = 'All' | 'Mechanical' | 'Robotics' | 'Drawings' | 'DFM & Render';

const active = ref<Discipline>('All');
const DISCIPLINES: Discipline[] = ['All', 'Mechanical', 'Robotics', 'Drawings', 'DFM & Render'];

const ITEMS = [
  {
    id: 'nema17',
    title: 'NEMA-17 Motor Bracket',
    discipline: 'Mechanical' as Discipline,
    tag: 'Quick-Fit · STEP',
    summary: 'Parametric stepper mount with pilot bore, M3 bolt circle, and live mass/volume readout.',
    shot: '/shots/studio/features/holes-on-a-circle.jpg',
    live: { text: 'Open in Studio ↗', link: '/app/?mode=quickfit&preset=nema17' },
    primary: { text: 'Quick-Fit Guide', link: '/studio/quick-fit' },
    secondary: { text: 'Modeling Workflow', link: '/studio/modeling' },
  },
  {
    id: 'arm6r',
    title: '6-DOF Robotic Arm → MuJoCo',
    discipline: 'Robotics' as Discipline,
    tag: 'URDF · MJCF · Gravity Torque',
    summary: 'Mated 6-axis mechanism with live joint sliders, gravity holding torques, and simulator zip export.',
    shot: '/shots/studio/robots/arm-6r-motion.jpg',
    live: { text: 'Open Studio ↗', link: '/app/' },
    primary: { text: 'Robotics Guide', link: '/studio/robots' },
    secondary: { text: 'Assemblies & Mates', link: '/studio/assemblies' },
  },
  {
    id: 'drawing',
    title: 'Exact 2D HLR Engineering Sheet',
    discipline: 'Drawings' as Discipline,
    tag: 'Auto-Dimension · SVG / PDF / DXF',
    summary: 'Orthographic third-angle projection with detail views, baseline/ordinate dimensions, GD&T, and vector PDF.',
    shot: '/shots/studio/drawings/auto-dimension.jpg',
    live: { text: 'Open in Studio ↗', link: '/app/?mode=quickfit&preset=nema17' },
    primary: { text: 'Drawing Guide', link: '/studio/drawings' },
    secondary: { text: 'Drawing Workflows', link: '/studio/drawing-workflows' },
  },
  {
    id: 'thickness',
    title: 'WebGPU Wall-Thickness & DFM Map',
    discipline: 'DFM & Render' as Discipline,
    tag: 'WebGPU Compute · Manufacture',
    summary: 'Real-time GPU wall-thickness, draft angle, Zebra stripes, and 3-axis tool access inspection inside Manufacture.',
    shot: '/shots/studio/manufacturing/thickness-map.jpg',
    live: { text: 'Open Enclosure ↗', link: '/app/?mode=quickfit&preset=enclosure' },
    primary: { text: 'Manufacturing Guide', link: '/studio/manufacturing' },
    secondary: { text: 'Display & Analysis', link: '/studio/display' },
  },
  {
    id: 'review',
    title: '3D Proposal Diff & Release Evidence Pack',
    discipline: 'Mechanical' as Discipline,
    tag: 'BaroCSS Review · SHA-256 Bundle',
    summary: 'Inspect added/removed solid material in green/red alongside approval checks and signed certificates.',
    shot: '/shots/studio/projects/compare.jpg',
    live: { text: 'Open Live Review ↗', link: '/review/?embed=1' },
    primary: { text: 'BaroCSS Review', link: '/studio/review' },
    secondary: { text: 'Projects & Releases', link: '/studio/projects' },
  },
  {
    id: 'frame',
    title: 'Structural Frame & Cut List',
    discipline: 'DFM & Render' as Discipline,
    tag: 'Frames Domain Pack · BOM',
    summary: '3D skeleton weldment frame with automatic mitres, structural profiles, and shop-ready cut lists.',
    shot: '/shots/studio/frames/table-frame.jpg',
    live: { text: 'Open Adapter ↗', link: '/app/?mode=quickfit&preset=adapter' },
    primary: { text: 'Frames Guide', link: '/studio/frames' },
    secondary: { text: 'BOM & Quotes', link: '/studio/bom' },
  },
];

const filtered = computed(() =>
  active.value === 'All' ? ITEMS : ITEMS.filter(i => i.discipline === active.value),
);
</script>

<template>
  <div class="bc-sc-wrap">
    <div class="bc-sc-filters" role="tablist" aria-label="Filter hardware showcase">
      <button
        v-for="d in DISCIPLINES"
        :key="d"
        type="button"
        role="tab"
        :aria-selected="active === d"
        :class="{ active: active === d }"
        @click="active = d"
      >
        {{ d }}
      </button>
    </div>

    <div class="bc-sc-grid">
      <article v-for="item in filtered" :key="item.id" class="bc-sc-card">
        <div class="bc-sc-thumb">
          <img :src="withBase(item.shot)" :alt="item.title" />
          <span class="bc-sc-tag">{{ item.tag }}</span>
        </div>
        <div class="bc-sc-body">
          <h3>{{ item.title }}</h3>
          <p>{{ item.summary }}</p>
          <div class="bc-sc-actions">
            <a class="bc-sc-live" :href="withBase(item.live.link)" target="_self">{{ item.live.text }}</a>
            <a class="bc-sc-primary" :href="withBase(item.primary.link)">{{ item.primary.text }} →</a>
            <a class="bc-sc-secondary" :href="withBase(item.secondary.link)">{{ item.secondary.text }}</a>
          </div>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
.bc-sc-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin: 20px 0 24px;
}
.bc-sc-filters button {
  padding: 7px 14px;
  border-radius: 999px;
  border: 1px solid var(--bc-border);
  background: var(--bc-surface);
  color: var(--bc-muted);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
.bc-sc-filters button.active {
  background: var(--vp-c-brand-1);
  border-color: var(--vp-c-brand-1);
  color: #0b0d12;
}
.bc-sc-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 20px;
}
.bc-sc-card {
  display: flex;
  flex-direction: column;
  border-radius: 14px;
  border: 1px solid var(--bc-border);
  background: var(--bc-surface);
  overflow: hidden;
}
.bc-sc-thumb {
  position: relative;
  aspect-ratio: 16 / 10;
  background: #0b0d12;
  overflow: hidden;
}
.bc-sc-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.bc-sc-tag {
  position: absolute;
  left: 10px;
  top: 10px;
  padding: 3px 9px;
  border-radius: 999px;
  font-size: 11px;
  font-weight: 700;
  color: #fbbf24;
  background: rgba(11, 13, 18, 0.85);
  border: 1px solid rgba(245, 158, 11, 0.4);
}
.bc-sc-body {
  display: flex;
  flex-direction: column;
  flex: 1;
  padding: 18px;
}
.bc-sc-body h3 {
  margin: 0 0 8px;
  font-size: 17px;
  font-weight: 700;
}
.bc-sc-body p {
  margin: 0 0 16px;
  font-size: 14px;
  line-height: 1.55;
  color: var(--bc-muted);
}
.bc-sc-actions {
  margin-top: auto;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 12px;
  font-size: 13px;
  font-weight: 600;
}
.bc-sc-live {
  padding: 5px 11px;
  border-radius: 8px;
  background: linear-gradient(135deg, #fbbf24, #f59e0b);
  color: #0b0d12 !important;
  text-decoration: none !important;
  font-weight: 700;
}
.bc-sc-live:hover {
  filter: brightness(1.06);
}
.bc-sc-primary {
  color: var(--vp-c-brand-1);
  text-decoration: none;
}
.bc-sc-secondary {
  color: var(--bc-muted);
  text-decoration: none;
}
.bc-sc-secondary:hover {
  color: var(--bc-ink);
}
@media (max-width: 768px) {
  .bc-sc-grid {
    grid-template-columns: 1fr;
  }
}
</style>

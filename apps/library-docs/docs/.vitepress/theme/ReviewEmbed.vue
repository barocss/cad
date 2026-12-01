<script setup lang="ts">
import { computed, ref } from 'vue';
import { withBase } from 'vitepress';

export interface ReviewEmbedProps {
  reviewOrigin?: string;
  poster?: string;
  height?: string;
}

const props = withDefaults(defineProps<ReviewEmbedProps>(), {
  reviewOrigin: '',
  poster: '/shots/studio/projects/compare.jpg',
  height: '440px',
});

const mounted = ref(false);

const resolvedOrigin = computed(() => {
  if (props.reviewOrigin) return props.reviewOrigin.replace(/\/$/, '');
  const envUrl = (import.meta as any).env?.VITE_REVIEW_URL;
  if (typeof envUrl === 'string' && envUrl.trim()) return envUrl.trim().replace(/\/$/, '');
  if (typeof window !== 'undefined') return `${window.location.origin}/review`;
  return '/review';
});

const iframeSrc = computed(() => `${resolvedOrigin.value}/?embed=1`);
</script>

<template>
  <div class="bc-review-shell">
    <div class="bc-review-stage" :style="{ height: props.height }">
      <iframe
        v-if="mounted"
        :src="iframeSrc"
        title="Live BaroCSS Review"
        class="bc-review-iframe"
        allow="webgpu"
      />
      <div v-else class="bc-review-poster">
        <img :src="withBase(props.poster)" alt="BaroCSS Review preview" />
        <div class="bc-review-overlay">
          <button type="button" class="bc-review-btn" @click="mounted = true">
            Launch Live BaroCSS Review
          </button>
          <a class="bc-review-ext" :href="resolvedOrigin" target="_blank" rel="noopener noreferrer">
            Open in new tab ↗
          </a>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.bc-review-shell {
  margin: 20px 0;
  border-radius: 14px;
  border: 1px solid var(--bc-border);
  overflow: hidden;
  background: #0b0d12;
}
.bc-review-stage {
  position: relative;
  width: 100%;
}
.bc-review-iframe {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
.bc-review-poster {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
}
.bc-review-poster img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  opacity: 0.5;
}
.bc-review-overlay {
  position: absolute;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
}
.bc-review-btn {
  padding: 10px 20px;
  border-radius: 10px;
  border: 0;
  background: linear-gradient(135deg, #fbbf24, #f59e0b);
  color: #0b0d12;
  font-size: 14px;
  font-weight: 700;
  cursor: pointer;
}
.bc-review-ext {
  font-size: 12.5px;
  font-weight: 600;
  color: #f8fafc;
  text-decoration: none;
  background: rgba(11, 13, 18, 0.8);
  padding: 5px 12px;
  border-radius: 999px;
}
</style>

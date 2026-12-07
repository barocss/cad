<script setup lang="ts">
import { withBase } from 'vitepress';

const props = defineProps<{
  src: string;
  poster?: string;
  caption?: string;
}>();
</script>

<template>
  <figure class="modeling-video-figure">
    <video
      class="modeling-video-player"
      :src="withBase(props.src)"
      :poster="props.poster ? withBase(props.poster) : undefined"
      autoplay
      loop
      muted
      playsinline
      controls
      preload="metadata"
    />
    <figcaption v-if="props.caption" class="modeling-video-caption">
      {{ props.caption }}
    </figcaption>
  </figure>
</template>

<style scoped>
.modeling-video-figure {
  margin: 16px 0 20px;
}

.modeling-video-player {
  display: block;
  width: 100%;
  border-radius: 10px;
  border: 1px solid var(--vp-c-divider);
  background: #14161a;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.28);
}

.modeling-video-caption {
  margin-top: 8px;
  font-size: 0.85rem;
  color: var(--vp-c-text-2);
  text-align: center;
}
</style>

<script setup lang="ts">
import DefaultTheme from 'vitepress/theme';
import CopyForAiBar from './CopyForAiBar.vue';

const { Layout } = DefaultTheme;
</script>

<template>
  <Layout>
    <template #nav-bar-content-after>
      <a class="bc-nav-cta" href="/guide/getting-started">
        Launch Studio
        <span aria-hidden="true">→</span>
      </a>
    </template>
    <template #doc-before>
      <CopyForAiBar />
    </template>
  </Layout>
</template>

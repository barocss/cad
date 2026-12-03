<script setup lang="ts">
import { withBase } from 'vitepress';
import DefaultTheme from 'vitepress/theme';
import CopyForAiBar from './CopyForAiBar.vue';

const { Layout } = DefaultTheme;
</script>

<template>
  <Layout>
    <template #nav-bar-content-after>
      <a class="bc-nav-cta" :href="withBase('/app/')" target="_self">
        Launch Studio
        <span aria-hidden="true">→</span>
      </a>
    </template>
    <template #doc-before>
      <CopyForAiBar />
    </template>
  </Layout>
</template>

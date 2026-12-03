<script setup lang="ts">
import { computed, ref } from 'vue';
import { useData, useRoute, withBase } from 'vitepress';

const { page, frontmatter } = useData();
const route = useRoute();
const copied = ref<'idle' | 'md' | 'prompt'>('idle');

const showBar = computed(() => {
  if (frontmatter.value.layout === 'home' || frontmatter.value.layout === 'page') return false;
  const rel = page.value.relativePath || route.path || '';
  return /^(?:packages\/|reference\/|how\/|guide\/embedding|agent\/(?:cli|tools|ai-ready))/.test(rel);
});

function extractPageText(): string {
  const el = document.querySelector('.vp-doc');
  const title = page.value.title || document.title;
  const url = typeof window !== 'undefined' ? window.location.href : '';
  const body = el ? (el as HTMLElement).innerText.trim() : '';
  return `# ${title}\nSource: ${url}\nAI Index: ${withBase('/llms.txt')}\n\n${body}\n`;
}

async function copyContent(mode: 'md' | 'prompt') {
  try {
    const raw = extractPageText();
    const payload = mode === 'prompt'
      ? `Read the following BaroCSS CAD documentation page and use its exact APIs, types, and refusal contracts:\n\n${raw}`
      : raw;
    await navigator.clipboard.writeText(payload);
    copied.value = mode;
    setTimeout(() => { copied.value = 'idle'; }, 2000);
  } catch {
    copied.value = 'idle';
  }
}
</script>

<template>
  <div v-if="showBar" class="bc-ai-bar" aria-label="AI-ready developer documentation tools">
    <div class="bc-ai-bar-left">
      <span class="bc-ai-dot" aria-hidden="true" />
      <span class="bc-ai-label">AI-Ready Docs</span>
    </div>
    <div class="bc-ai-bar-actions">
      <button type="button" class="bc-ai-btn" @click="copyContent('md')">
        {{ copied === 'md' ? 'Copied ✓' : 'Copy Page' }}
      </button>
      <button type="button" class="bc-ai-btn bc-ai-btn-accent" @click="copyContent('prompt')">
        {{ copied === 'prompt' ? 'Prompt Copied ✓' : 'Copy for AI' }}
      </button>
      <a class="bc-ai-link" :href="withBase('/llms.txt')" target="_blank" rel="noopener">/llms.txt</a>
      <a class="bc-ai-link" :href="withBase('/llms-mcp.txt')" target="_blank" rel="noopener">/llms-mcp.txt</a>
    </div>
  </div>
</template>

<style scoped>
.bc-ai-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  margin-bottom: 20px;
  padding: 8px 12px;
  border: 1px solid var(--bc-border);
  border-radius: 10px;
  background: var(--bc-surface);
  font-size: 12px;
}
.bc-ai-bar-left {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  font-weight: 600;
  color: var(--bc-muted);
}
.bc-ai-dot {
  width: 7px;
  height: 7px;
  border-radius: 999px;
  background: var(--bc-emerald);
  box-shadow: 0 0 0 3px rgba(16, 185, 129, 0.18);
}
.bc-ai-bar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
}
.bc-ai-btn {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid var(--bc-border);
  background: var(--vp-c-bg);
  color: var(--vp-c-text-1);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  transition: border-color 0.15s ease, color 0.15s ease;
}
.bc-ai-btn:hover {
  border-color: var(--vp-c-brand-1);
  color: var(--vp-c-brand-1);
}
.bc-ai-btn-accent {
  border-color: rgba(245, 158, 11, 0.35);
  background: var(--vp-c-brand-soft);
  color: var(--vp-c-brand-1);
  font-weight: 600;
}
.bc-ai-link {
  padding: 3px 8px;
  border-radius: 6px;
  font-family: var(--vp-font-family-mono);
  font-size: 11px;
  color: var(--bc-muted);
  text-decoration: none;
  border: 1px solid transparent;
}
.bc-ai-link:hover {
  color: var(--vp-c-brand-1);
  border-color: var(--bc-border);
}
</style>

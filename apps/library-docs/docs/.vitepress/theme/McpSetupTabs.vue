<script setup lang="ts">
import { ref } from 'vue';

type TabId = 'claude' | 'cursor' | 'webmcp';

const active = ref<TabId>('claude');
const copied = ref(false);

const TABS: Record<TabId, { label: string; lang: string; note: string; code: string }> = {
  claude: {
    label: 'Claude Code',
    lang: 'bash',
    note: 'Register the local CAD MCP server (132 modeling, drawing, DFM & robot actions) in one command:',
    code: 'claude mcp add barocss-cad -- node apps/cad-studio/scripts/cad-mcp.mjs --doc ./part.bcad',
  },
  cursor: {
    label: 'Cursor / Windsurf',
    lang: 'json',
    note: 'Add to .cursor/mcp.json to let your coding agent inspect and edit .bcad documents:',
    code: `{
  "mcpServers": {
    "barocss-cad": {
      "command": "node",
      "args": ["apps/cad-studio/scripts/cad-mcp.mjs", "--doc", "./part.bcad"]
    }
  }
}`,
  },
  webmcp: {
    label: 'Browser WebMCP',
    lang: 'text',
    note: 'Connect directly inside Chrome with zero local bridge:',
    code: `1. Open BaroCSS CAD Studio in your browser
2. Open the Chat panel and toggle WebMCP
3. Grant single-proposal scope (Box, Cylinder, Extrude, Hole, Shell)
4. Preview, Accept, or Reject changes in the Floating Proposal Bar`,
  },
};

async function copySnippet() {
  try {
    await navigator.clipboard.writeText(TABS[active.value].code);
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 1800);
  } catch {
    copied.value = false;
  }
}
</script>

<template>
  <div class="bc-mcp-box">
    <div class="bc-mcp-head">
      <div class="bc-mcp-tabs" role="tablist" aria-label="MCP client setup">
        <button
          v-for="(tab, id) in TABS"
          :key="id"
          type="button"
          role="tab"
          :aria-selected="active === id"
          :class="['bc-mcp-tab', { active: active === id }]"
          @click="active = id as TabId"
        >
          {{ tab.label }}
        </button>
      </div>
      <button type="button" class="bc-mcp-copy" @click="copySnippet">
        {{ copied ? 'Copied ✓' : 'Copy' }}
      </button>
    </div>
    <p class="bc-mcp-note">{{ TABS[active].note }}</p>
    <pre class="bc-mcp-pre"><code>{{ TABS[active].code }}</code></pre>
  </div>
</template>

<style scoped>
.bc-mcp-box {
  border: 1px solid var(--bc-stage-border);
  border-radius: 12px;
  background: #0d111a;
  color: #e2e8f0;
  overflow: hidden;
  text-align: left;
}
.bc-mcp-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  background: rgba(255, 255, 255, 0.03);
}
.bc-mcp-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
}
.bc-mcp-tab {
  padding: 5px 10px;
  border-radius: 7px;
  border: 1px solid transparent;
  background: transparent;
  color: #94a3b8;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.bc-mcp-tab.active {
  background: rgba(245, 158, 11, 0.16);
  border-color: rgba(245, 158, 11, 0.4);
  color: #fbbf24;
}
.bc-mcp-copy {
  padding: 4px 10px;
  border-radius: 6px;
  border: 1px solid rgba(255, 255, 255, 0.14);
  background: rgba(255, 255, 255, 0.05);
  color: #e2e8f0;
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.bc-mcp-copy:hover {
  border-color: #f59e0b;
  color: #fbbf24;
}
.bc-mcp-note {
  margin: 0;
  padding: 10px 14px 4px;
  font-size: 12px;
  color: #94a3b8;
}
.bc-mcp-pre {
  margin: 0;
  padding: 10px 14px 14px;
  overflow-x: auto;
  font-size: 12.5px;
  line-height: 1.55;
  color: #f8fafc;
  background: transparent;
}
</style>

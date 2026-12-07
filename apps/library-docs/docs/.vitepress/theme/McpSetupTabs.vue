<script setup lang="ts">
import { ref } from 'vue';

type TabId = 'init' | 'claude' | 'codex' | 'remote' | 'webmcp';

const active = ref<TabId>('init');
const copied = ref(false);

const TABS: Record<TabId, { label: string; lang: string; note: string; code: string }> = {
  init: {
    label: '1-Command Init',
    lang: 'bash',
    note: 'Install the official barocss-cad SKILL.md and register the stdio MCP server for Claude Code & Codex:',
    code: `barocss-cad init --client claude,codex \\
  --workspace ./parts --bridge-url http://127.0.0.1:52024
barocss-cad studio ./parts/bracket.bcad --port 52024`,
  },
  claude: {
    label: 'Claude Code',
    lang: 'json',
    note: 'Add to ~/.claude.json or project .mcp.json for structured B-rep tools + live Studio selection:',
    code: `{
  "mcpServers": {
    "barocss-cad": {
      "type": "stdio",
      "command": "barocss-cad",
      "args": ["mcp", "--structured", "--workspace", "./parts", "--bridge-url", "http://127.0.0.1:52024"]
    }
  }
}`,
  },
  codex: {
    label: 'OpenAI Codex',
    lang: 'toml',
    note: 'Add to ~/.codex/config.toml (written automatically by barocss-cad init --client codex):',
    code: `[mcp_servers.barocss_cad]
command = "barocss-cad"
args = ["mcp", "--structured", "--workspace", "./parts", "--bridge-url", "http://127.0.0.1:52024"]`,
  },
  remote: {
    label: 'Remote MCP (Cloud)',
    lang: 'bash',
    note: 'Self-host CAD Cloud with OAuth 2.1 PKCE, Streamable HTTP /mcp, and ChatGPT Apps SDK 3D widget:',
    code: `docker compose -f docker-compose.cloud.yml up --build -d
# Connect ChatGPT Apps / Claude Remote Connector to: https://<your-domain>/mcp`,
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

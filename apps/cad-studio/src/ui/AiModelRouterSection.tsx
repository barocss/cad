// Unified AI Model Selector, Local Model Discovery (Ollama/LM Studio),
// WebGPU Hardware Preflight Badge, and One-Click External MCP Config Copy.
import { useMemo, useState } from 'react';
import {
  buildExternalMcpConfigSnippets,
  byokProviderInfo,
  detectWebGpuCapability,
  discoverOpenAiCompatibleModels,
  effectiveByokBaseUrl,
  effectiveByokModel,
  type DiscoveredLocalModel,
  type ModelRoutingProfile,
  type StoredAiRuntimeSettings,
} from '../chat/aiRuntime';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

export interface AiModelRouterSectionProps {
  settings: StoredAiRuntimeSettings;
  onUpdateSettings(next: StoredAiRuntimeSettings): void;
}

export function AiModelRouterSection({
  settings,
  onUpdateSettings,
}: AiModelRouterSectionProps) {
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredLocalModel[]>([]);
  const [discoverMsg, setDiscoverMsg] = useState<string | null>(null);
  const [mcpFormat, setMcpFormat] = useState<'claude' | 'codex'>('claude');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const providerInfo = byokProviderInfo(settings.byok.provider);
  const activeModel = effectiveByokModel(settings.byok);
  const webgpu = useMemo(() => detectWebGpuCapability(), []);
  const snippets = useMemo(
    () => buildExternalMcpConfigSnippets({ bridgeUrl: 'http://127.0.0.1:52024' }),
    [],
  );

  const patchRouting = (patch: Partial<ModelRoutingProfile>) => {
    const merged: ModelRoutingProfile = {
      ...(settings.routing ?? {}),
      ...patch,
    };
    const cleaned: ModelRoutingProfile = {
      ...(merged.planningModel?.trim() ? { planningModel: merged.planningModel.trim() } : {}),
      ...(merged.fastEditModel?.trim() ? { fastEditModel: merged.fastEditModel.trim() } : {}),
      ...(merged.visionQaModel?.trim() ? { visionQaModel: merged.visionQaModel.trim() } : {}),
    };
    onUpdateSettings({
      ...settings,
      routing: Object.keys(cleaned).length ? cleaned : undefined,
    });
  };

  const applyPrimaryModel = (modelId: string) => {
    onUpdateSettings({
      ...settings,
      byok: { ...settings.byok, model: modelId },
    });
  };

  const handleDiscoverLocal = async () => {
    setDiscovering(true);
    setDiscoverMsg(null);
    const targetBase =
      settings.byok.provider === 'openai-compatible'
        ? effectiveByokBaseUrl(settings.byok)
        : 'http://127.0.0.1:11434/v1';
    const result = await discoverOpenAiCompatibleModels(
      targetBase,
      settings.byok.provider === 'openai-compatible' ? settings.byok.apiKey : undefined,
    );
    setDiscovering(false);
    if (!result.ok) {
      setDiscovered([]);
      setDiscoverMsg(result.error ?? 'No local models detected.');
      return;
    }
    setDiscovered(result.models);
    setDiscoverMsg(
      result.models.length
        ? `Found ${result.models.length} model${result.models.length === 1 ? '' : 's'}`
        : 'Server reachable (0 models installed)',
    );
  };

  const copySnippet = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(cur => (cur === key ? null : cur)), 1800);
    } catch {
      setCopiedKey('fallback');
    }
  };

  const presetChips = discovered.length
    ? discovered.map(m => m.id)
    : [...providerInfo.recommendedModels];

  const activeSnippet = mcpFormat === 'claude' ? snippets.claudeJson : snippets.codexToml;

  return (
    <>
      <div className="ai-runtime-section">
        <div className="ai-runtime-section-head">
          <span>Model Router</span>
          <span className={webgpu.supported ? 'ai-runtime-ok small' : 'muted small'} data-testid="webgpu-preflight-badge">
            {webgpu.label}
          </span>
        </div>

        <div className="ai-model-chip-row" aria-label="Recommended models">
          {presetChips.slice(0, 6).map(modelId => (
            <button
              key={modelId}
              type="button"
              className={'ai-model-chip' + (activeModel === modelId ? ' active' : '')}
              onClick={() => applyPrimaryModel(modelId)}
              title={`Use ${modelId}`}
            >
              {modelId}
            </button>
          ))}
        </div>

        <div className="ai-role-grid">
          <label className="ai-role-label" htmlFor="ai-role-planning">Planning</label>
          <Input
            id="ai-role-planning"
            type="text"
            aria-label="Planning model"
            placeholder={activeModel}
            value={settings.routing?.planningModel ?? ''}
            onChange={e => patchRouting({ planningModel: e.currentTarget.value })}
            className="min-w-0 h-7 text-[11px] mono"
          />

          <label className="ai-role-label" htmlFor="ai-role-fast">Fast Edit</label>
          <Input
            id="ai-role-fast"
            type="text"
            aria-label="Fast edit model"
            placeholder={activeModel}
            value={settings.routing?.fastEditModel ?? ''}
            onChange={e => patchRouting({ fastEditModel: e.currentTarget.value })}
            className="min-w-0 h-7 text-[11px] mono"
          />

          <label className="ai-role-label" htmlFor="ai-role-vision">Vision QA</label>
          <Input
            id="ai-role-vision"
            type="text"
            aria-label="Vision QA model"
            placeholder={activeModel}
            value={settings.routing?.visionQaModel ?? ''}
            onChange={e => patchRouting({ visionQaModel: e.currentTarget.value })}
            className="min-w-0 h-7 text-[11px] mono"
          />
        </div>

        <div className="ai-runtime-row">
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={discovering}
            onClick={() => { void handleDiscoverLocal(); }}
          >
            {discovering ? 'Detecting…' : 'Detect Ollama / Local'}
          </Button>
          {discoverMsg && (
            <span className="muted small truncate" data-testid="local-model-discovery-status">
              {discoverMsg}
            </span>
          )}
        </div>
      </div>

      <div className="ai-runtime-section">
        <div className="ai-runtime-section-head">
          <span>External MCP Clients</span>
          <div className="ai-mcp-tabs" role="tablist" aria-label="MCP config format">
            <button
              type="button"
              role="tab"
              aria-selected={mcpFormat === 'claude'}
              className={'ai-mcp-tab' + (mcpFormat === 'claude' ? ' active' : '')}
              onClick={() => setMcpFormat('claude')}
            >
              Claude
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mcpFormat === 'codex'}
              className={'ai-mcp-tab' + (mcpFormat === 'codex' ? ' active' : '')}
              onClick={() => setMcpFormat('codex')}
            >
              Codex
            </button>
          </div>
        </div>
        <pre className="ai-mcp-pre" data-testid="mcp-config-snippet">{activeSnippet}</pre>
        <div className="ai-runtime-row">
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => { void copySnippet('snippet', activeSnippet); }}
          >
            {copiedKey === 'snippet' ? 'Copied MCP Config' : 'Copy MCP Config'}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => { void copySnippet('init', snippets.initCli); }}
          >
            {copiedKey === 'init' ? 'Copied CLI' : 'Copy init CLI'}
          </Button>
        </div>
      </div>
    </>
  );
}

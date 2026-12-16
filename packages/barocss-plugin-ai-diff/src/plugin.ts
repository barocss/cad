/**
 * Official `@barocss/cad/plugin` SPI v3 manifest for `@barocss/plugin-ai-diff`.
 *
 * Depends strictly one-way on public `@barocss/cad` / `@barocss/cad/plugin` exports.
 */
import {
  PLUGIN_SPI_V3_VERSION,
  defineCadPluginV3,
  type CadPluginV3,
} from '@barocss/cad/plugin';
import {
  createDualScalar,
  evaluateWithGradients,
  optimizeParametricCadWithGradients,
} from './differentiable-brep.js';
import {
  STANDARD_MECHANICAL_30_PROMPTS,
  compileCopilotGraphToBrep,
  runCopilot30PromptBenchmark,
} from './ai-copilot-brep.js';
import {
  PROFILE_SIMILARITY_DESCRIPTOR_VERSION,
  buildProfileSimilarityIndex,
  queryProfileSimilarity,
} from './profile-similarity.js';

export const AI_DIFF_PLUGIN_ID = 'barocss.plugin.ai-diff' as const;
export const AI_DIFF_PLUGIN_VERSION = '0.5.34' as const;

export const AI_DIFF_ACTION_IDS = Object.freeze({
  differentiableOptimize: 'barocss.ai-diff.differentiable-optimize',
  copilotCompileBrep: 'barocss.ai-diff.copilot-compile-brep',
  profileSimilaritySearch: 'barocss.ai-diff.profile-similarity-search',
} as const);

export const AI_DIFF_VIEW_IDS = Object.freeze({
  differentiableLab: 'barocss.ai-diff.differentiable-view',
  copilotBench: 'barocss.ai-diff.copilot-view',
  similaritySearch: 'barocss.ai-diff.similarity-view',
} as const);

const DIFFERENTIABLE_EXPORTS = Object.freeze({
  createDualScalar,
  evaluateWithGradients,
  optimizeParametricCadWithGradients,
});

const COPILOT_EXPORTS = Object.freeze({
  compileCopilotGraphToBrep,
  STANDARD_MECHANICAL_30_PROMPTS,
  runCopilot30PromptBenchmark,
});

const SIMILARITY_EXPORTS = Object.freeze({
  PROFILE_SIMILARITY_DESCRIPTOR_VERSION,
  buildProfileSimilarityIndex,
  queryProfileSimilarity,
});

/**
 * Creates a fresh validated `CadPluginV3` definition for differentiable B-Rep,
 * AI copilot B-Rep compilation, and 2D profile similarity search.
 */
export function createAiDiffPlugin(): Readonly<CadPluginV3> {
  return defineCadPluginV3({
    apiVersion: PLUGIN_SPI_V3_VERSION,
    id: AI_DIFF_PLUGIN_ID,
    name: 'BaroCSS Differentiable B-Rep, AI Copilot & Profile Similarity',
    version: AI_DIFF_PLUGIN_VERSION,
    channel: 'stable',
    description: 'Forward-mode dual-number differentiable CAD Jacobians, AI copilot B-Rep compiler with checkBrep recovery, and 2D profile similarity search.',
    author: 'BaroCSS',
    permissions: ['brep:read'],
    contributes: {
      actions: [
        {
          id: AI_DIFF_ACTION_IDS.differentiableOptimize,
          label: 'Run Differentiable CAD Optimization',
          entities: ['body', 'empty'],
          group: 'ai-diff',
          priority: 30,
          channel: 'stable',
          execute: () => ({
            pluginId: AI_DIFF_PLUGIN_ID,
            capability: 'differentiable-brep',
            ready: true,
          }),
        },
        {
          id: AI_DIFF_ACTION_IDS.copilotCompileBrep,
          label: 'Compile Copilot Feature Graph to B-Rep',
          entities: ['body', 'empty'],
          group: 'ai-diff',
          priority: 20,
          channel: 'stable',
          execute: () => ({
            pluginId: AI_DIFF_PLUGIN_ID,
            capability: 'ai-copilot-brep',
            ready: true,
          }),
        },
        {
          id: AI_DIFF_ACTION_IDS.profileSimilaritySearch,
          label: 'Search Similar 2D Profiles',
          entities: ['sketch', 'face', 'empty'],
          group: 'ai-diff',
          priority: 10,
          channel: 'stable',
          execute: () => ({
            pluginId: AI_DIFF_PLUGIN_ID,
            capability: 'profile-similarity',
            ready: true,
          }),
        },
      ],
      views: [
        {
          id: AI_DIFF_VIEW_IDS.differentiableLab,
          slot: 'dock',
          label: 'Differentiable B-Rep Optimizer',
          order: 120,
          channel: 'stable',
          load: async () => DIFFERENTIABLE_EXPORTS,
        },
        {
          id: AI_DIFF_VIEW_IDS.copilotBench,
          slot: 'dock',
          label: 'AI Copilot B-Rep Compiler',
          order: 125,
          channel: 'stable',
          load: async () => COPILOT_EXPORTS,
        },
        {
          id: AI_DIFF_VIEW_IDS.similaritySearch,
          slot: 'inspector',
          label: 'Profile Similarity Index',
          order: 130,
          channel: 'stable',
          load: async () => SIMILARITY_EXPORTS,
        },
      ],
    },
  });
}

/** Pre-validated frozen singleton `CadPluginV3` manifest for `CadPluginHostV3.register(...)`. */
export const aiDiffPlugin: Readonly<CadPluginV3> = createAiDiffPlugin();

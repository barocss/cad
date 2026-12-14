/**
 * Official `@barocss/cad/plugin` SPI v3 manifest for `@barocss/plugin-mold-plastics`.
 *
 * Depends strictly one-way on public `@barocss/cad` / `@barocss/cad/plugin` exports.
 */
import {
  PLUGIN_SPI_V3_VERSION,
  defineCadPluginV3,
  type CadPluginV3,
} from '@barocss/cad/plugin';
import {
  buildMoldPartingAndShutOffs,
  buildMoldToolingSplit,
  classifyMoldFaces,
  extractPartingLine,
} from './mold-tooling-split.js';
import {
  HEAT_SET_INSERT_PRESETS,
  plasticLipGroove,
  plasticMountingBoss,
  plasticRibNetwork,
  plasticSnapCatch,
  plasticSnapFit,
} from './plastic-enclosure-suite.js';
import {
  analyzeDraftTangentChain,
  draftFromPartingLine,
  draftPreFilletedWalls,
  draftWallsNeutralPlane,
} from './general-draft-engine.js';

export const MOLD_PLASTICS_PLUGIN_ID = 'barocss.plugin.mold-plastics' as const;
export const MOLD_PLASTICS_PLUGIN_VERSION = '0.5.13' as const;

export const MOLD_PLASTICS_ACTION_IDS = Object.freeze({
  moldToolingSplit: 'barocss.mold-plastics.mold-tooling-split',
  plasticEnclosureDfm: 'barocss.mold-plastics.plastic-enclosure-dfm',
  generalDraftWalls: 'barocss.mold-plastics.general-draft-walls',
} as const);

export const MOLD_PLASTICS_VIEW_IDS = Object.freeze({
  moldTooling: 'barocss.mold-plastics.mold-tooling-view',
  plasticSuite: 'barocss.mold-plastics.plastic-suite-view',
  draftEngine: 'barocss.mold-plastics.draft-engine-view',
} as const);

const MOLD_EXPORTS = Object.freeze({
  classifyMoldFaces,
  extractPartingLine,
  buildMoldPartingAndShutOffs,
  buildMoldToolingSplit,
});

const PLASTICS_EXPORTS = Object.freeze({
  plasticRibNetwork,
  plasticMountingBoss,
  plasticSnapFit,
  plasticSnapCatch,
  plasticLipGroove,
  HEAT_SET_INSERT_PRESETS,
});

const DRAFT_EXPORTS = Object.freeze({
  analyzeDraftTangentChain,
  draftWallsNeutralPlane,
  draftFromPartingLine,
  draftPreFilletedWalls,
});

/**
 * Creates a fresh validated `CadPluginV3` definition for injection-mold tooling,
 * plastic enclosure DFM features, and general draft engineering.
 */
export function createMoldPlasticsPlugin(): Readonly<CadPluginV3> {
  return defineCadPluginV3({
    apiVersion: PLUGIN_SPI_V3_VERSION,
    id: MOLD_PLASTICS_PLUGIN_ID,
    name: 'BaroCSS Mold Tooling, Plastic Enclosures & Draft Engine',
    version: MOLD_PLASTICS_PLUGIN_VERSION,
    channel: 'stable',
    description: 'Injection-mold cavity/core/parting-line split, parametric plastic enclosure ribs/bosses/snap-fits/lip-grooves, and neutral-plane/parting-line/pre-filleted wall draft.',
    author: 'BaroCSS',
    permissions: ['brep:read'],
    contributes: {
      actions: [
        {
          id: MOLD_PLASTICS_ACTION_IDS.moldToolingSplit,
          label: 'Run Mold Cavity/Core Tooling Split',
          entities: ['body', 'face'],
          group: 'mold-plastics',
          priority: 30,
          channel: 'stable',
          execute: () => ({
            pluginId: MOLD_PLASTICS_PLUGIN_ID,
            capability: 'mold-tooling-split',
            ready: true,
          }),
        },
        {
          id: MOLD_PLASTICS_ACTION_IDS.plasticEnclosureDfm,
          label: 'Add Plastic Enclosure Feature',
          entities: ['face', 'body'],
          group: 'mold-plastics',
          priority: 20,
          channel: 'stable',
          execute: () => ({
            pluginId: MOLD_PLASTICS_PLUGIN_ID,
            capability: 'plastic-enclosure-suite',
            ready: true,
          }),
        },
        {
          id: MOLD_PLASTICS_ACTION_IDS.generalDraftWalls,
          label: 'Draft Walls (Neutral / Parting / Pre-Filleted)',
          entities: ['face', 'edge'],
          group: 'mold-plastics',
          priority: 10,
          channel: 'stable',
          execute: () => ({
            pluginId: MOLD_PLASTICS_PLUGIN_ID,
            capability: 'general-draft-engine',
            ready: true,
          }),
        },
      ],
      views: [
        {
          id: MOLD_PLASTICS_VIEW_IDS.moldTooling,
          slot: 'dock',
          label: 'Mold Tooling Split',
          order: 140,
          channel: 'stable',
          load: async () => MOLD_EXPORTS,
        },
        {
          id: MOLD_PLASTICS_VIEW_IDS.plasticSuite,
          slot: 'dock',
          label: 'Plastic Enclosure Features',
          order: 145,
          channel: 'stable',
          load: async () => PLASTICS_EXPORTS,
        },
        {
          id: MOLD_PLASTICS_VIEW_IDS.draftEngine,
          slot: 'inspector',
          label: 'General Draft Engine',
          order: 150,
          channel: 'stable',
          load: async () => DRAFT_EXPORTS,
        },
      ],
    },
  });
}

/** Pre-validated frozen singleton `CadPluginV3` manifest for `CadPluginHostV3.register(...)`. */
export const moldPlasticsPlugin: Readonly<CadPluginV3> = createMoldPlasticsPlugin();

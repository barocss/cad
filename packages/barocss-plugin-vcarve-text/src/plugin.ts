/**
 * Official `@barocss/cad/plugin` SPI v3 manifest for `@barocss/plugin-vcarve-text`.
 */
import {
  PLUGIN_SPI_V3_VERSION,
  defineCadPluginV3,
  type CadPluginV3,
} from '@barocss/cad/plugin';
import {
  buildEquationSurface3D,
  buildMedialAxisVCarve,
} from './equation-surface-vcarve.js';
import {
  explodeTextContours,
  extrudeExplodedText,
} from './explode-text.js';

export const VCARVE_TEXT_PLUGIN_ID = 'barocss.plugin.vcarve-text' as const;
export const VCARVE_TEXT_PLUGIN_VERSION = '0.5.39' as const;

export const VCARVE_TEXT_ACTION_IDS = Object.freeze({
  equationSurface: 'barocss.vcarve-text.equation-surface',
  medialAxisVCarve: 'barocss.vcarve-text.medial-axis-vcarve',
  explodeText: 'barocss.vcarve-text.explode-text',
} as const);

export const VCARVE_TEXT_VIEW_IDS = Object.freeze({
  equationVCarve: 'barocss.vcarve-text.equation-vcarve-view',
  textExtrude: 'barocss.vcarve-text.text-extrude-view',
} as const);

const EQUATION_VCARVE_EXPORTS = Object.freeze({
  buildEquationSurface3D,
  buildMedialAxisVCarve,
});

const EXPLODE_TEXT_EXPORTS = Object.freeze({
  explodeTextContours,
  extrudeExplodedText,
});

export function createVcarveTextPlugin(): Readonly<CadPluginV3> {
  return defineCadPluginV3({
    apiVersion: PLUGIN_SPI_V3_VERSION,
    id: VCARVE_TEXT_PLUGIN_ID,
    name: 'BaroCSS Equation Surfaces, V-Carve & 3D Text',
    version: VCARVE_TEXT_PLUGIN_VERSION,
    channel: 'stable',
    description: 'Parametric equation-driven 3D NURBS surfaces, medial-axis V-carve engraving, and exploded 3D text contour extrusion.',
    author: 'BaroCSS',
    permissions: ['brep:read'],
    contributes: {
      actions: [
        {
          id: VCARVE_TEXT_ACTION_IDS.equationSurface,
          label: 'Build 3D Equation Surface',
          entities: ['empty', 'body'],
          group: 'vcarve-text',
          priority: 30,
          channel: 'stable',
          execute: () => ({
            pluginId: VCARVE_TEXT_PLUGIN_ID,
            capability: 'equation-surface-3d',
            ready: true,
          }),
        },
        {
          id: VCARVE_TEXT_ACTION_IDS.medialAxisVCarve,
          label: 'Generate Medial-Axis V-Carve',
          entities: ['face', 'body'],
          group: 'vcarve-text',
          priority: 20,
          channel: 'stable',
          execute: () => ({
            pluginId: VCARVE_TEXT_PLUGIN_ID,
            capability: 'medial-axis-vcarve',
            ready: true,
          }),
        },
        {
          id: VCARVE_TEXT_ACTION_IDS.explodeText,
          label: 'Explode & Extrude 3D Text Contours',
          entities: ['empty', 'face'],
          group: 'vcarve-text',
          priority: 10,
          channel: 'stable',
          execute: () => ({
            pluginId: VCARVE_TEXT_PLUGIN_ID,
            capability: 'explode-text',
            ready: true,
          }),
        },
      ],
      views: [
        {
          id: VCARVE_TEXT_VIEW_IDS.equationVCarve,
          slot: 'dock',
          label: 'Equation Surface & V-Carve',
          order: 180,
          channel: 'stable',
          load: async () => EQUATION_VCARVE_EXPORTS,
        },
        {
          id: VCARVE_TEXT_VIEW_IDS.textExtrude,
          slot: 'inspector',
          label: 'Exploded 3D Text Inspector',
          order: 185,
          channel: 'stable',
          load: async () => EXPLODE_TEXT_EXPORTS,
        },
      ],
    },
  });
}

export const vcarveTextPlugin: Readonly<CadPluginV3> = createVcarveTextPlugin();

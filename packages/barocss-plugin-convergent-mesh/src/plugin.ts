/**
 * Official `@barocss/cad/plugin` SPI v3 manifest for `@barocss/plugin-convergent-mesh`.
 */
import {
  PLUGIN_SPI_V3_VERSION,
  defineCadPluginV3,
  type CadPluginV3,
} from '@barocss/cad/plugin';
import {
  applyConvergentMeshFeature,
  meshToBrep,
} from './convergent-mesh-brep.js';
import {
  detectPointCloudFormat,
  indexPointCloud,
  readPointCloud,
} from './point-cloud.js';

export const CONVERGENT_MESH_PLUGIN_ID = 'barocss.plugin.convergent-mesh' as const;
export const CONVERGENT_MESH_PLUGIN_VERSION = '0.5.19' as const;

export const CONVERGENT_MESH_ACTION_IDS = Object.freeze({
  meshToBrep: 'barocss.convergent-mesh.mesh-to-brep',
  convergentFeature: 'barocss.convergent-mesh.apply-feature',
  pointCloudImport: 'barocss.convergent-mesh.import-point-cloud',
} as const);

export const CONVERGENT_MESH_VIEW_IDS = Object.freeze({
  reverseEngineering: 'barocss.convergent-mesh.reverse-engineering-view',
  pointCloudInspector: 'barocss.convergent-mesh.point-cloud-view',
} as const);

const CONVERGENT_EXPORTS = Object.freeze({
  meshToBrep,
  applyConvergentMeshFeature,
});

const POINT_CLOUD_EXPORTS = Object.freeze({
  detectPointCloudFormat,
  readPointCloud,
  indexPointCloud,
});

export function createConvergentMeshPlugin(): Readonly<CadPluginV3> {
  return defineCadPluginV3({
    apiVersion: PLUGIN_SPI_V3_VERSION,
    id: CONVERGENT_MESH_PLUGIN_ID,
    name: 'BaroCSS Convergent Mesh & Point Cloud',
    version: CONVERGENT_MESH_PLUGIN_VERSION,
    channel: 'stable',
    description: '3D scan mesh-to-B-Rep reverse engineering, convergent B-Rep x Mesh features, and PLY/XYZ/PTS/E57 point cloud IO.',
    author: 'BaroCSS',
    permissions: ['brep:read'],
    contributes: {
      actions: [
        {
          id: CONVERGENT_MESH_ACTION_IDS.meshToBrep,
          label: 'Convert Scan Mesh to Analytic B-Rep',
          entities: ['body', 'empty'],
          group: 'convergent-mesh',
          priority: 30,
          channel: 'stable',
          execute: () => ({
            pluginId: CONVERGENT_MESH_PLUGIN_ID,
            capability: 'mesh-to-brep',
            ready: true,
          }),
        },
        {
          id: CONVERGENT_MESH_ACTION_IDS.convergentFeature,
          label: 'Apply Convergent Mesh Feature',
          entities: ['body', 'face'],
          group: 'convergent-mesh',
          priority: 20,
          channel: 'stable',
          execute: () => ({
            pluginId: CONVERGENT_MESH_PLUGIN_ID,
            capability: 'convergent-mesh-feature',
            ready: true,
          }),
        },
        {
          id: CONVERGENT_MESH_ACTION_IDS.pointCloudImport,
          label: 'Import & Index Point Cloud',
          entities: ['empty'],
          group: 'convergent-mesh',
          priority: 10,
          channel: 'stable',
          execute: () => ({
            pluginId: CONVERGENT_MESH_PLUGIN_ID,
            capability: 'point-cloud-io',
            ready: true,
          }),
        },
      ],
      views: [
        {
          id: CONVERGENT_MESH_VIEW_IDS.reverseEngineering,
          slot: 'dock',
          label: 'Scan-to-B-Rep Reverse Engineering',
          order: 160,
          channel: 'stable',
          load: async () => CONVERGENT_EXPORTS,
        },
        {
          id: CONVERGENT_MESH_VIEW_IDS.pointCloudInspector,
          slot: 'inspector',
          label: 'Point Cloud Inspector',
          order: 165,
          channel: 'stable',
          load: async () => POINT_CLOUD_EXPORTS,
        },
      ],
    },
  });
}

export const convergentMeshPlugin: Readonly<CadPluginV3> = createConvergentMeshPlugin();

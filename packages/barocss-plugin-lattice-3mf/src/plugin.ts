/**
 * Official `@barocss/cad/plugin` SPI v3 manifest for `@barocss/plugin-lattice-3mf`.
 */
import {
  PLUGIN_SPI_V3_VERSION,
  defineCadPluginV3,
  type CadPluginV3,
} from '@barocss/cad/plugin';
import {
  analyzeAmManifoldAndSupports,
  analyzeAmPrintability,
  build3mfModelXml,
  build3mfPackageFiles,
  evaluateTpmsField,
  generateTpmsLatticeMesh,
  runSimpTopologyOptimization2D,
} from './tpms-lattice-3mf.js';
import {
  marchingTetrahedra,
  voxelDepth,
  voxelInsideFlags,
} from './voxel-field.js';
import { meshClearance } from './mesh-clearance.js';

export const LATTICE_3MF_PLUGIN_ID = 'barocss.plugin.lattice-3mf' as const;
export const LATTICE_3MF_PLUGIN_VERSION = '0.5.22' as const;

export const LATTICE_3MF_ACTION_IDS = Object.freeze({
  tpmsLattice: 'barocss.lattice-3mf.generate-tpms',
  export3mf: 'barocss.lattice-3mf.export-3mf',
  meshClearance: 'barocss.lattice-3mf.mesh-clearance',
} as const);

export const LATTICE_3MF_VIEW_IDS = Object.freeze({
  tpmsDesigner: 'barocss.lattice-3mf.tpms-designer-view',
  voxelClearance: 'barocss.lattice-3mf.voxel-clearance-view',
} as const);

const TPMS_3MF_EXPORTS = Object.freeze({
  evaluateTpmsField,
  generateTpmsLatticeMesh,
  analyzeAmPrintability,
  analyzeAmManifoldAndSupports,
  runSimpTopologyOptimization2D,
  build3mfModelXml,
  build3mfPackageFiles,
});

const VOXEL_CLEARANCE_EXPORTS = Object.freeze({
  voxelInsideFlags,
  voxelDepth,
  marchingTetrahedra,
  meshClearance,
});

export function createLattice3mfPlugin(): Readonly<CadPluginV3> {
  return defineCadPluginV3({
    apiVersion: PLUGIN_SPI_V3_VERSION,
    id: LATTICE_3MF_PLUGIN_ID,
    name: 'BaroCSS TPMS Lattice, Voxel Field & 3MF',
    version: LATTICE_3MF_PLUGIN_VERSION,
    channel: 'stable',
    description: 'TPMS cellular lattices, additive manufacturing DFM & 3MF export, voxel marching tetrahedra, and exact mesh clearance.',
    author: 'BaroCSS',
    permissions: ['brep:read'],
    contributes: {
      actions: [
        {
          id: LATTICE_3MF_ACTION_IDS.tpmsLattice,
          label: 'Generate TPMS Cellular Lattice',
          entities: ['body', 'empty'],
          group: 'lattice-3mf',
          priority: 30,
          channel: 'stable',
          execute: () => ({
            pluginId: LATTICE_3MF_PLUGIN_ID,
            capability: 'tpms-lattice',
            ready: true,
          }),
        },
        {
          id: LATTICE_3MF_ACTION_IDS.export3mf,
          label: 'Export Additive 3MF Package',
          entities: ['body'],
          group: 'lattice-3mf',
          priority: 20,
          channel: 'stable',
          execute: () => ({
            pluginId: LATTICE_3MF_PLUGIN_ID,
            capability: 'export-3mf',
            ready: true,
          }),
        },
        {
          id: LATTICE_3MF_ACTION_IDS.meshClearance,
          label: 'Measure Exact Mesh Clearance',
          entities: ['body'],
          group: 'lattice-3mf',
          priority: 10,
          channel: 'stable',
          execute: () => ({
            pluginId: LATTICE_3MF_PLUGIN_ID,
            capability: 'mesh-clearance',
            ready: true,
          }),
        },
      ],
      views: [
        {
          id: LATTICE_3MF_VIEW_IDS.tpmsDesigner,
          slot: 'dock',
          label: 'TPMS Lattice & 3MF Studio',
          order: 170,
          channel: 'stable',
          load: async () => TPMS_3MF_EXPORTS,
        },
        {
          id: LATTICE_3MF_VIEW_IDS.voxelClearance,
          slot: 'inspector',
          label: 'Voxel & Clearance Inspector',
          order: 175,
          channel: 'stable',
          load: async () => VOXEL_CLEARANCE_EXPORTS,
        },
      ],
    },
  });
}

export const lattice3mfPlugin: Readonly<CadPluginV3> = createLattice3mfPlugin();

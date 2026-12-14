/**
 * `@barocss/plugin-lattice-3mf` — TPMS cellular lattices, additive manufacturing
 * DFM & 3MF packaging, voxel fields / marching tetrahedra, and exact mesh clearance.
 */
export {
  evaluateTpmsField,
  generateTpmsLatticeMesh,
  analyzeAmPrintability,
  analyzeAmManifoldAndSupports,
  runSimpTopologyOptimization2D,
  build3mfModelXml,
  build3mfPackageFiles,
  type TpmsKind,
  type TpmsSolidMode,
  type TpmsLatticeSpec,
  type IndexedTriangleMesh3D,
  type TpmsLatticeResult,
  type AmPrintabilityOptions,
  type AmPrintabilityReport,
  type AmTreeSupportNode,
  type AmManifoldDfmReport,
  type SimpTopoOptSpec,
  type SimpTopoOptResult,
  type ThreeMfBeamSpec,
  type ThreeMfBeamLatticeInput,
  type ThreeMfBaseMaterial,
  type ThreeMfObjectInput,
  type ThreeMfBuildOptions,
  type ThreeMfPackageFiles,
} from './tpms-lattice-3mf.js';

export {
  voxelInsideFlags,
  voxelDepth,
  marchingTetrahedra,
  voxelNode,
  VOXEL_CORNERS,
  VOXEL_TETRAHEDRA,
  type VoxelField,
  type VoxelPoint,
} from './voxel-field.js';

export {
  meshClearance,
  type MeshClearance,
  type MeshClearanceOptions,
} from './mesh-clearance.js';

export {
  LATTICE_3MF_PLUGIN_ID,
  LATTICE_3MF_PLUGIN_VERSION,
  LATTICE_3MF_ACTION_IDS,
  LATTICE_3MF_VIEW_IDS,
  createLattice3mfPlugin,
  lattice3mfPlugin,
} from './plugin.js';

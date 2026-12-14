// Single source of truth lives in `@barocss/cad/mesh` (Layer 0 mesh primitive); re-exported here for `@barocss/plugin-lattice-3mf` convenience.
export {
  voxelInsideFlags,
  voxelDepth,
  marchingTetrahedra,
  voxelNode,
  VOXEL_CORNERS,
  VOXEL_TETRAHEDRA,
  type VoxelField,
  type VoxelPoint,
} from '@barocss/cad/mesh';

// Runtime extension bootstrapper registering optional `@barocss/plugin-*` capabilities
// into `@barocss/cad-model/util/extensions` so `@barocss/cad-model` stays 100% decoupled
// from concrete plugin packages (#4852).
import { EXTENSION_KEYS, hasExtension, registerExtension } from '@barocss/cad-model/util/extensions';
import {
  buildProfileSimilarityIndex,
  compileCopilotGraphToBrep,
  queryProfileSimilarity,
  runCopilot30PromptBenchmark,
} from '@barocss/plugin-ai-diff';
import { readPointCloud } from '@barocss/plugin-convergent-mesh';
import {
  analyzeAmManifoldAndSupports,
  build3mfPackageFiles,
  evaluateTpmsField,
  generateTpmsLatticeMesh,
  runSimpTopologyOptimization2D,
} from '@barocss/plugin-lattice-3mf';
import { explodeTextContours } from '@barocss/plugin-vcarve-text';

export function registerDefaultCliExtensions(): void {
  if (!hasExtension(EXTENSION_KEYS.aiDiff)) {
    registerExtension(EXTENSION_KEYS.aiDiff, {
      compileCopilotGraphToBrep,
      runCopilot30PromptBenchmark,
      buildProfileSimilarityIndex,
      queryProfileSimilarity,
    });
  }
  if (!hasExtension(EXTENSION_KEYS.convergentMesh)) {
    registerExtension(EXTENSION_KEYS.convergentMesh, {
      readPointCloud,
    });
  }
  if (!hasExtension(EXTENSION_KEYS.lattice3mf)) {
    registerExtension(EXTENSION_KEYS.lattice3mf, {
      evaluateTpmsField,
      generateTpmsLatticeMesh,
      analyzeAmManifoldAndSupports,
      runSimpTopologyOptimization2D,
      build3mfPackageFiles,
    });
  }
  if (!hasExtension(EXTENSION_KEYS.vcarveText)) {
    registerExtension(EXTENSION_KEYS.vcarveText, {
      explodeTextContours,
    });
  }
}

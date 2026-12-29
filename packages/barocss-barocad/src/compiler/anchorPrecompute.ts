import { cloneEnvWithSymbols } from '../expr.js';
import type { BarocadAnchorSpec } from '../types.js';
import { buildPreviewEnvWithDecls, parseAnchorLine, transformAnchor } from './anchorHelpers.js';
import {
  instantiateAssemblyAndRepeats,
  MAX_TOTAL_INSTANCES,
  type PartitionedBarocadSource,
} from './assemblyAndRepeat.js';
import { tryEmitParamLetOrFnDeclaration } from './paramAndFormulaDeclarations.js';

/**
 * Pre-evaluates named `anchor` declarations inside `part:` and `subassembly:` templates across
 * all placed/unplaced/mirrored/patterned instances so top-level geometry (`strut`, `pipe`,
 * `flex_pipe`, `frame`, etc.) can reference `<alias>.<anchorName>` regardless of statement order.
 */
export function precomputePlacedAnchors(
  partitioned: PartitionedBarocadSource,
  baseTopEnv: Readonly<Record<string, number>>,
  anchorsOut: Map<string, BarocadAnchorSpec>,
  maxTotalInstances: number = MAX_TOTAL_INSTANCES,
): void {
  const hasTopAnchor = partitioned.topLevelLines.some((l) => /^anchor\b/i.test(l.text));
  const hasTemplateAnchor =
    partitioned.partOrder.some((p) => p.bodyLines.some((l) => /^anchor\b/i.test(l.text))) ||
    partitioned.subassemblyOrder.some((s) => s.anchors.length > 0);
  if (!hasTemplateAnchor && !hasTopAnchor) return;

  const previewEnv = buildPreviewEnvWithDecls(baseTopEnv, partitioned.topLevelLines, false);
  if (hasTopAnchor) {
    const localTop = new Map<string, BarocadAnchorSpec>();
    for (const line of partitioned.topLevelLines) {
      if (!/^anchor\b/i.test(line.text)) continue;
      try {
        const { name, def } = parseAnchorLine(line.text, previewEnv, localTop, { anchors: anchorsOut });
        localTop.set(name, def);
        anchorsOut.set(name, def);
      } catch {
        // Authoritative diagnostics are emitted at exact source lines during the main pass.
      }
    }
  }
  const partRawAnchors = new Map<string, Map<string, BarocadAnchorSpec>>();
  for (const part of partitioned.partOrder) {
    const partEnv = cloneEnvWithSymbols(previewEnv);
    const declared = new Set<string>();
    const dummyParamEnv: Record<string, number> = {};
    const local = new Map<string, BarocadAnchorSpec>();
    for (const line of part.bodyLines) {
      try {
        if (tryEmitParamLetOrFnDeclaration(line.text, true, partEnv, dummyParamEnv, declared, [])) {
          continue;
        }
        if (/^anchor\b/i.test(line.text)) {
          const { name, def } = parseAnchorLine(line.text, partEnv, local);
          local.set(name, def);
        }
      } catch {
        // Authoritative diagnostics are emitted at exact source lines during the main pass.
      }
    }
    if (local.size > 0) partRawAnchors.set(part.name, local);
  }

  instantiateAssemblyAndRepeats(
    partitioned,
    previewEnv,
    new Map(),
    [],
    [],
    () => {},
    undefined,
    maxTotalInstances,
    {
      anchorsOut,
      ignoreMissingMaterials: true,
      validateSubassemblyAnchors: false,
      onPartPose: (partName, instancePrefix, rot, at, mirror) => {
        const local = partRawAnchors.get(partName);
        if (!local) return;
        for (const [name, def] of local) {
          try {
            anchorsOut.set(`${instancePrefix}.${name}`, transformAnchor(def, rot, at, mirror));
          } catch {
            // Degenerate transform diagnostics surface during main pass if any.
          }
        }
      },
    },
  );
}

// #1638: Strict stable-key resolution for persisted named body selections in CAD Studio.
// Recall never mutates geometry, visibility, camera, or feature history, never unhides hidden bodies,
// and never substitutes a renamed or newly added body that happens to share a display name.
import { lookOf } from '@barocss/cad-model/app/bodies';
import type { NamedBodySelection } from '@barocss/cad-model/engine';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { bodyKeyFor } from '@barocss/cad-model/engine/ids';

export interface NamedBodySelectionResolution {
  readonly resolvedIndices: number[];
  readonly resolvedKeys: string[];
  readonly hiddenKeys: string[];
  readonly missingKeys: string[];
  readonly ambiguousKeys: string[];
  readonly complete: boolean;
}

export function allocateNamedSelectionId(existing: readonly Pick<NamedBodySelection, 'id'>[]): string {
  let maxSerial = 0;
  for (const item of existing) {
    const match = /^sel-(\d+)$/.exec(item.id);
    if (match) maxSerial = Math.max(maxSerial, Number(match[1]));
  }
  return `sel-${maxSerial + 1}`;
}

export function resolveNamedBodySelection(
  selection: Pick<NamedBodySelection, 'bodyKeys'>,
  doc: StudioDoc,
  bodies: readonly BodyResult[],
): NamedBodySelectionResolution {
  const counts = new Map<string, number>();
  const indexByKey = new Map<string, number>();
  bodies.forEach((body, index) => {
    counts.set(body.key, (counts.get(body.key) ?? 0) + 1);
    if (!indexByKey.has(body.key)) indexByKey.set(body.key, index);
  });

  const resolvedIndices: number[] = [];
  const resolvedKeys: string[] = [];
  const hiddenKeys: string[] = [];
  const missingKeys: string[] = [];
  const ambiguousKeys: string[] = [];

  for (const key of selection.bodyKeys) {
    const count = counts.get(key) ?? 0;
    if (count === 0) {
      missingKeys.push(key);
      continue;
    }
    if (count > 1 || key.includes('/')) {
      ambiguousKeys.push(key);
      continue;
    }
    const index = indexByKey.get(key)!;
    const body = bodies[index];
    const ref = body.ref;
    const output = doc.outputs[key];
    if (!ref || !Number.isInteger(ref.node) || ref.node < 0 || !doc.nodes[ref.node]
      || !output || output.node !== ref.node || output.side !== ref.side
      || bodyKeyFor(doc.nodes, ref.node, ref.side) !== key) {
      ambiguousKeys.push(key);
      continue;
    }
    if (lookOf(doc, body).hidden) {
      hiddenKeys.push(key);
      continue;
    }
    resolvedIndices.push(index);
    resolvedKeys.push(key);
  }

  return {
    resolvedIndices,
    resolvedKeys,
    hiddenKeys,
    missingKeys,
    ambiguousKeys,
    complete: hiddenKeys.length === 0 && missingKeys.length === 0 && ambiguousKeys.length === 0,
  };
}

export function formatNamedSelectionFeedback(
  name: string,
  resolution: NamedBodySelectionResolution,
): string {
  const parts: string[] = [];
  if (resolution.resolvedKeys.length > 0) {
    parts.push(`Selected ${resolution.resolvedKeys.length} bod${resolution.resolvedKeys.length === 1 ? 'y' : 'ies'} from "${name}".`);
  } else {
    parts.push(`No visible bodies to select from "${name}".`);
  }
  if (resolution.hiddenKeys.length > 0) {
    parts.push(`Hidden (kept hidden): ${resolution.hiddenKeys.join(', ')}.`);
  }
  if (resolution.missingKeys.length > 0) {
    parts.push(`Missing: ${resolution.missingKeys.join(', ')}.`);
  }
  if (resolution.ambiguousKeys.length > 0) {
    parts.push(`Ambiguous: ${resolution.ambiguousKeys.join(', ')}.`);
  }
  return parts.join(' ');
}

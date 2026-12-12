import {
  captureSemanticEntitySignature,
  healBrokenSemanticReferencesBatch,
  type Brep,
  type KernelDiagnostic,
  type SemanticEntityInvariantSignature,
  type SemanticTnpEntityKind,
  type SemanticTnpHealOptions,
  type SemanticTnpHealReceipt,
} from '@barocss/cad';

export interface FeatureReferenceBinding {
  readonly featureId: string;
  readonly paramPath: string;
  readonly kind: SemanticTnpEntityKind;
  readonly entityRef: string;
  readonly signature: SemanticEntityInvariantSignature;
}

export interface FeatureReferenceHealItem {
  readonly binding: FeatureReferenceBinding;
  readonly receipt: SemanticTnpHealReceipt;
  readonly applied: boolean;
  readonly nextEntityRef: string;
  readonly requiresReview: boolean;
}

export interface FeatureTreeTnpHealReport {
  readonly items: readonly FeatureReferenceHealItem[];
  readonly updatedBindings: readonly FeatureReferenceBinding[];
  readonly diagnostics: readonly KernelDiagnostic[];
  readonly reviewQueue: readonly FeatureReferenceHealItem[];
  readonly summary: {
    readonly total: number;
    readonly exactMatch: number;
    readonly autoHealed: number;
    readonly needsReview: number;
    readonly unrecoverable: number;
  };
}

/**
 * Captures a persistent geometric-invariant binding for a downstream feature's face or edge reference.
 */
export function captureFeatureReferenceBinding(
  brep: Brep,
  featureId: string,
  paramPath: string,
  kind: SemanticTnpEntityKind,
  entityRef: string,
): FeatureReferenceBinding | null {
  const signature = captureSemanticEntitySignature(brep, kind, entityRef);
  if (!signature) return null;
  return {
    featureId,
    paramPath,
    kind,
    entityRef: signature.entityName ?? signature.entityId,
    signature,
  };
}

/**
 * Automatically heals broken downstream feature-tree face/edge references against an updated B-Rep,
 * returning updated bindings, Studio 1-click review items, and structured `KernelDiagnostic` receipts.
 */
export function healFeatureTreeReferences(
  bindings: readonly FeatureReferenceBinding[],
  nextBrep: Brep,
  options: SemanticTnpHealOptions = {},
): FeatureTreeTnpHealReport {
  const signatures = bindings.map(b => b.signature);
  const batch = healBrokenSemanticReferencesBatch(nextBrep, signatures, options);

  const items: FeatureReferenceHealItem[] = [];
  const updatedBindings: FeatureReferenceBinding[] = [];
  const reviewQueue: FeatureReferenceHealItem[] = [];
  const diagnostics: KernelDiagnostic[] = [];

  for (let i = 0; i < bindings.length; i++) {
    const binding = bindings[i];
    const receipt = batch.receipts[i];
    const resolvedRef = receipt.reboundEntityName ?? receipt.reboundEntityId;
    const applied =
      resolvedRef !== null &&
      (receipt.status === 'exact-match' || receipt.status === 'auto-healed');
    const requiresReview = receipt.status === 'needs-review' || receipt.status === 'unrecoverable';
    const nextEntityRef = applied && resolvedRef ? resolvedRef : binding.entityRef;

    const enrichedDiagnostic: KernelDiagnostic = {
      ...receipt.diagnostic,
      context: {
        ...(receipt.diagnostic.context ?? {}),
        featureId: binding.featureId,
        paramPath: binding.paramPath,
      },
    };
    diagnostics.push(enrichedDiagnostic);

    const item: FeatureReferenceHealItem = {
      binding,
      receipt: { ...receipt, diagnostic: enrichedDiagnostic },
      applied,
      nextEntityRef,
      requiresReview,
    };
    items.push(item);
    if (requiresReview) reviewQueue.push(item);

    if (applied && resolvedRef) {
      const refreshedSig = captureSemanticEntitySignature(nextBrep, binding.kind, resolvedRef);
      updatedBindings.push({
        ...binding,
        entityRef: resolvedRef,
        signature: refreshedSig ?? binding.signature,
      });
    } else {
      updatedBindings.push(binding);
    }
  }

  return {
    items,
    updatedBindings,
    diagnostics,
    reviewQueue,
    summary: batch.summary,
  };
}

/**
 * Applies a Studio 1-click user acceptance (or manual override) for a pending `needs-review`
 * semantic TNP heal item onto a feature binding list.
 */
export function acceptSemanticHealItem(
  bindings: readonly FeatureReferenceBinding[],
  item: FeatureReferenceHealItem,
  nextBrep: Brep,
  overrideEntityRef?: string,
): readonly FeatureReferenceBinding[] {
  const chosenRef =
    overrideEntityRef ??
    item.receipt.reboundEntityName ??
    item.receipt.reboundEntityId;
  if (!chosenRef) return bindings;

  const refreshedSig = captureSemanticEntitySignature(nextBrep, item.binding.kind, chosenRef);
  return bindings.map(b => {
    if (b.featureId === item.binding.featureId && b.paramPath === item.binding.paramPath) {
      return {
        ...b,
        entityRef: chosenRef,
        signature: refreshedSig ?? b.signature,
      };
    }
    return b;
  });
}

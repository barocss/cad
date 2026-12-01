// Private Studio preparation state. Bytes stay here until the explicit download action.
import type { StudioStep, StudioStepRootScope } from '@barocss/cad-model/engine/evaluate';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
export type StepMeshes = 'auto' | 'tessellated' | 'planar';
export interface StepOwner { doc: StudioDoc; shown: StudioDoc; evaluated: StudioDoc; name: string; fresh: boolean; hasBody: boolean; hasMeshes: boolean; hasVisibleMeshes: boolean }
export interface StepPreview {
  name: string;
  meshes: StepMeshes;
  rootScope: StudioStepRootScope;
  hasMeshes: boolean;
  stage: 'preparing' | 'ready' | 'error';
  profile: string;
  losses: readonly string[];
  omittedRootDatums?: StudioStep['omittedRootDatums'];
  source?: string;
  error?: string;
  size?: number;
  scope?: StudioStep['scope'];
}
type StepResult = Pick<StudioStep, 'text' | 'omitted' | 'omittedRootDatums'> & { source?: string; scope?: StudioStep['scope'] } | { error: string };
interface Options {
  current(): StepOwner;
  step(doc: StudioDoc, name: string, meshes: StepMeshes, rootScope: StudioStepRootScope): Promise<StepResult>;
  changed(value: StepPreview | null): void;
  notice(hint: string): void;
  download(bytes: Uint8Array, name: string, doc: StudioDoc): void;
}
function sameOwner(a: StepOwner, b: StepOwner): boolean { return b.fresh && b.hasBody && a.doc === b.doc && a.evaluated === b.evaluated && a.shown === b.shown && a.name === b.name; }
function profile(text: string): string {
  const schema = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/.exec(text)?.[1] ?? '';
  const assembly = text.includes('NEXT_ASSEMBLY_USAGE_OCCURRENCE');
  if (schema.startsWith('AP242_')) return assembly ? 'STEP AP242 · assembly · mm' : 'STEP AP242 · tessellated or mixed geometry · mm';
  if (schema.startsWith('AUTOMOTIVE_DESIGN')) return assembly ? 'STEP AP214 · B-rep assembly · mm' : 'STEP AP214 · B-rep geometry · mm';
  return 'STEP geometry · mm';
}
export function createStepPreparation(options: Options) {
  let generation = 0, captured: StepOwner | null = null, bytes: Uint8Array | null = null;
  let preview: StepPreview | null = null;
  const publish = (value: StepPreview | null) => { preview = value; options.changed(value); };
  const discard = () => { generation++; captured = null; bytes = null; preview = null; };
  const cancel = () => { discard(); options.changed(null); };
  const reconcile = () => { if (captured && !sameOwner(captured, options.current())) cancel(); };
  const prepare = async (meshes: StepMeshes = 'auto', rootScope: StudioStepRootScope = 'all') => {
    discard(); const owner = options.current(), ticket = generation;
    if (!owner.fresh || !owner.hasBody) { options.changed(null); options.notice(!owner.fresh ? 'Wait for the current design and its placed parts to finish evaluating.' : 'There is no exportable body in the current design.'); return; }
    captured = owner;
    const pending: StepPreview = { name: owner.name, meshes, rootScope, hasMeshes: rootScope === 'visible' ? owner.hasVisibleMeshes : owner.hasMeshes,
      stage: 'preparing', profile: 'Preparing STEP geometry · mm', losses: [] };
    publish(pending);
    try {
      const result = await options.step({ ...owner.shown, nodes: owner.evaluated.nodes, outputs: owner.evaluated.outputs }, owner.name, meshes, rootScope);
      if (generation !== ticket) return;
      if (!sameOwner(owner, options.current())) { cancel(); return; }
      if ('error' in result) { publish({ ...pending, stage: 'error', error: result.error }); return; }
      const visible = result.scope?.excludedHiddenRootBodies !== undefined;
      if (visible !== (rootScope === 'visible') || visible && result.scope?.hiddenRootBodies !== 0) {
        publish({ ...pending, stage: 'error', error: 'Prepared STEP geometry does not match the selected root body scope.' }); return;
      }
      bytes = new TextEncoder().encode(result.text);
      publish({ ...pending, stage: 'ready', profile: profile(result.text), losses: [...(result.omitted ?? [])],
        ...(result.omittedRootDatums?.length ? { omittedRootDatums: result.omittedRootDatums } : {}),
        ...(result.source ? { source: result.source } : {}),
        size: bytes.byteLength, scope: result.scope ? { ...result.scope } : undefined });
    } catch (error) {
      if (generation !== ticket) return;
      if (!sameOwner(owner, options.current())) { cancel(); return; }
      publish({ ...pending, stage: 'error', error: error instanceof Error ? error.message : String(error) });
    }
  };
  const download = () => {
    if (!captured || !bytes || preview?.stage !== 'ready') return;
    if (!sameOwner(captured, options.current())) { cancel(); options.notice('The design or file name changed. Prepare the current STEP again.'); return; }
    const owner = captured, prepared = bytes; discard(); options.changed(null);
    options.download(prepared, `${owner.name}.step`, owner.doc);
  };
  return { prepare, download, cancel, reconcile, dispose: discard };
}

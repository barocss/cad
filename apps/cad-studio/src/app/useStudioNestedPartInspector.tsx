import type { Evaluate } from '@barocss/cad-model/chat/tools';
import type { StudioDoc } from '@barocss/cad-model/engine/doc';
import { hostOf } from '@barocss/cad-model/engine/occurrences';
import { nestedCard, singleNested } from '../assembly/nestedSelection';
import { useFaceDiagnosisAttachment } from '../chat/useFaceDiagnosisAttachment';
import { NestedPartPanel } from '../ui/NestedPartPanel';
import type { InstanceEvaluationSource } from '../viewport/instanceEvaluation';
import { samePlacement } from './bodyResults';
import type { PlacedBodyMap } from './usePlacedBodyEvaluation';

export function useStudioNestedPartInspector({ model, instances, view, approval, onEditHostInPlace, placementEdit }: {
  model: { doc: StudioDoc; shown: StudioDoc; evaluate: Evaluate; workerSession: number };
  instances: { selection: readonly string[]; bodies: Readonly<PlacedBodyMap>; sources: ReadonlyMap<string, InstanceEvaluationSource> };
  view: { rendering: boolean; drawing: boolean; sketching: boolean; measuring: boolean; cutting: boolean };
  approval: { enabled: boolean; working: boolean; chatRunning: boolean; project: object | null; owner(): object | undefined; openChat(): void };
  onEditHostInPlace?(hostId: string): void;
  placementEdit?: { hosts: ReadonlySet<string>; commit: (instances: NonNullable<StudioDoc['instances']>, selected: string[]) => boolean };
}) {
  const part = singleNested(instances.selection);
  const { doc, shown, evaluate, workerSession } = model;
  const { rendering, drawing, sketching, measuring, cutting } = view;
  const enabled = approval.enabled && shown === doc && approval.working && !cutting && !rendering && !drawing && !sketching;
  const diagnosis = useFaceDiagnosisAttachment({ enabled, part: part ?? null, project: approval.project, owner: approval.owner });

  let panel = null;
  if (part && !rendering && !sketching && !measuring) {
    const host = hostOf(part), entry = instances.bodies.get(host);
    // The card describes the displayed variant or context, just like its evaluated bodies.
    const inst = shown.instances?.find(item => item.id === host), source = instances.sources.get(host);
    const current = entry && inst && source?.ok ? entry.sourceKey === source.key && samePlacement(entry.inst, inst) : false;
    const card = nestedCard(shown, part, entry, current);
    const leafId = part.slice(host.length + 1);
    const leaf = inst?.doc.instances?.find(i => i.id === leafId);
    const placement = placementEdit?.hosts.has(host) && doc === shown && inst && !inst.part && leaf ? {
      leaf, change(field: 'position' | 'rotation', axis: number, value: number) {
        if (!Number.isFinite(value) || leaf[field][axis] === value) return;
        const tuple = [...leaf[field]] as [number, number, number]; tuple[axis] = value;
        const children = inst.doc.instances!.map(i => i === leaf ? { ...i, [field]: tuple } : i);
        const hosts = doc.instances!.map(i => i === inst ? { ...i, doc: { ...i.doc, instances: children } } : i);
        placementEdit.commit(hosts, [part]);
      },
    } : undefined;
    if (card) panel = <NestedPartPanel key={workerSession} card={card} doc={shown} placement={placement} evaluate={cutting ? undefined : evaluate}
      onEditHostInPlace={onEditHostInPlace ? () => onEditHostInPlace(host) : undefined}
      onAttachFaceDiagnosis={enabled && !approval.chatRunning ? selection => {
        if (diagnosis.attach(selection, doc)) approval.openChat();
      } : undefined} />;
  }
  return { panel, diagnosis };
}

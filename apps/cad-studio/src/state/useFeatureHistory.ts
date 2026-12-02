import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { featureLabel, isSketchNode, parentsOf, prefixDoc, withNode, type ModelNode, type StudioDoc } from '@barocss/cad-model/engine/doc';
import { featureId, nodeIndexOf } from '@barocss/cad-model/engine/ids';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import { applyRemoveHistory, findBodyForFeatureNode } from '@barocss/cad-model/app';
import { refOf, type Selection } from '@barocss/cad-model/app/commands';
import { featureOfPick } from '@barocss/cad-model/app/editCommand';
import { bodyNodes, deleteFeature, deleteFeatures, featureDependents, moveFeature } from '@barocss/cad-model/chat/features';
import { failedFeatureText } from '../app/failedFeature';
import { emptySel } from '../app/studioConstants';
import type { EngineClient } from '../engine/client';
interface FeatureHistoryOptions {
  model: { doc: StudioDoc; marker: number | null; bodies: BodyResult[]; selection: Selection };
  worker: { engine: EngineClient; nextRevision(): number };
  suppression: { evaluate(doc: StudioDoc): ReturnType<EngineClient['part']>; commit(doc: StudioDoc): boolean };
  changes: { canChangeDocument(): boolean; captureOwner(): () => boolean; commit(next: StudioDoc): boolean; setSelection: Dispatch<SetStateAction<Selection>>; setEditNode?: (value: number | null) => void };
  onNotice(notice: FriendlyError, options?: { acceptedDocument: true }): void;
}
/** Feature history operations retain their original validation and central acceptance callbacks. */
export function useFeatureHistory({ model, worker, suppression, changes, onNotice: setToast }: FeatureHistoryOptions) {
  const { doc, marker, bodies, selection } = model;
  const { engine, nextRevision } = worker;
  const { canChangeDocument, captureOwner, commit, setSelection, setEditNode } = changes;
  // Deleting a feature (with the sketches only it used): later features, mates and drawing dimensions follow.
  const deleteNode = (index: number, opener: HTMLElement | null = null) => {
    if (!canChangeDocument()) return;
    if (marker !== null) { setToast({ title: 'Roll forward to delete', hint: 'Features are deleted from the whole history: roll forward to the end first.', detail: '' }); return; }
    const label = featureLabel(doc.nodes[index], index, doc.nodes), r = deleteFeature(doc, index);
    if ('error' in r) {
      // Others build on it: offer to delete them with it, after listing them.
      const deps = featureDependents(doc, index);
      const cascadeResult = deps.length ? deleteFeatures(doc, [index, ...deps]) : null;
      if (cascadeResult && 'doc' in cascadeResult) { setCascade({ owner: doc, opener, label, deps: deps.map(k => featureLabel(doc.nodes[k], k, doc.nodes)), all: [index, ...deps] }); return; }
      setToast({ title: `Cannot delete ${label}`, hint: cascadeResult && 'error' in cascadeResult ? cascadeResult.error : r.error, detail: '' }); return;
    }
    const owns = captureOwner();
    engine.evaluate(prefixDoc(r.doc, r.doc.nodes.length), nextRevision()).then(e => {
      if (!e || !owns()) return;
      if (!e.ok) { setToast({ ...e.error, title: `Cannot delete ${label}: ${e.error.title}` }); return; }
      if (!commit(r.doc)) return;
      if (r.droppedDimensions) setToast({ title: `Removed ${r.droppedDimensions} drawing dimension${r.droppedDimensions > 1 ? 's' : ''}`, hint: `They measured ${label}. Undo restores them.`, detail: '' }, { acceptedDocument: true });
    });
  };
  /** A body in several pieces made one body per piece (a Separate step), checked by evaluating first. */
  const separate = (b: BodyResult) => {
    if (!canChangeDocument()) return;
    if (marker !== null) { setToast({ title: 'Roll forward first', hint: 'New steps go at the end of the history.', detail: '' }); return; }
    const next = withNode(doc, { kind: 'separate', parent: refOf(b) });
    const owns = captureOwner();
    engine.evaluate(prefixDoc(next, next.nodes.length), nextRevision()).then(e => {
      if (!e || !owns()) return;
      if (!e.ok) { setToast({ ...e.error, title: `Cannot separate it: ${e.error.title}` }); return; }
      if (!commit(next)) return; setSelection(emptySel);
    });
  };
  /** Moves a history step one earlier or later (refused before what it is built on), checked by evaluating first. */
  const reorder = (i: number, dir: -1 | 1) => {
    if (!canChangeDocument()) return;
    if (marker !== null) { setToast({ title: 'Roll forward to reorder', hint: 'Steps are moved in the whole history: roll forward to the end first.', detail: '' }); return; }
    const label = featureLabel(doc.nodes[i], i, doc.nodes), r = moveFeature(doc, i, dir);
    if ('error' in r) { setToast({ title: `Cannot move ${label}`, hint: r.error, detail: '' }); return; }
    // Open owns replacement as soon as reading starts, before docNow changes.
    const owns = captureOwner();
    engine.evaluate(prefixDoc(r.doc, r.doc.nodes.length), nextRevision()).then(e => {
      if (!e || !owns()) return;
      if (!e.ok) { setToast({ ...e.error, title: `Cannot move ${label} there: ${e.error.title}` }); return; }
      commit(r.doc);
    });
  };
  const suppressionRequest = useRef<object | null>(null);
  /** A suppression returns to the end of History, so check all active steps before committing. */
  const toggleSuppress = async (i: number) => {
    if (!canChangeDocument()) return;
    const n = doc.nodes[i]; if (!n || isSketchNode(n)) return;
    const next = { ...doc, nodes: doc.nodes.map((x, k) => k !== i ? x : x.suppressed ? (({ suppressed: _s, ...rest }) => rest as ModelNode)(x) : { ...x, suppressed: true as const }) };
    const request = {}, owns = captureOwner();
    suppressionRequest.current = request;
    const label = featureLabel(n, i, doc.nodes);
    const title = `Cannot ${n.suppressed ? 'unsuppress' : 'suppress'} ${label}`;
    try {
      const result = await suppression.evaluate(next);
      if (suppressionRequest.current !== request || !owns()) return;
      if (!result.ok) {
        const failed = failedFeatureText(result.error.feature, next.nodes, doc.nodes);
        const failedIndex = result.error.feature ? nodeIndexOf(next.nodes, result.error.feature) : -1;
        const failedNode = next.nodes[failedIndex];
        const dependent = !n.suppressed && failed && failedIndex > i;
        let hint = dependent ? `The edit would break ${failed}. Update or suppress that feature first.` : result.error.hint;
        let reason = result.error.title;
        const isPattern = (node: ModelNode | undefined) => node?.kind === 'linear-pattern' || node?.kind === 'linear-span-pattern';
        if (dependent && isPattern(n) && failedNode?.kind === 'hole' && failedNode.parent.node === i && /@\d+$/.test(failedNode.face ?? '')) {
          hint = `Suppress ${failed} before suppressing ${label} (${featureId(doc.nodes, i)}).`;
        } else if (n.suppressed && failedIndex === i && n.kind === 'hole') {
          const match = /@(\d+)$/.exec(n.face ?? '');
          const parent = doc.nodes[n.parent.node];
          if (match && parent?.suppressed && isPattern(parent)) {
            const source = featureLabel(parent, n.parent.node, doc.nodes);
            hint = `Unsuppress ${source} (${featureId(doc.nodes, n.parent.node)}) before unsuppressing ${label} (${featureId(doc.nodes, i)}).`;
          } else if (match && parent?.kind === 'linear-pattern' && !parent.held && n.parent.side === 'solid') {
            const copy = Number(match[1]) + 1;
            if (Number.isSafeInteger(copy) && copy <= 64 && Number.isSafeInteger(parent.count) && parent.count >= 1 && copy > parent.count) {
              reason = `Pattern copy ${copy} is missing`;
              const source = featureLabel(parent, n.parent.node, doc.nodes);
              hint = `Set Count to at least ${copy} on ${source} (${featureId(doc.nodes, n.parent.node)}). Then unsuppress ${label} (${featureId(doc.nodes, i)}). Its entry face is ${n.face}.`;
            }
          }
        }
        setToast({
          ...result.error, title: `${title}: ${reason}`, hint,
        }, { acceptedDocument: true });
        return;
      }
      suppression.commit(next);
    } catch (error) {
      if (suppressionRequest.current === request && owns()) setToast({ title, hint: 'The feature history is unchanged.', detail: String(error) }, { acceptedDocument: true });
    }
  };
  /** A delete waiting on its review: the feature, and the ones built on it that would go with it. */
  const [deleteRequest, setCascade] = useState<{ owner: StudioDoc; opener: HTMLElement | null; label: string; deps: string[]; all: number[] } | null>(null);
  const cascade = deleteRequest?.owner === doc ? deleteRequest : null;
  useEffect(() => {
    if (deleteRequest && !cascade) setCascade(null);
  }, [deleteRequest, cascade]);
  const deleteCascade = () => {
    if (!canChangeDocument()) return;
    if (!cascade) return;
    const r = deleteFeatures(doc, cascade.all), label = cascade.label; setCascade(null);
    if ('error' in r) { setToast({ title: `Cannot delete ${label}`, hint: r.error, detail: '' }); return; }
    const owns = captureOwner();
    engine.evaluate(prefixDoc(r.doc, r.doc.nodes.length), nextRevision()).then(e => {
      if (!e || !owns()) return;
      if (!e.ok) { setToast({ ...e.error, title: `Cannot delete ${label}: ${e.error.title}` }); return; }
      commit(r.doc);
    });
  };
  /**
   * Delete (the key): picked sketches; a picked face or edge of a feature added to a body (a hole, a
   * fillet …) takes that feature; picked bodies, or a face of what a body was first made as, take the body
   * with all it was built from.
   */
  const deleteSelection = () => {
    if (!canChangeDocument()) return;
    if (marker !== null) { setToast({ title: 'Roll forward to delete', hint: 'Features are deleted from the whole history: roll forward to the end first.', detail: '' }); return; }
    const nodes = doc.nodes, body = (k: number) => bodies[k] ? bodyNodes(nodes, refOf(bodies[k]).node) : [];
    let indices: number[] = [], what = '';
    if (selection.sketches?.length) { indices = selection.sketches; what = indices.length === 1 ? `Sketch ${indices[0] + 1}` : `${indices.length} sketches`; }
    else if (selection.bodies.length) { indices = [...new Set(selection.bodies.flatMap(body))]; what = selection.bodies.length === 1 ? 'the body' : `${selection.bodies.length} bodies`; }
    else if (selection.faces.length || selection.edges.length) {
      const owner = featureOfPick(selection, bodies, nodes), k = (selection.faces[0] ?? selection.edges[0]).body;
      const base = owner !== null && parentsOf(nodes[owner]).every(p => nodes[p] && isSketchNode(nodes[p]));
      if (owner === null || base) { indices = body(k); what = 'the body'; } else { indices = [owner]; what = featureLabel(nodes[owner], owner, nodes); }
    }
    if (!indices.length) return;
    const r = deleteFeatures(doc, indices);
    if ('error' in r) { setToast({ title: `Cannot delete ${what}`, hint: r.error, detail: '' }); return; }
    const owns = captureOwner();
    engine.evaluate(prefixDoc(r.doc, r.doc.nodes.length), nextRevision()).then(e => {
      if (!e || !owns()) return;
      if (!e.ok) { setToast({ ...e.error, title: `Cannot delete ${what}: ${e.error.title}` }); return; }
      if (!commit(r.doc)) return; setSelection(emptySel);
      if (r.droppedDimensions) setToast({ title: `Removed ${r.droppedDimensions} drawing dimension${r.droppedDimensions > 1 ? 's' : ''}`, hint: `They measured ${what}. Undo restores them.`, detail: '' }, { acceptedDocument: true });
    });
  };
  /** Freeze one surviving body into a standalone base feature and collapse its body-only upstream history. */
  const removeHistory = (index: number) => {
    if (!canChangeDocument()) return;
    if (marker !== null) {
      setToast({ title: 'Roll forward to remove history', hint: 'History collapse applies to the whole document: roll forward to the end first.', detail: '' });
      return;
    }
    const target = findBodyForFeatureNode(doc, bodies, index);
    if (!target.ok) {
      setToast({ title: 'Cannot remove history', hint: target.reason, detail: '' });
      return;
    }
    const label = featureLabel(doc.nodes[index], index, doc.nodes);
    let next: StudioDoc;
    try {
      next = applyRemoveHistory(doc, bodies, target.bodyIndex);
    } catch (error) {
      setToast({ title: `Cannot remove history for ${label}`, hint: error instanceof Error ? error.message : String(error), detail: '' });
      return;
    }
    const prevNodes = new Set(doc.nodes);
    const newBaseIndex = next.nodes.findIndex(n => n.kind === 'base-feature' && !prevNodes.has(n));
    const owns = captureOwner();
    engine.evaluate(prefixDoc(next, next.nodes.length), nextRevision()).then(e => {
      if (!e || !owns()) return;
      if (!e.ok) { setToast({ ...e.error, title: `Cannot remove history for ${label}: ${e.error.title}` }); return; }
      if (!commit(next)) return;
      const bodyIndex = newBaseIndex >= 0 ? e.bodies.findIndex(b => b.ref?.node === newBaseIndex) : -1;
      setSelection(bodyIndex >= 0 ? { faces: [], edges: [], bodies: [bodyIndex] } : emptySel);
      setEditNode?.(null);
    });
  };
  return { deleteNode, separate, reorder, toggleSuppress, removeHistory, cascade, setCascade, deleteCascade, deleteSelection };
}

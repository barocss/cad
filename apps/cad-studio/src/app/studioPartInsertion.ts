import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react';
import { freshPartId, revisionOf } from '@barocss/cad-model/assembly/definitions';
import { nextInstanceId } from '@barocss/cad-model/assembly/takenIds';
import { readStudioFile } from '@barocss/cad-model/engine/container';
import type { PartInstance, StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import { refusal } from '@barocss/cad-model/engine/refusal';
import { insertedCurvePartProblem } from './directCurveCandidate';
import { retireStudioNotice, type StudioNotice } from './studioNotice';

interface PartInsertionOwner {
  docNow: { readonly current: StudioDoc };
  openIntent: { readonly current: object };
  workerSessionNow: { readonly current: number };
  inPlaceNow: { readonly current: unknown };
}

interface PartInsertionOptions {
  doc: StudioDoc;
  owner: PartInsertionOwner;
  bodies: readonly BodyResult[];
  instanceBodies: ReadonlyMap<string, { bodies: readonly BodyResult[] }>;
  commitInstances(instances: PartInstance[], selection: string[]): boolean;
  clearSelection(): void;
  fit(): void;
  setNotice: Dispatch<SetStateAction<StudioNotice | null>>;
}

export function useStudioPartInsertion({
  doc, owner, bodies, instanceBodies, commitInstances, clearSelection, fit, setNotice,
}: PartInsertionOptions) {
  const failed = useRef<StudioNotice | null>(null);
  const requestRef = useRef(0);
  const fitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    requestRef.current++;
    if (fitTimerRef.current !== null) {
      clearTimeout(fitTimerRef.current);
      fitTimerRef.current = null;
    }
  }, []);
  // A project document uses its link source, whereas an independently chosen file uses its file name.
  return async function insertPart(file: File, source = file.name) {
    const startDoc = doc;
    const startOpen = owner.openIntent.current;
    const startWorker = owner.workerSessionNow.current;
    const startInPlace = owner.inPlaceNow.current;
    const request = ++requestRef.current;
    const current = () =>
      request === requestRef.current
      && owner.docNow.current === startDoc
      && owner.openIntent.current === startOpen
      && owner.workerSessionNow.current === startWorker
      && owner.inPlaceNow.current === startInPlace;
    if (!current()) return;
    const retried = failed.current;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      if (!current()) return;
      const read = await readStudioFile(bytes);
      if (!current()) return;
      if ('error' in read) throw new Error(read.error);
      const parsed = read.doc;
      const pathProblem = insertedCurvePartProblem(parsed);
      if (pathProblem) throw new Error(pathProblem);
      if (parsed.schema === 4 || Object.prototype.hasOwnProperty.call(parsed, 'routeBundles')) {
        throw refusal('BAD_REFERENCE', 'Route bundle: inserting a linked route document as a part is not supported. Detach the bundle first.');
      }

      // Place the new part to the right of the current root and placed bodies.
      const right = Math.max(0, ...bodies.map(body => body.mesh.bounds.max[0]),
        ...[...instanceBodies.values()].flatMap(entry => entry.bodies.map(body => body.mesh.bounds.max[0])));
      const instance: PartInstance = {
        id: nextInstanceId(doc, 'inst'),
        name: file.name.replace(/\.(bcad|json)$/i, ''),
        doc: { ...parsed, render: undefined, direct: undefined },
        position: [Math.ceil(right + 20), 0, 0],
        rotation: [0, 0, 0],
        part: { id: freshPartId(doc), rev: revisionOf(parsed), source },
      };
      if (!commitInstances([...(doc.instances ?? []), instance], [instance.id])) return;
      if (request === requestRef.current && retried && failed.current === retried) {
        failed.current = null;
        setNotice(notice => retireStudioNotice(notice, retried));
      }
      clearSelection();
      if (fitTimerRef.current !== null) clearTimeout(fitTimerRef.current);
      const fitOpen = owner.openIntent.current;
      const fitWorker = owner.workerSessionNow.current;
      const fitInPlace = owner.inPlaceNow.current;
      fitTimerRef.current = setTimeout(() => {
        fitTimerRef.current = null;
        if (request !== requestRef.current
          || owner.openIntent.current !== fitOpen
          || owner.workerSessionNow.current !== fitWorker
          || owner.inPlaceNow.current !== fitInPlace) return;
        fit();
      }, 600);
    } catch (error) {
      if (!current()) return;
      const notice = { title: 'Could not insert this part', hint: error instanceof Error ? error.message : String(error), detail: '' };
      failed.current = notice;
      setNotice(notice);
    }
  };
}

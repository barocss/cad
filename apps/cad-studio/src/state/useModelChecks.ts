import { readReferenceDisplay, type ReferenceDisplay } from './referenceDisplay';
import { currentKeepoutVerdicts, keepoutSourceCurrent, type KeepoutReceipt } from './keepoutReceipt';
import { useEffect, useMemo, useRef, useState } from 'react';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/engine/doc';
import type { BodyResult } from '@barocss/cad-model/engine/evaluate';
import type { FriendlyError } from '@barocss/cad-model/engine/errors';
import type { Outcome } from '@barocss/cad-model/engine/schema/spec';
import { checkKeepouts, readReferences, referenceLocal, withKeepout } from '@barocss/cad-model/chat/references';
import type { Active } from '../app/commandState';
import type { SketchState } from '../viewport/Viewport';
import type { EngineClient } from '../engine/client';
interface ModelCheckOptions {
  model: { doc: StudioDoc; evaluated: StudioDoc; bodies: BodyResult[]; fresh: boolean; busy: boolean; active: Active | null; sketch: SketchState | null; previewBodies: BodyResult[] | null };
  worker: { engine: EngineClient; nextRevision(): number };
  onNotice(notice: FriendlyError): void;
}
/** Reference display, keep-outs and requirements keep their independent existing cleanup guards. */
export function useModelChecks({ model, worker, onNotice: setToast }: ModelCheckOptions) {
  const { doc, evaluated, bodies, fresh, busy, active, sketch, previewBodies } = model;
  const { engine, nextRevision } = worker;
  const [referenceReceipt, setReferenceReceipt] = useState<(ReferenceDisplay & { source: StudioDoc['references']; engine: EngineClient }) | null>(null);
  const referenceOwner = useRef({ source: doc.references, engine });
  referenceOwner.current = { source: doc.references, engine };
  const referenceCurrent = referenceReceipt?.source === doc.references && referenceReceipt?.engine === engine;
  const refLocal = useMemo(() => referenceCurrent ? referenceReceipt!.local : new Map<string, BodyResult[]>(), [referenceCurrent, referenceReceipt]);
  const refErrors = useMemo(() => referenceCurrent ? referenceReceipt!.errors : new Map<string, string>(), [referenceCurrent, referenceReceipt]);
  const [keepoutBodies, setKeepoutBodies] = useState<BodyResult[]>([]);
  const [keepoutReceipt, setKeepoutReceipt] = useState<KeepoutReceipt | null>(null);
  const keepoutSource = { evaluated, references: doc.references, bodies, engine, fresh, busy };
  const keepoutOwner = useRef(keepoutSource);
  keepoutOwner.current = keepoutSource;
  const keepoutVerdicts = currentKeepoutVerdicts(keepoutReceipt, keepoutSource);
  // The references read (each on its own, in its own coordinates) and the keep-outs' solids made, when they change.
  useEffect(() => {
    const source = doc.references, set = readReferences(source); let live = true;
    const current = () => live && referenceOwner.current.source === source && referenceOwner.current.engine === engine;
    const read = (d: StudioDoc) => engine.part(d, nextRevision(), 'read');
    void (async () => {
      await readReferenceDisplay(set.references, r => referenceLocal(r, read), current, result => setReferenceReceipt({ ...result, source, engine }));
      if (!current()) return;
      const solids: BodyResult[] = [];
      for (const k of set.keepouts) { const p = withKeepout(emptyDoc(), k), e = await read(p.doc); if (e?.ok) solids.push(...e.bodies.map(b => ({ ...b, key: k.id }))); }
      if (current()) setKeepoutBodies(solids);
    })();
    return () => { live = false; };
  }, [doc.references, engine]);
  // The keep-outs checked against the part as it stands.
  useEffect(() => {
    const set = readReferences(doc.references);
    if (!set.keepouts.length || !fresh || busy) { if (!set.keepouts.length) setKeepoutReceipt(null); return; }
    const source = { evaluated, references: doc.references, bodies, engine, fresh, busy };
    let live = true;
    const current = () => live && keepoutSourceCurrent(source, keepoutOwner.current);
    const t = setTimeout(() => {
      if (!current()) return;
      void checkKeepouts({ ...evaluated, references: doc.references }, bodies, d => engine.part(d, nextRevision(), 'check'))
        .then(verdicts => { if (current()) setKeepoutReceipt({ source, verdicts }); })
        .catch(() => { if (current()) setKeepoutReceipt(null); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [doc.references, bodies, evaluated, fresh, busy, engine]);
  // The requirements checked against the part as it stands (chat/spec.ts), whenever either changes.
  // (After evaluation settles: debounced, a stale run dropped, none while a command previews or a sketch is open.
  // A person's edit is never refused for breaking a requirement — a hard one that passed and now fails is said.)
  const requirementInput = useMemo(() => ({
    ...evaluated, requirements: doc.requirements, bodies: doc.bodies, brief: doc.brief,
    ...(doc.references ? { references: doc.references } : {}),
  }), [evaluated, doc.requirements, doc.bodies, doc.brief, doc.references]);
  const [spec, setSpec] = useState<{ summary: { pass: number; fail: number; unknown: number }; outcomes: Record<string, Outcome>; of: StudioDoc } | null>(null);
  const [specRunning, setSpecRunning] = useState(false);
  const specPassed = useRef<Set<string>>(new Set());
  useEffect(() => {
    // (R1d: cleared only when there is something to clear — a set to the same null rendered the App again after each
    // preview result.)
    if (!requirementInput.requirements?.length) { if (spec !== null) setSpec(null); specPassed.current = new Set(); return; }
    if (busy || !fresh || active || sketch || previewBodies) return;
    let live = true;
    const t = setTimeout(() => {
      setSpecRunning(true);
      // Body looks and the brief can change without a geometry rebuild.
      void import('../chat/chatToolsRuntime')
        .then(({ checkSpec }) => checkSpec(requirementInput, bodies, d => engine.part(d, nextRevision(), 'check')))
        .then(r => {
        if (!live) return;
        const passed = new Set<string>(), broke: string[] = [];
        for (const { id, hard, check } of requirementInput.requirements ?? []) {
          const status = r.outcomes.get(id)?.status;
          if (status === 'pass') passed.add(id);
          else if (specPassed.current.has(id)) {
            if (status === 'fail' && hard) broke.push(id);
            // Deferred mass is an interim result. Keep the previous pass until this scope settles.
            const query = !('kind' in check) ? check.query : undefined;
            if (status === 'unknown' && query && (query.fn === 'volume' || query.fn === 'mass')
              && bodies.some(b => (!query.body || b.key === query.body) && b.volume === null && b.massRef !== undefined)) passed.add(id);
          }
        }
        specPassed.current = passed;
        setSpec({ summary: r.summary, outcomes: Object.fromEntries(r.outcomes), of: requirementInput });
        if (broke.length) setToast({ title: `${broke.join(', ')} now fail${broke.length === 1 ? 's' : ''}`, hint: `A hard requirement that held no longer does: ${broke.map(id => { const o = r.outcomes.get(id); return `${id} measures ${String(o?.measured)}`; }).join('; ')}. Your change is kept; undo it or change the part.`, detail: '' });
      }).finally(() => { if (live) setSpecRunning(false); });
    }, 350);
    return () => { live = false; clearTimeout(t); };
  }, [requirementInput, bodies, fresh, busy, active, sketch, previewBodies]);
  return { refLocal, refErrors, refPending: !referenceCurrent, keepoutBodies, keepoutVerdicts, spec, specRunning, specStale: spec !== null && spec.of !== requirementInput };
}

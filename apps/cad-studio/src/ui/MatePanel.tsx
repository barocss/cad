import { ConnectorEditor } from './MateConnector';
import { withConnector, type Connector } from '@barocss/cad-model/assembly/connectors';
import { useEffect, useRef, useState } from 'react';
import type { PartInstance } from '@barocss/cad-model/engine/doc';
import { fmt } from '@barocss/cad-model/engine/doc';
import { BASE, KIND_LABEL, mateKindsOf, mateLabel, pathLengthOf, projectInstanceOnPathOrSlot, type FaceTable, type Mate, type MateKind, type MateRef, type PathOrientation, type ScrewHand, type Vec3 } from '@barocss/cad-model/assembly/mates';
import type { Assembly } from '../assembly/useAssembly';
import { Icon } from './atoms';
import { CONTROL, FIELD, TICK } from './panelStyles';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';

/** A face for people: its kind and where it came from ("Top face", "Hole Ø8", "Side face 2"). */
export function faceLabel(name: string, table: FaceTable | undefined): string {
  const f = table?.[name];
  if (table && !f) return `missing face (${name})`;
  if (f?.kind === 'cylinder') return `${f.outer ? 'Round face' : 'Hole'} Ø${fmt(Math.round(f.radius * 2000) / 1000)}`;
  // (O24 c: spheres, cones and edges.)
  if (f?.kind === 'sphere') return `${f.outer ? 'Sphere' : 'Socket'} Ø${fmt(Math.round(f.radius * 2000) / 1000)}`;
  if (f?.kind === 'cone') return `${f.outer ? 'Cone' : 'Conical seat'} ${fmt(Math.round(f.half * 360000 / Math.PI) / 1000)}°`;
  if (f?.kind === 'line') return `Edge ${fmt(Math.round(f.length * 1000) / 1000)} mm`;
  if (f?.kind === 'circle') return `${f.ends ? 'Arc edge' : 'Circular edge'} Ø${fmt(Math.round(f.radius * 2000) / 1000)}`;
  if (f?.kind === 'curve') return `${f.closed ? 'Closed curve' : 'Curve'} ${fmt(Math.round(f.length * 100) / 100)} mm`;
  if (f?.kind === 'slot') return `${f.slotKind === 'arc' ? 'Arc slot' : 'Slot'} ${fmt(Math.round(f.length * 100) / 100)} mm`;
  const origin = /^origin:(xy|xz|yz)$/.exec(name);
  if (origin) return `${origin[1].toUpperCase()} plane`;
  const tail = name.split('|')[0].split('.').pop() ?? name;
  // (A side by position, `side2`, or by its sketch edge's id, `side[e3]`: R10a.)
  const side = /^side(\d+)$/.exec(tail), tagged = /^side\[([A-Za-z0-9_-]+)\]$/.exec(tail);
  return side ? `Side face ${Number(side[1]) + 1}` : tagged ? `Side face ${tagged[1]}` : tail === 'top' ? 'Top face' : tail === 'bottom' ? 'Bottom face' : tail;
}

export interface MateDraftGuideState {
  readonly step: 1 | 2 | 3;
  readonly step1Done: boolean;
  readonly step2Done: boolean;
  readonly headline: string;
  readonly tone: 'active' | 'ready' | 'error';
}

export function mateDraftGuide(
  draft: Pick<NonNullable<Assembly['draft']>, 'picks' | 'error' | 'kind'>,
): MateDraftGuideState {
  const step1Done = Boolean(draft.picks[0]);
  const step2Done = Boolean(draft.picks[1]);
  if (draft.error) {
    return {
      step: step2Done ? 3 : step1Done ? 2 : 1,
      step1Done,
      step2Done,
      headline: 'Check mate conflict or pick compatible faces',
      tone: 'error',
    };
  }
  if (step1Done && step2Done) {
    const label = draft.kind === 'auto' ? 'Auto mate' : KIND_LABEL[draft.kind];
    return {
      step: 3,
      step1Done: true,
      step2Done: true,
      headline: `Live ${label.toLowerCase()} preview active`,
      tone: 'ready',
    };
  }
  if (step1Done) {
    return {
      step: 2,
      step1Done: true,
      step2Done: false,
      headline: 'Step 2 of 2 — Pick mating face or axis on moving part',
      tone: 'active',
    };
  }
  return {
    step: 1,
    step1Done: false,
    step2Done: false,
    headline: 'Step 1 of 2 — Pick reference face or axis that stays',
    tone: 'active',
  };
}

export const QUICK_MATE_TYPES: readonly { readonly kind: MateKind | 'auto'; readonly label: string }[] = [
  { kind: 'auto', label: 'Auto' },
  { kind: 'coincident', label: 'Coincident' },
  { kind: 'concentric', label: 'Concentric' },
  { kind: 'distance', label: 'Offset' },
];

/** Mates: the list (pick one to edit or delete it), and "Add mate": a face that stays, then a face on the part to move. */
export function MatePanel({ assembly, instances, instance, onRefused }: { assembly: Assembly; instances: PartInstance[]; instance?: string; onRefused(reason: string): void }) {
  const { mates, problems, draft, tableFor } = assembly;
  const draftPanel = useRef<HTMLDivElement>(null);
  const drafting = !!draft;
  useEffect(() => {
    if (drafting) draftPanel.current?.scrollIntoView({ block: 'nearest' });
  }, [drafting]);
  // (A part inside a sub-assembly, `sub1/p2`: the names down the path, "Sub › Block B".)
  const partName = (part: string) => {
    if (part === BASE) return 'Base part';
    const [host, ...path] = part.split('/');
    let at = instances.find(i => i.id === host);
    const names = [at?.name ?? host];
    for (const id of path) { at = at?.doc.instances?.find(i => i.id === id); names.push(at?.name ?? id); }
    return names.join(' › ');
  };
  const refText = (r: MateRef) => r.face ? `${partName(r.part)} · ${faceLabel(r.face, tableFor(r.part))}` : partName(r.part);
  const sel = mates.find(m => m.id === assembly.selected) ?? null;
  const problemOf = (id: string) => problems.find(p => p.mate === id);
  // What the selected part can still do: fixed, placed by typed numbers, or its mates' remaining freedom.
  const freedomText = (id: string) => {
    if (instances.find(i => i.id === id)?.grounded) return 'fixed in place';
    const f = assembly.freedom[id];
    if (!f) return mates.some(m => m.b.part.split('/')[0] === id) ? 'unsolved (mate conflict)' : 'placed by its numbers (no mate moves it)';
    if (!f.turns && !f.slides) return 'fully placed by its mates';
    const n = (k: number, word: string) => k ? `${k} ${word}${k > 1 ? 's' : ''}` : '';
    return 'free: ' + [n(f.slides, 'slide'), n(f.turns, 'turn')].filter(Boolean).join(' · ');
  };
  return (
    <aside className="card props" aria-label="Mates">
      <div className="card-title">MATES <span className="muted">{mates.length || ''}</span>
        {!draft && <Button variant="ghost" style={{ marginLeft: 'auto' }} onClick={assembly.start}>Add mate</Button>}</div>
      {instance && !draft && !instances.find(i => i.id === instance)?.pattern && <LockRow instance={instance} instances={instances} onLock={to => { const why = assembly.lock(instance, to); if (why) onRefused(why); }} />}
      {instance && !draft && <div className="kv" aria-label="Freedom">{instances.find(i => i.id === instance)?.name ?? instance} <b>{freedomText(instance)}</b></div>}
      {draft && (() => {
        const guide = mateDraftGuide(draft);
        return <div ref={draftPanel} className="mate-draft" style={{ display: 'grid', gap: 6, marginBottom: 8 }}>
        <div
          data-mate-step-guide
          data-mate-step={guide.step}
          className="rounded-md border border-border/70 bg-background/50 p-2"
        >
          <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.05em]">
            <span className={guide.step1Done ? 'text-emerald-600 dark:text-emerald-400' : guide.step === 1 ? 'text-primary' : 'text-muted-foreground'}>
              {guide.step1Done ? '✓ 1. Reference' : '1. Reference'}
            </span>
            <span className="text-muted-foreground">→</span>
            <span className={guide.step2Done ? 'text-emerald-600 dark:text-emerald-400' : guide.step === 2 ? 'text-primary' : 'text-muted-foreground'}>
              {guide.step2Done ? '✓ 2. Mating' : '2. Mating'}
            </span>
          </div>
          <div
            role="status"
            data-mate-guide-status
            className={
              'mt-1 text-[11px] '
              + (guide.tone === 'error'
                ? 'text-destructive'
                : guide.tone === 'ready'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : 'text-muted-foreground')
            }
          >
            {guide.headline}
          </div>
        </div>
        <div className="grid grid-cols-4 gap-1" role="group" aria-label="Quick mate types" data-mate-quick-types>
          {QUICK_MATE_TYPES.map(item => {
            const active = draft.kind === item.kind;
            return (
              <button
                key={item.kind}
                type="button"
                data-mate-quick-type={item.kind}
                aria-pressed={active}
                onClick={() => assembly.setDraft({
                  kind: item.kind,
                  ...(item.kind === 'distance' ? { distance: draft.distance ?? 5 } : {}),
                })}
                className={
                  'rounded-md border px-1 py-1 text-[10px] font-medium transition-colors cursor-pointer '
                  + (active
                    ? 'border-primary/70 bg-primary/15 text-foreground'
                    : 'border-border/60 bg-background/40 text-muted-foreground hover:border-border hover:text-foreground')
                }
              >
                {item.label}
              </button>
            );
          })}
        </div>
        <label className={FIELD}><span>Type</span>
          <NativeSelect className={CONTROL} aria-label="Mate type" value={draft.kind} onChange={e => {
            const nextKind = e.target.value as MateKind | 'auto';
            assembly.setDraft({
              kind: nextKind,
              ...(nextKind === 'ball' || nextKind === 'universal' || nextKind === 'cylindrical' || nextKind === 'gear' || nextKind === 'rack-pinion' ? { flip: false } : {}),
            });
          }}>
            <option value="auto">Auto</option>
            {(Object.keys(KIND_LABEL) as MateKind[]).filter(k => k !== 'lock').map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </NativeSelect></label>
        {draft.kind === 'distance' && <NumberField label="Distance" value={draft.distance} onCommit={v => assembly.setDraft({ distance: v })} />}
        {draft.kind === 'angle' && <NumberField label="Angle" unit="°" value={draft.angle} onCommit={v => assembly.setDraft({ angle: v })} />}
        {draft.kind === 'gear' && (
          <>
            <NumberField label="Ratio" unit="" value={draft.ratio ?? 1} onCommit={v => assembly.setDraft({ ratio: v, teethA: undefined, teethB: undefined })} />
            <NumberField label="Teeth A" unit="T" value={draft.teethA ?? 20} onCommit={v => {
              const tb = draft.teethB ?? 20;
              assembly.setDraft({ teethA: v, teethB: tb, ratio: tb > 0 ? v / tb : 1 });
            }} />
            <NumberField label="Teeth B" unit="T" value={draft.teethB ?? 20} onCommit={v => {
              const ta = draft.teethA ?? 20;
              assembly.setDraft({ teethA: ta, teethB: v, ratio: v > 0 ? ta / v : 1 });
            }} />
            <label className="field check-row"><span>Reverse</span>
              <input type="checkbox" className={TICK} aria-label="Draft gear reverse" checked={!!draft.reverse} onChange={e => assembly.setDraft({ reverse: e.target.checked })} /></label>
          </>
        )}
        {draft.kind === 'rack-pinion' && (
          <>
            <NumberField label="Pitch radius" unit="mm" value={draft.pitchRadius ?? 20} onCommit={v => assembly.setDraft({ pitchRadius: v })} />
            <label className="field check-row"><span>Reverse</span>
              <input type="checkbox" className={TICK} aria-label="Draft rack-pinion reverse" checked={!!draft.reverse} onChange={e => assembly.setDraft({ reverse: e.target.checked })} /></label>
          </>
        )}
        {draft.kind === 'screw' && (
          <>
            <NumberField label="Pitch" unit="mm/rev" value={draft.pitchMmPerRev ?? 2} onCommit={v => assembly.setDraft({ pitchMmPerRev: v })} />
            <label className={FIELD}><span>Hand</span>
              <NativeSelect className={CONTROL} aria-label="Draft screw hand" value={draft.hand ?? 'right'} onChange={e => assembly.setDraft({ hand: e.target.value as ScrewHand })}>
                <option value="right">Right-hand</option>
                <option value="left">Left-hand</option>
              </NativeSelect></label>
          </>
        )}
        {draft.kind === 'path' && <label className={FIELD}><span>Orientation</span>
          <NativeSelect className={CONTROL} aria-label="Draft path orientation" value={draft.orientation ?? 'tangent'} onChange={e => assembly.setDraft({ orientation: e.target.value as PathOrientation })}>
            <option value="free">Free (position only)</option>
            <option value="tangent">Tangent (RMF)</option>
            <option value="up-locked">Up-locked (tangent + up)</option>
          </NativeSelect></label>}
        {draft.kind !== 'concentric' && draft.kind !== 'slot' && draft.kind !== 'ball' && draft.kind !== 'universal' && draft.kind !== 'cylindrical' && draft.kind !== 'gear' && draft.kind !== 'rack-pinion' && <label className="field check-row"><span>Flip</span>
          <input type="checkbox" className={TICK} aria-label="Mate flip" checked={draft.flip} onChange={e => assembly.setDraft({ flip: e.target.checked })} /></label>}
        <div className="kv">1 · Stays <b>{draft.picks[0] ? refText(draft.picks[0].ref) : 'click a face'}</b></div>
        <div className="kv">2 · Moves <b>{draft.picks[1] ? refText(draft.picks[1].ref) : draft.picks[0] ? 'click a face on another part' : '—'}</b></div>
        {draft.error && <div className="hud-error" role="status" aria-label="Mate refused"><div className="hud-error-title">Can’t mate these faces</div>{draft.error}</div>}
        {draft.kind === 'universal' && <div className="empty" aria-label="Universal axes">2 free turns: Stays Z is perpendicular to Moves X. Origins coincide.</div>}
        {draft.kind === 'cylindrical' && <div className="empty" aria-label="Cylindrical axes">1 free turn and 1 free slide along aligned connector Z axes.</div>}
        {draft.kind === 'path' && <div className="empty" aria-label="Path mate help">Pick a curve, edge, or slot on the fixed part, then a reference on the moving part. Scrub u/s in the inspector or drag in the viewport.</div>}
        {draft.kind === 'slot' && <div className="empty" aria-label="Slot mate help">Pick a straight or arc slot on the fixed part, then a cylindrical pin or axis on the moving part. Travel clamps at both slot ends.</div>}
        {draft.kind === 'gear' && <div className="empty" aria-label="Gear mate help">Pick rotary axes on Gear A and Gear B. Ratio = teethA / teethB; Reverse switches between external (opposite) and internal (same) spin.</div>}
        {draft.kind === 'rack-pinion' && <div className="empty" aria-label="Rack-and-pinion mate help">Pick the pinion rotary axis (1), then the rack linear direction (2). Moves rack by Δx = ±R · Δθ.</div>}
        {draft.kind === 'screw' && <div className="empty" aria-label="Screw mate help">Pick two coaxial cylindrical axes. Couples rotation and axial travel by pitchMmPerRev and thread handedness.</div>}
        <PlanePicker instances={instances} onPick={assembly.pickFace} />
        <ReferencePicker instances={instances} tableFor={tableFor} onPick={assembly.pickFace} />
        <details>
          <summary>Mate selection help</summary>
          <div className="empty">Choose two flat faces (coincident, distance, angle), two round faces (concentric, tangent), or a flat and a round one (tangent). Flat faces end up flush and facing each other. Fastened aligns connector origins, Z and X with no free motion.</div>
          {(draft.kind === 'universal' || draft.kind === 'cylindrical') && <div className="empty">Mate connector limits are unavailable. Robot motion uses {draft.kind === 'universal' ? 'two rotation axes' : 'one axial slide and one rotation'} and a logical intermediate link. Coupled mates and closed loops are unsupported.</div>}
        </details>
        <div className="flex flex-wrap gap-1"><Button variant="ghost" onClick={assembly.cancel}>Cancel</Button></div>
      </div>;
      })()}
      {!draft && problems.length > 0 && (
        <div className="hud-error" role="status" aria-label="Mate conflicts" style={{ marginBottom: 8 }}>
          <div className="hud-error-title">{problems.length} mate conflict{problems.length > 1 ? 's' : ''}</div>
          {problems.map(p => {
            const idx = mates.findIndex(m => m.id === p.mate);
            const label = idx >= 0 ? mateLabel(mates[idx], idx) : p.mate;
            return <div key={p.mate} style={{ marginTop: 4 }}><b>{label}</b>: {p.reason}</div>;
          })}
        </div>
      )}
      {mates.map((m, i) => {
        const p = problemOf(m.id);
        const gearRatio = m.kind === 'gear' ? (m.ratio ?? (m.teethA && m.teethB ? m.teethA / m.teethB : 1)) : 1;
        const summary = m.kind === 'distance' ? ` · ${fmt(m.distance ?? 0)} mm`
          : m.kind === 'angle' ? ` · ${fmt(m.angle ?? 0)}°`
          : (m.kind === 'path' || m.kind === 'slot') ? (m.pathDistance !== undefined ? ` · s=${fmt(Math.round(m.pathDistance * 100) / 100)} mm` : m.pathRatio !== undefined ? ` · u=${Math.round(m.pathRatio * 1000) / 1000}` : ' · free')
          : m.kind === 'gear' ? ` · ${fmt(Math.round(gearRatio * 1000) / 1000)}:1${m.reverse ? ' rev' : ''}${m.driveAngle !== undefined ? ` · ${fmt(Math.round(m.driveAngle * 100) / 100)}°` : ''}`
          : m.kind === 'rack-pinion' ? ` · R=${fmt(m.pitchRadius ?? 0)} mm${m.reverse ? ' rev' : ''}${m.driveDistance !== undefined ? ` · ${fmt(Math.round(m.driveDistance * 100) / 100)} mm` : m.driveAngle !== undefined ? ` · ${fmt(Math.round(m.driveAngle * 100) / 100)}°` : ''}`
          : m.kind === 'screw' ? ` · P=${fmt(m.pitchMmPerRev ?? 0)} mm ${m.hand === 'left' ? 'LH' : 'RH'}${m.driveAngle !== undefined ? ` · ${fmt(Math.round(m.driveAngle * 100) / 100)}°` : m.driveDistance !== undefined ? ` · ${fmt(Math.round(m.driveDistance * 100) / 100)} mm` : ''}`
          : '';
        return <button key={m.id} className={'ol mate' + (sel?.id === m.id ? ' sel' : '')} style={p ? { color: 'var(--warn)' } : undefined}
          title={p ? p.reason : `${refText(m.a)} → ${refText(m.b)}`} onClick={() => assembly.select(sel?.id === m.id ? null : m.id)}>
          <Icon name={p ? 'link_off'
            : m.kind === 'concentric' ? 'radio_button_checked'
            : m.kind === 'distance' ? 'straighten'
            : m.kind === 'angle' ? 'square_foot'
            : m.kind === 'tangent' ? 'radio_button_unchecked'
            : m.kind === 'lock' ? 'lock'
            : m.kind === 'path' ? 'polyline'
            : m.kind === 'slot' ? 'conversion_path'
            : m.kind === 'gear' ? 'settings'
            : m.kind === 'rack-pinion' ? 'swap_horiz'
            : m.kind === 'screw' ? 'refresh'
            : 'link'} small />
          {mateLabel(m, i)}{summary}<span className="muted"> · {partName(m.b.part)}</span></button>;
      })}
      {sel && <MateEditor key={sel.id} mate={sel} instances={instances} problem={problemOf(sel.id)?.reason} tableFor={tableFor} refText={refText}
        onEdit={patch => { const why = assembly.edit(sel.id, patch); if (why) onRefused(why); }} onDelete={() => assembly.remove(sel.id)} />}
      {!mates.length && !draft && <div className="empty">Place an instance by its faces: Add mate, then click a face that stays and a face on the part to move.</div>}
      {!!mates.length && <div className="empty" style={{ marginTop: 6 }}>The base part and fixed instances stay; mated parts follow when a part or a mate changes.</div>}
    </aside>
  );
}

function MateEditor({ mate, instances, problem, tableFor, refText, onEdit, onDelete }: {
  mate: Mate; instances: PartInstance[]; problem?: string; tableFor(part: string): FaceTable | undefined; refText(r: MateRef): string;
  onEdit(patch: Partial<Mate>): void; onDelete(): void;
}) {
  const fa = tableFor(mate.a.part)?.[mate.a.face], fb = tableFor(mate.b.part)?.[mate.b.face];
  let kinds: MateKind[] = [mate.kind];
  if (fa && fb) { try { kinds = mateKindsOf({ a: mate.a, b: mate.b }, { a: fa, b: fb }); } catch { /* Keep the selected kind visible for an invalid saved connector. */ } }
  if (mate.kind !== 'lock' && mate.kind !== 'cam') kinds = [...kinds, ...(['fastened', 'ball', 'universal', 'cylindrical', 'gear', 'rack-pinion', 'screw'] as const).filter(k => !kinds.includes(k))];
  if (!kinds.includes(mate.kind)) kinds = [mate.kind, ...kinds];
  const isPathOrSlot = mate.kind === 'path' || mate.kind === 'slot';
  const totalLen = isPathOrSlot ? (pathLengthOf(fa) ?? 0) : 0;
  const paramMode: 'ratio' | 'distance' | 'free' = mate.pathDistance !== undefined ? 'distance' : mate.pathRatio !== undefined ? 'ratio' : 'free';
  let liveS = mate.pathDistance !== undefined ? Math.max(0, Math.min(totalLen, mate.pathDistance))
    : mate.pathRatio !== undefined ? Math.max(0, Math.min(1, mate.pathRatio)) * totalLen : 0;
  if (isPathOrSlot && paramMode === 'free' && fa && fb) {
    const instB = instances.find(i => i.id === mate.b.part.split('/')[0]);
    const hostA = mate.a.part.split('/')[0];
    const instA = hostA === BASE ? null : instances.find(i => i.id === hostA);
    if (instB) {
      const proj = projectInstanceOnPathOrSlot(instB, mate, fa, fb, instA);
      if (proj) liveS = proj.s;
    }
  }
  const liveU = totalLen > 1e-9 ? Math.max(0, Math.min(1, liveS / totalLen)) : 0;
  const kindWord = mate.kind === 'path' ? 'Path' : 'Slot';
  const gearRatio = mate.ratio ?? (mate.teethA && mate.teethB ? mate.teethA / mate.teethB : 1);
  const gearDeg = mate.driveAngle ?? 0;
  const gearB = (mate.reverse ? 1 : -1) * gearRatio * gearDeg;
  const gearMin = Math.min(-360, Math.floor((gearDeg - 180) / 90) * 90);
  const gearMax = Math.max(360, Math.ceil((gearDeg + 180) / 90) * 90);
  const rackR = mate.pitchRadius ?? 20;
  const rackSign = mate.reverse ? -1 : 1;
  const rackMode: 'angle' | 'distance' | 'free' = mate.driveDistance !== undefined ? 'distance' : mate.driveAngle !== undefined ? 'angle' : 'free';
  const rackDeg = mate.driveAngle !== undefined ? mate.driveAngle : mate.driveDistance !== undefined ? (mate.driveDistance / (rackSign * rackR)) * (180 / Math.PI) : 0;
  const rackDist = mate.driveDistance !== undefined ? mate.driveDistance : rackSign * rackR * rackDeg * (Math.PI / 180);
  const screwPitch = mate.pitchMmPerRev ?? 2;
  const screwLead = ((mate.hand === 'left' ? -1 : 1) * screwPitch) / (2 * Math.PI);
  const screwMode: 'angle' | 'distance' | 'free' = mate.driveDistance !== undefined ? 'distance' : mate.driveAngle !== undefined ? 'angle' : 'free';
  const screwDeg = mate.driveAngle !== undefined ? mate.driveAngle : mate.driveDistance !== undefined ? (mate.driveDistance / screwLead) * (180 / Math.PI) : 0;
  const screwDist = mate.driveDistance !== undefined ? mate.driveDistance : screwLead * screwDeg * (Math.PI / 180);
  return (
    <div className="mate-edit" style={{ display: 'grid', gap: 6, marginTop: 8 }}>
      <div className="kv">Stays <b>{refText(mate.a)}</b></div>
      <div className="kv">Moves <b>{refText(mate.b)}</b></div>
      {!isPathOrSlot && <ConnectorEditor label="Stays" face={fa} value={mate.a.at} onChange={at => onEdit({ a: withConnector(mate.a, at) })} />}
      <ConnectorEditor label="Moves" face={fb} value={mate.b.at} onChange={at => onEdit({ b: withConnector(mate.b, at) })} />
      <label className={FIELD}><span>Type</span>
        <NativeSelect className={CONTROL} aria-label="Edit mate type" value={mate.kind} onChange={e => {
          const kind = e.target.value as MateKind;
          if (kind === 'fastened' || kind === 'ball' || kind === 'universal' || kind === 'cylindrical') { onEdit({ kind }); return; }
          if (kind === 'path') { onEdit({ kind, orientation: mate.orientation ?? 'tangent', pathRatio: mate.pathRatio ?? 0.5 }); return; }
          if (kind === 'slot') { onEdit({ kind, pathRatio: mate.pathRatio ?? 0.5 }); return; }
          if (kind === 'gear') { onEdit({ kind, ratio: mate.ratio ?? 1 }); return; }
          if (kind === 'rack-pinion') { onEdit({ kind, pitchRadius: mate.pitchRadius ?? 20 }); return; }
          if (kind === 'screw') { onEdit({ kind, pitchMmPerRev: mate.pitchMmPerRev ?? 2, hand: mate.hand ?? 'right' }); return; }
          onEdit({ kind, distance: kind === 'distance' ? mate.distance ?? 0 : undefined, angle: kind === 'angle' ? mate.angle ?? 90 : undefined, ...(kind === 'concentric' ? { flip: undefined } : {}) });
        }}>{kinds.map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</NativeSelect></label>
      {mate.kind === 'distance' && <NumberField label="Distance" value={mate.distance ?? 0} onCommit={v => onEdit({ distance: v })} />}
      {mate.kind === 'angle' && <NumberField label="Angle" unit="°" value={mate.angle ?? 0} onCommit={v => onEdit({ angle: v })} />}
      {mate.kind === 'path' && (
        <>
          <label className={FIELD}><span>Orientation</span>
            <NativeSelect className={CONTROL} aria-label="Path orientation" value={mate.orientation ?? 'free'} onChange={e => onEdit({ orientation: e.target.value as PathOrientation })}>
              <option value="free">Free (position only)</option>
              <option value="tangent">Tangent (RMF)</option>
              <option value="up-locked">Up-locked (tangent + up)</option>
            </NativeSelect></label>
          {mate.orientation === 'up-locked' && (
            <div className="grid gap-1" aria-label="Path up vector">
              {(['X', 'Y', 'Z'] as const).map((axis, k) => (
                <NumberField key={axis} label={`Up ${axis}`} unit="" value={(mate.upVector ?? [0, 0, 1])[k]}
                  onCommit={v => {
                    const next: Vec3 = [...(mate.upVector ?? [0, 0, 1])];
                    next[k] = v;
                    onEdit({ upVector: next });
                  }} />
              ))}
            </div>
          )}
        </>
      )}
      {isPathOrSlot && (
        <div className="grid gap-1.5" aria-label={`${kindWord} travel controls`}>
          <label className={FIELD}><span>Drive</span>
            <NativeSelect className={CONTROL} aria-label={`${kindWord} parameter mode`} value={paramMode} onChange={e => {
              const mode = e.target.value as 'ratio' | 'distance' | 'free';
              if (mode === 'ratio') onEdit({ pathRatio: Math.round(liveU * 1000) / 1000 });
              else if (mode === 'distance') onEdit({ pathDistance: Math.round(liveS * 1000) / 1000 });
              else onEdit({ pathRatio: undefined, pathDistance: undefined });
            }}>
              <option value="ratio">Ratio u (0 – 1)</option>
              <option value="distance">Arc length s (0 – {fmt(Math.round(totalLen * 100) / 100)} mm)</option>
              <option value="free">Free drag (viewport)</option>
            </NativeSelect></label>
          <label className="grid gap-1" style={{ fontSize: 11 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>{paramMode === 'distance' ? 'Arc length s' : 'Position u'}</span>
              <b aria-label={`${kindWord} readout`}>u = {liveU.toFixed(3)} · {fmt(Math.round(liveS * 100) / 100)} / {fmt(Math.round(totalLen * 100) / 100)} mm</b>
            </div>
            <input
              type="range"
              aria-label={`${kindWord} position slider`}
              min={0}
              max={paramMode === 'distance' ? Math.max(0.001, totalLen) : 1}
              step={paramMode === 'distance' ? Math.max(0.01, totalLen / 200) : 0.005}
              value={paramMode === 'distance' ? liveS : liveU}
              onChange={e => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v)) return;
                if (paramMode === 'distance') onEdit({ pathDistance: Math.round(v * 1000) / 1000 });
                else onEdit({ pathRatio: Math.round(v * 10000) / 10000 });
              }}
              style={{ width: '100%', accentColor: 'var(--accent, #2563eb)' }}
            />
          </label>
          {paramMode === 'distance'
            ? <NumberField label="s" unit="mm" value={Math.round(liveS * 1000) / 1000} onCommit={v => onEdit({ pathDistance: v })} />
            : <NumberField label="u" unit="" value={Math.round(liveU * 10000) / 10000} onCommit={v => onEdit({ pathRatio: v })} />}
          <div className="empty" aria-label={`${kindWord} freedom`}>
            {mate.kind === 'path'
              ? `Follows curve (${fmt(Math.round(totalLen * 100) / 100)} mm) with ${mate.orientation ?? 'free'} orientation. Scrub slider or drag part in viewport.`
              : `Pin travels inside ${fa?.kind === 'slot' && fa.slotKind === 'arc' ? 'arc' : 'straight'} slot (0 – ${fmt(Math.round(totalLen * 100) / 100)} mm) and clamps at both ends.`}
          </div>
        </div>
      )}
      {mate.kind === 'gear' && (
        <div className="grid gap-1.5" aria-label="Gear link controls">
          <NumberField label="Ratio" unit="" value={Math.round(gearRatio * 10000) / 10000} onCommit={v => onEdit({ ratio: v })} />
          {mate.teethA !== undefined && mate.teethB !== undefined && (
            <>
              <NumberField label="Teeth A" unit="T" value={mate.teethA} onCommit={v => onEdit({ teethA: v, teethB: mate.teethB })} />
              <NumberField label="Teeth B" unit="T" value={mate.teethB} onCommit={v => onEdit({ teethA: mate.teethA, teethB: v })} />
            </>
          )}
          <label className="field check-row"><span>Reverse (internal)</span>
            <input type="checkbox" className={TICK} aria-label="Gear reverse" checked={!!mate.reverse} onChange={e => onEdit({ reverse: e.target.checked })} /></label>
          <label className="grid gap-1" style={{ fontSize: 11 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Drive θ</span>
              <b aria-label="Gear readout">A = {fmt(Math.round(gearDeg * 100) / 100)}° · B = {fmt(Math.round(gearB * 100) / 100)}°</b>
            </div>
            <input
              type="range"
              aria-label="Gear drive angle slider"
              min={gearMin}
              max={gearMax}
              step={1}
              value={gearDeg}
              onChange={e => {
                const v = Number(e.target.value);
                if (Number.isFinite(v)) onEdit({ driveAngle: Math.round(v * 100) / 100 });
              }}
              style={{ width: '100%', accentColor: 'var(--accent, #2563eb)' }}
            />
          </label>
          <NumberField label="Drive angle" unit="°" value={Math.round(gearDeg * 1000) / 1000} onCommit={v => onEdit({ driveAngle: v })} />
          {mate.driveAngle !== undefined && (
            <div className="flex flex-wrap gap-1">
              <Button variant="ghost" onClick={() => onEdit({ driveAngle: 0 })}>Reset 0°</Button>
              <Button variant="ghost" onClick={() => onEdit({ driveAngle: undefined })}>Release</Button>
            </div>
          )}
          <div className="empty" aria-label="Gear freedom">
            {mate.reverse ? 'Internal mesh (same spin direction)' : 'External mesh (opposite spin direction)'} with ratio {fmt(Math.round(gearRatio * 10000) / 10000)}:1.
          </div>
        </div>
      )}
      {mate.kind === 'rack-pinion' && (
        <div className="grid gap-1.5" aria-label="Rack-pinion link controls">
          <NumberField label="Pitch radius" unit="mm" value={rackR} onCommit={v => onEdit({ pitchRadius: v })} />
          <label className="field check-row"><span>Reverse</span>
            <input type="checkbox" className={TICK} aria-label="Rack-pinion reverse" checked={!!mate.reverse} onChange={e => onEdit({ reverse: e.target.checked })} /></label>
          <label className={FIELD}><span>Drive</span>
            <NativeSelect className={CONTROL} aria-label="Rack-pinion parameter mode" value={rackMode} onChange={e => {
              const mode = e.target.value as 'angle' | 'distance' | 'free';
              if (mode === 'angle') onEdit({ driveAngle: Math.round(rackDeg * 100) / 100 });
              else if (mode === 'distance') onEdit({ driveDistance: Math.round(rackDist * 1000) / 1000 });
              else onEdit({ driveAngle: undefined, driveDistance: undefined });
            }}>
              <option value="angle">Pinion angle θ (°)</option>
              <option value="distance">Rack travel x (mm)</option>
              <option value="free">Free drag (viewport)</option>
            </NativeSelect></label>
          <label className="grid gap-1" style={{ fontSize: 11 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>{rackMode === 'distance' ? 'Rack travel x' : 'Pinion angle θ'}</span>
              <b aria-label="Rack-pinion readout">θ = {fmt(Math.round(rackDeg * 100) / 100)}° · Δx = {fmt(Math.round(rackDist * 1000) / 1000)} mm</b>
            </div>
            <input
              type="range"
              aria-label="Rack-pinion drive slider"
              min={rackMode === 'distance' ? Math.min(-200, Math.floor(rackDist - 50)) : Math.min(-720, Math.floor((rackDeg - 180) / 90) * 90)}
              max={rackMode === 'distance' ? Math.max(200, Math.ceil(rackDist + 50)) : Math.max(720, Math.ceil((rackDeg + 180) / 90) * 90)}
              step={rackMode === 'distance' ? 0.5 : 1}
              value={rackMode === 'distance' ? rackDist : rackDeg}
              onChange={e => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v)) return;
                if (rackMode === 'distance') onEdit({ driveDistance: Math.round(v * 1000) / 1000 });
                else onEdit({ driveAngle: Math.round(v * 100) / 100 });
              }}
              style={{ width: '100%', accentColor: 'var(--accent, #2563eb)' }}
            />
          </label>
          {rackMode === 'distance'
            ? <NumberField label="Rack travel" unit="mm" value={Math.round(rackDist * 1000) / 1000} onCommit={v => onEdit({ driveDistance: v })} />
            : <NumberField label="Pinion angle" unit="°" value={Math.round(rackDeg * 1000) / 1000} onCommit={v => onEdit({ driveAngle: v })} />}
          <div className="empty" aria-label="Rack-pinion freedom">
            Couples pinion rotation and rack travel by Δx = {mate.reverse ? '−' : '+'}R · Δθ (R = {fmt(rackR)} mm).
          </div>
        </div>
      )}
      {mate.kind === 'screw' && (
        <div className="grid gap-1.5" aria-label="Screw link controls">
          <NumberField label="Pitch" unit="mm/rev" value={screwPitch} onCommit={v => onEdit({ pitchMmPerRev: v })} />
          <label className={FIELD}><span>Hand</span>
            <NativeSelect className={CONTROL} aria-label="Screw hand" value={mate.hand ?? 'right'} onChange={e => onEdit({ hand: e.target.value as ScrewHand })}>
              <option value="right">Right-hand</option>
              <option value="left">Left-hand</option>
            </NativeSelect></label>
          <label className={FIELD}><span>Drive</span>
            <NativeSelect className={CONTROL} aria-label="Screw parameter mode" value={screwMode} onChange={e => {
              const mode = e.target.value as 'angle' | 'distance' | 'free';
              if (mode === 'angle') onEdit({ driveAngle: Math.round(screwDeg * 100) / 100 });
              else if (mode === 'distance') onEdit({ driveDistance: Math.round(screwDist * 1000) / 1000 });
              else onEdit({ driveAngle: undefined, driveDistance: undefined });
            }}>
              <option value="angle">Rotation θ (°)</option>
              <option value="distance">Axial travel z (mm)</option>
              <option value="free">Free drag (viewport)</option>
            </NativeSelect></label>
          <label className="grid gap-1" style={{ fontSize: 11 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>{screwMode === 'distance' ? 'Axial travel z' : 'Rotation θ'}</span>
              <b aria-label="Screw readout">θ = {fmt(Math.round(screwDeg * 100) / 100)}° · Δz = {fmt(Math.round(screwDist * 1000) / 1000)} mm</b>
            </div>
            <input
              type="range"
              aria-label="Screw drive slider"
              min={screwMode === 'distance' ? Math.min(-50, Math.floor(screwDist - 10)) : Math.min(-720, Math.floor((screwDeg - 180) / 90) * 90)}
              max={screwMode === 'distance' ? Math.max(50, Math.ceil(screwDist + 10)) : Math.max(720, Math.ceil((screwDeg + 180) / 90) * 90)}
              step={screwMode === 'distance' ? 0.1 : 1}
              value={screwMode === 'distance' ? screwDist : screwDeg}
              onChange={e => {
                const v = Number(e.target.value);
                if (!Number.isFinite(v)) return;
                if (screwMode === 'distance') onEdit({ driveDistance: Math.round(v * 1000) / 1000 });
                else onEdit({ driveAngle: Math.round(v * 100) / 100 });
              }}
              style={{ width: '100%', accentColor: 'var(--accent, #2563eb)' }}
            />
          </label>
          {screwMode === 'distance'
            ? <NumberField label="Axial travel" unit="mm" value={Math.round(screwDist * 1000) / 1000} onCommit={v => onEdit({ driveDistance: v })} />
            : <NumberField label="Rotation" unit="°" value={Math.round(screwDeg * 1000) / 1000} onCommit={v => onEdit({ driveAngle: v })} />}
          <div className="empty" aria-label="Screw freedom">
            Helical coupling: 1 turn = {mate.hand === 'left' ? '−' : '+'}{fmt(screwPitch)} mm/rev ({mate.hand === 'left' ? 'left-hand' : 'right-hand'}).
          </div>
        </div>
      )}
      {mate.kind === 'fastened' && <div className="empty" aria-label="Fastened freedom">0 DoF: the connector origins, Z and X stay aligned.</div>}
      {mate.kind === 'cylindrical' ? <div className="empty" aria-label="Cylindrical freedom">1 free turn and 1 free slide along aligned connector Z axes. Mate connector limits are unavailable. Robot motion uses one axial slide and one rotation with a logical intermediate link. Coupled mates and closed loops are unsupported.</div> : mate.kind === 'universal' ? <div className="empty" aria-label="Universal freedom">2 free turns: Stays Z is perpendicular to Moves X. Origins coincide. Mate connector limits are unavailable. Robot motion uses two rotation axes and a logical intermediate link. Coupled mates and closed loops are unsupported.</div> : mate.kind === 'ball' ? <div className="empty" aria-label="Ball freedom">3 free turns: only the connector origins coincide.</div> : mate.kind === 'lock' ? <div className="empty">Moves with {refText(mate.a)} as one piece, where it stood when locked.</div>
        : (mate.kind === 'gear' || mate.kind === 'rack-pinion') ? null
        : (mate.kind === 'concentric' || mate.kind === 'slot' || mate.kind === 'screw')
        ? <label className={FIELD}><span>Axes</span>
          <NativeSelect className={CONTROL} aria-label="Mate axes" value={mate.flip === undefined ? 'either' : mate.flip ? 'reversed' : 'same'}
            onChange={e => onEdit({ flip: e.target.value === 'either' ? undefined : e.target.value === 'reversed' })}>
            <option value="either">Either way</option><option value="same">Same direction</option><option value="reversed">Reversed</option>
          </NativeSelect></label>
        : <label className="field check-row"><span>Flip</span>
          <input type="checkbox" className={TICK} aria-label="Edit mate flip" checked={!!mate.flip} onChange={e => onEdit({ flip: e.target.checked || undefined })} /></label>}
      {problem && <div className="hud-error" role="status"><div className="hud-error-title">Not met</div>{problem}</div>}
      <div className="flex flex-wrap gap-1"><Button variant="ghost" onClick={onDelete}>Delete mate</Button></div>
    </div>
  );
}

/** Locks the selected part to another part (or the base part) where it stands. */
function LockRow({ instance, instances, onLock }: { instance: string; instances: PartInstance[]; onLock(to: string): void }) {
  const [to, setTo] = useState(BASE);
  return (
    <label className={FIELD}><span>Lock to</span>
      <span style={{ display: 'flex', gap: 6, minWidth: 0 }}>
        <NativeSelect className={CONTROL} aria-label="Lock to" value={to} onChange={e => setTo(e.target.value)} style={{ flex: 1, minWidth: 0 }}>
          <option value={BASE}>Base part</option>
          {instances.filter(i => i.id !== instance).map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
        </NativeSelect>
        <Button type="button" variant="ghost" onClick={() => onLock(to)}>Lock</Button>
      </span></label>
  );
}

/** An origin plane of a part as the next pick: the part, then XY, XZ or YZ. */
function PlanePicker({ instances, onPick }: { instances: PartInstance[]; onPick(ref: MateRef): void }) {
  const [part, setPart] = useState(BASE);
  return (<>
    <label className={FIELD}><span>Or a plane of</span>
      <NativeSelect className={CONTROL} aria-label="Plane of" value={part} onChange={e => setPart(e.target.value)}>
        <option value={BASE}>Base part</option>
        {instances.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
      </NativeSelect></label>
    <div className="row-actions" style={{ display: 'flex', gap: 6, paddingLeft: 84 }}>
      {(['xy', 'xz', 'yz'] as const).map(p => <Button key={p} type="button" variant="ghost" aria-label={`Pick ${p.toUpperCase()} plane`} onClick={() => onPick({ part, face: `origin:${p}` })}>{p.toUpperCase()}</Button>)}
    </div>
  </>);
}

/** Persistent geometry choices also expose edges until the GPU lane supplies viewport edge picking. */
function ReferencePicker({ instances, tableFor, onPick }: { instances: PartInstance[]; tableFor(part: string): FaceTable | undefined; onPick(ref: MateRef): void }) {
  const [part, setPart] = useState(BASE), [face, setFace] = useState('');
  const [at, setAt] = useState<Connector | undefined>();
  const table = tableFor(part), entries = Object.keys(table ?? {}), name = entries.includes(face) ? face : entries[0] ?? '';
  return <div className="grid gap-1" aria-label="Mate reference picker">
    <label className={FIELD}><span>Reference of</span><NativeSelect className={CONTROL} aria-label="Reference part" value={part} onChange={e => { setPart(e.target.value); setFace(''); setAt(undefined); }}>
      <option value={BASE}>Base part</option>{instances.map(i => <option key={i.id} value={i.id}>{i.name}</option>)}
    </NativeSelect></label>
    <label className={FIELD}><span>Geometry</span><NativeSelect className={CONTROL} aria-label="Reference geometry" value={name} onChange={e => { setFace(e.target.value); setAt(undefined); }}>
      {entries.map(n => <option key={n} value={n}>{faceLabel(n, table)} · {n}</option>)}
    </NativeSelect></label>
    <ConnectorEditor label="Pick" face={table?.[name]} value={at} onChange={next => setAt(next ?? undefined)} />
    <Button variant="ghost" disabled={!name} aria-label="Pick mate reference" onClick={() => onPick({ part, face: name, ...(at !== undefined ? { at } : {}) })}>Pick reference</Button>
  </div>;
}

function NumberField({ label, value, onCommit, unit = 'mm' }: { label: string; value: number; onCommit(v: number): void; unit?: string }) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  // A refused value goes back to the one in force (an accepted one comes back as the new value).
  const commit = () => { const v = Number(draft); if (draft.trim() !== '' && Number.isFinite(v) && v !== value) onCommit(v); setDraft(String(value)); };
  return <label className={FIELD}><span>{label}</span><span className="num"><input aria-label={`Mate ${label.toLowerCase()}`} type="number" step="any" value={draft}
    onChange={e => setDraft(e.target.value)} onBlur={commit} onKeyDown={e => { if (e.key === 'Enter') commit(); }} /><em>{unit}</em></span></label>;
}

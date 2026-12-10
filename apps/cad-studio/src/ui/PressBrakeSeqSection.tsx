import { useMemo, useState } from 'react';
import type { BendProcessKind, SheetMaterialGrade } from '@barocss/cad-sheet';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { InspectorSection, MetricCard, MetricGrid } from '@/components/ui/inspector';
import { NativeSelect } from '@/components/ui/native-select';
import {
  BEND_ORDER_OPTIONS,
  BEND_PROCESS_OPTIONS,
  BRAKE_ENCLOSURE_PRESETS,
  SHEET_MATERIAL_GRADE_OPTIONS,
  evaluatePressBrakePanel,
  getBrakePreset,
  type BendOrderPresetId,
  type BrakePresetId,
} from './pressBrakeSeqPanelModel';

export function PressBrakeSeqSection() {
  const init = BRAKE_ENCLOSURE_PRESETS[0];
  const [presetId, setPresetId] = useState<BrakePresetId>(init.id);
  const [orderId, setOrderId] = useState<BendOrderPresetId>('short-first');
  const [material, setMaterial] = useState<SheetMaterialGrade>(init.material);
  const [process, setProcess] = useState<BendProcessKind>(init.process);
  const [thicknessMM, setThicknessMM] = useState<number>(init.thicknessMM);
  const [bendRadiusMM, setBendRadiusMM] = useState<number>(init.bendRadiusMM);
  const [bendAngleDeg, setBendAngleDeg] = useState<number>(init.bendAngleDeg);
  const [punchHeightMM, setPunchHeightMM] = useState<number>(init.tooling.punchHeightMM);
  const [punchBodyWidthMM, setPunchBodyWidthMM] = useState<number>(init.tooling.punchBodyWidthMM);
  const [gooseneckReliefMM, setGooseneckReliefMM] = useState<number>(init.tooling.gooseneckReliefMM);

  const selectPreset = (nextId: BrakePresetId) => {
    const p = getBrakePreset(nextId);
    setPresetId(p.id);
    setMaterial(p.material);
    setProcess(p.process);
    setThicknessMM(p.thicknessMM);
    setBendRadiusMM(p.bendRadiusMM);
    setBendAngleDeg(p.bendAngleDeg);
    setPunchHeightMM(p.tooling.punchHeightMM);
    setPunchBodyWidthMM(p.tooling.punchBodyWidthMM);
    setGooseneckReliefMM(p.tooling.gooseneckReliefMM);
  };

  const evalRes = useMemo(() => {
    try {
      return evaluatePressBrakePanel({
        presetId,
        orderId,
        material,
        process,
        thicknessMM,
        bendRadiusMM,
        bendAngleDeg,
        punchHeightMM,
        punchBodyWidthMM,
        gooseneckReliefMM,
      });
    } catch {
      return null;
    }
  }, [
    presetId,
    orderId,
    material,
    process,
    thicknessMM,
    bendRadiusMM,
    bendAngleDeg,
    punchHeightMM,
    punchBodyWidthMM,
    gooseneckReliefMM,
  ]);

  const maxAbsClear = evalRes
    ? Math.max(20, ...evalRes.simulation.steps.map((s) => Math.abs(s.clearanceMM)))
    : 40;

  return (
    <div className="flex flex-col gap-2.5" data-press-brake-seq-panel="true">
      <InspectorSection
        title="Press Brake Bend Sequence &amp; K-Factor"
        meta={
          evalRes && (
            <Badge
              variant={evalRes.simulation.collisionFree ? 'secondary' : 'destructive'}
              className="font-mono text-[10px]"
            >
              {evalRes.simulation.collisionFree
                ? `CLEAR +${evalRes.simulation.minClearanceMM.toFixed(1)} mm`
                : `CLASH STEP ${(evalRes.simulation.collidingStepIndex ?? 0) + 1}`}
            </Badge>
          )
        }
      >
        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Enclosure &amp; Tooling Preset</span>
          <NativeSelect
            value={presetId}
            onChange={(e) => selectPreset(e.target.value as BrakePresetId)}
            className="h-7 text-[11px]"
            data-cad-field="brake-enclosure-preset"
          >
            {BRAKE_ENCLOSURE_PRESETS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        <div className="grid grid-cols-2 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Bend Order</span>
            <NativeSelect
              value={orderId}
              onChange={(e) => setOrderId(e.target.value as BendOrderPresetId)}
              className="h-7 text-[11px]"
              data-cad-field="brake-order-select"
            >
              {BEND_ORDER_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </NativeSelect>
          </label>

          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Sheet Alloy</span>
            <NativeSelect
              value={material}
              onChange={(e) => setMaterial(e.target.value as SheetMaterialGrade)}
              className="h-7 text-[11px]"
            >
              {SHEET_MATERIAL_GRADE_OPTIONS.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </NativeSelect>
          </label>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Thick t (mm)</span>
            <Input
              type="number"
              min="0.4"
              step="0.2"
              value={thicknessMM}
              onChange={(e) => setThicknessMM(Math.max(0.4, Number(e.target.value) || 1.5))}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Inside R</span>
            <Input
              type="number"
              min="0.2"
              step="0.5"
              value={bendRadiusMM}
              onChange={(e) => setBendRadiusMM(Math.max(0.2, Number(e.target.value) || 2))}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Angle (°)</span>
            <Input
              type="number"
              min="15"
              max="165"
              step="5"
              value={bendAngleDeg}
              onChange={(e) => setBendAngleDeg(Math.max(15, Math.min(165, Number(e.target.value) || 90)))}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <div className="grid grid-cols-3 gap-1.5">
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Punch H</span>
            <Input
              type="number"
              min="40"
              step="5"
              value={punchHeightMM}
              onChange={(e) => setPunchHeightMM(Math.max(40, Number(e.target.value) || 100))}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Punch W</span>
            <Input
              type="number"
              min="15"
              step="5"
              value={punchBodyWidthMM}
              onChange={(e) => setPunchBodyWidthMM(Math.max(15, Number(e.target.value) || 50))}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
          <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
            <span>Relief</span>
            <Input
              type="number"
              min="0"
              step="4"
              value={gooseneckReliefMM}
              onChange={(e) => setGooseneckReliefMM(Math.max(0, Number(e.target.value) || 0))}
              className="h-6 px-1.5 font-mono text-[11px]"
            />
          </label>
        </div>

        <label className="flex flex-col gap-0.5 text-[10.5px] text-muted-foreground">
          <span>Bending Process</span>
          <NativeSelect
            value={process}
            onChange={(e) => setProcess(e.target.value as BendProcessKind)}
            className="h-7 text-[11px]"
          >
            {BEND_PROCESS_OPTIONS.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </NativeSelect>
        </label>

        {evalRes && (
          <>
            <div className="rounded-md border border-[var(--line-soft)] bg-[var(--panel-2)] p-2">
              <div className="mb-1 flex items-center justify-between text-[10px] text-[var(--muted)]">
                <span>Gooseneck Clearance</span>
                <span className="font-mono text-foreground">
                  Min {evalRes.simulation.minClearanceMM.toFixed(1)} mm
                </span>
              </div>
              <svg
                viewBox="0 0 220 88"
                className="h-[88px] w-full"
                role="img"
                aria-label="Press brake bend step clearance bar chart"
              >
                <line x1={70} y1={6} x2={70} y2={82} stroke="var(--muted)" strokeWidth={0.9} strokeDasharray="3 2" />
                {evalRes.simulation.steps.map((st, idx) => {
                  const y = 10 + idx * 18;
                  const barPx = Math.min(130, (Math.abs(st.clearanceMM) / maxAbsClear) * 110);
                  const x = st.clearanceMM >= 0 ? 70 : Math.max(8, 70 - barPx);
                  return (
                    <g key={st.flangeId}>
                      <text
                        x={4}
                        y={y + 10}
                        fill="var(--muted)"
                        fontSize={8.5}
                        fontFamily="ui-monospace, monospace"
                      >
                        {idx + 1}. {st.side.toUpperCase()}
                      </text>
                      <rect
                        x={x}
                        y={y + 2}
                        width={Math.max(4, barPx)}
                        height={11}
                        rx={2}
                        fill={st.collision ? '#ef4444' : 'var(--accent)'}
                        fillOpacity={0.85}
                      />
                      <text
                        x={216}
                        y={y + 10}
                        textAnchor="end"
                        fill={st.collision ? '#fca5a5' : '#e2e8f0'}
                        fontSize={8.5}
                        fontFamily="ui-monospace, monospace"
                      >
                        {st.clearanceMM >= 0 ? '+' : ''}
                        {st.clearanceMM.toFixed(1)}
                      </text>
                    </g>
                  );
                })}
              </svg>
            </div>

            {!evalRes.simulation.collisionFree && orderId !== 'auto-recommended' && (
              <Button
                type="button"
                size="xs"
                variant="default"
                onClick={() => setOrderId('auto-recommended')}
                className="w-full"
                data-cad-action="apply-recommended-bend-order"
              >
                Apply Safe Order ({evalRes.simulation.recommendedOrder.map((s) => s[0].toUpperCase()).join('→')})
              </Button>
            )}

            <MetricGrid>
              <MetricCard
                label="K-Factor (R/t)"
                value={`${evalRes.kLookup.kFactor.toFixed(3)} (${evalRes.kLookup.rOverT.toFixed(1)})`}
              />
              <MetricCard
                label="Bend Allowance"
                value={`${evalRes.kLookup.bendAllowanceMM.toFixed(2)} mm`}
              />
              <MetricCard
                label="Outside Setback"
                value={`${evalRes.kLookup.outsideSetbackMM.toFixed(2)} mm`}
              />
              <MetricCard
                label="Bend Deduction"
                value={`${evalRes.kLookup.bendDeductionMM.toFixed(2)} mm`}
              />
            </MetricGrid>
          </>
        )}
      </InspectorSection>
    </div>
  );
}

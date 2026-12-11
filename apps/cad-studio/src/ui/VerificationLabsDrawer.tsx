import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, ChevronLeft, ChevronRight, Search, X } from 'lucide-react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DockTab, DockTabs } from '@/components/ui/inspector';
import { PanelCard } from '@/components/ui/panel';
import {
  filterVerificationLabs,
  getVerificationLabIndexInCategory,
  stepVerificationLabInCategory,
  VERIFICATION_LAB_CATEGORIES,
  VERIFICATION_LAB_CATEGORY_LABELS,
  VERIFICATION_LAB_ENTRIES,
  type VerificationLabCategory,
  type VerificationLabCategoryId,
  type VerificationLabEntry,
  type VerificationLabId,
} from './verificationLabsSearchModel';

export {
  VERIFICATION_LAB_CATEGORIES,
  VERIFICATION_LAB_ENTRIES,
  type VerificationLabCategory,
  type VerificationLabCategoryId,
  type VerificationLabEntry,
  type VerificationLabId,
};

// Domain & Plant Labs
const AssemblyKinematicsLabPanel = lazy(() =>
  import('./AssemblyKinematicsLabPanel').then(m => ({ default: m.AssemblyKinematicsLabPanel })),
);
const AssociativeDrawingLabPanel = lazy(() =>
  import('./AssociativeDrawingLabPanel').then(m => ({ default: m.AssociativeDrawingLabPanel })),
);
const DirectModelingLabPanel = lazy(() =>
  import('./DirectModelingLabPanel').then(m => ({ default: m.DirectModelingLabPanel })),
);
const SheetMetalNestingLabPanel = lazy(() =>
  import('./SheetMetalNestingLabPanel').then(m => ({ default: m.SheetMetalNestingLabPanel })),
);
const AdditiveTpmsSimpLabPanel = lazy(() =>
  import('./AdditiveTpmsSimpLabPanel').then(m => ({ default: m.AdditiveTpmsSimpLabPanel })),
);
const EcadMcadHarnessLabPanel = lazy(() =>
  import('./EcadMcadHarnessLabPanel').then(m => ({ default: m.EcadMcadHarnessLabPanel })),
);
const RoboticsUrdfIkLabPanel = lazy(() =>
  import('./RoboticsUrdfIkLabPanel').then(m => ({ default: m.RoboticsUrdfIkLabPanel })),
);
const ReverseEngineeringLabPanel = lazy(() =>
  import('./ReverseEngineeringLabPanel').then(m => ({ default: m.ReverseEngineeringLabPanel })),
);
const MoldDesignLabPanel = lazy(() =>
  import('./MoldDesignLabPanel').then(m => ({ default: m.MoldDesignLabPanel })),
);
const ToleranceStackUpLabPanel = lazy(() =>
  import('./ToleranceStackUpLabPanel').then(m => ({ default: m.ToleranceStackUpLabPanel })),
);
const PipingHvacLabPanel = lazy(() =>
  import('./PipingHvacLabPanel').then(m => ({ default: m.PipingHvacLabPanel })),
);
const OpenCadScriptingLabPanel = lazy(() =>
  import('./OpenCadScriptingLabPanel').then(m => ({ default: m.OpenCadScriptingLabPanel })),
);
const CompositePlyDrapingLabPanel = lazy(() =>
  import('./CompositePlyDrapingLabPanel').then(m => ({ default: m.CompositePlyDrapingLabPanel })),
);
const BimErgoTwinLabPanel = lazy(() =>
  import('./BimErgoTwinLabPanel').then(m => ({ default: m.BimErgoTwinLabPanel })),
);

// Simulation & CAE Labs
const StructuralFeaLabPanel = lazy(() =>
  import('./StructuralFeaLabPanel').then(m => ({ default: m.StructuralFeaLabPanel })),
);
const FemSolidValidationPanel = lazy(() =>
  import('./FemSolidValidationPanel').then(m => ({ default: m.FemSolidValidationPanel })),
);
const AssemblyPreviewScalingPanel = lazy(() =>
  import('./AssemblyPreviewScalingPanel').then(m => ({ default: m.AssemblyPreviewScalingPanel })),
);
const GpuEngineShowcaseLabPanel = lazy(() =>
  import('./GpuEngineShowcaseLabPanel').then(m => ({ default: m.GpuEngineShowcaseLabPanel })),
);
const BehavioralModelingLabPanel = lazy(() =>
  import('./BehavioralModelingLabPanel').then(m => ({ default: m.BehavioralModelingLabPanel })),
);
const EngineeringCalculatorsLabPanel = lazy(() =>
  import('./EngineeringCalculatorsLabPanel').then(m => ({ default: m.EngineeringCalculatorsLabPanel })),
);
const SpaceFrameDsmLabPanel = lazy(() =>
  import('./SpaceFrameDsmLabPanel').then(m => ({ default: m.SpaceFrameDsmLabPanel })),
);
const ShrinkFitVesselLabPanel = lazy(() =>
  import('./ShrinkFitVesselLabPanel').then(m => ({ default: m.ShrinkFitVesselLabPanel })),
);
const BatteryHxThermalLabPanel = lazy(() =>
  import('./BatteryHxThermalLabPanel').then(m => ({ default: m.BatteryHxThermalLabPanel })),
);
const RotorVibrationLabPanel = lazy(() =>
  import('./RotorVibrationLabPanel').then(m => ({ default: m.RotorVibrationLabPanel })),
);
const AeroAcousticsLabPanel = lazy(() =>
  import('./AeroAcousticsLabPanel').then(m => ({ default: m.AeroAcousticsLabPanel })),
);
const ContactSpringsLabPanel = lazy(() =>
  import('./ContactSpringsLabPanel').then(m => ({ default: m.ContactSpringsLabPanel })),
);
const OpticsPhotonicsLabPanel = lazy(() =>
  import('./OpticsPhotonicsLabPanel').then(m => ({ default: m.OpticsPhotonicsLabPanel })),
);
const PrecisionDrivesLabPanel = lazy(() =>
  import('./PrecisionDrivesLabPanel').then(m => ({ default: m.PrecisionDrivesLabPanel })),
);
const PowerVacuumLabPanel = lazy(() =>
  import('./PowerVacuumLabPanel').then(m => ({ default: m.PowerVacuumLabPanel })),
);
const ThermalUltrasonicLabPanel = lazy(() =>
  import('./ThermalUltrasonicLabPanel').then(m => ({ default: m.ThermalUltrasonicLabPanel })),
);
const FluidHvacLabPanel = lazy(() =>
  import('./FluidHvacLabPanel').then(m => ({ default: m.FluidHvacLabPanel })),
);
const BrakesClutchesLabPanel = lazy(() =>
  import('./BrakesClutchesLabPanel').then(m => ({ default: m.BrakesClutchesLabPanel })),
);
const MagneticPiezoLabPanel = lazy(() =>
  import('./MagneticPiezoLabPanel').then(m => ({ default: m.MagneticPiezoLabPanel })),
);
const LinkagesHoistsLabPanel = lazy(() =>
  import('./LinkagesHoistsLabPanel').then(m => ({ default: m.LinkagesHoistsLabPanel })),
);
const SteelVivLabPanel = lazy(() =>
  import('./SteelVivLabPanel').then(m => ({ default: m.SteelVivLabPanel })),
);
const MountsSealsLabPanel = lazy(() =>
  import('./MountsSealsLabPanel').then(m => ({ default: m.MountsSealsLabPanel })),
);
const GirdersCfsLabPanel = lazy(() =>
  import('./GirdersCfsLabPanel').then(m => ({ default: m.GirdersCfsLabPanel })),
);

// AI & Agents Labs
const AiCopilotLabPanel = lazy(() =>
  import('./AiCopilotLabPanel').then(m => ({ default: m.AiCopilotLabPanel })),
);
const MultiplayerCollabLabPanel = lazy(() =>
  import('./MultiplayerCollabLabPanel').then(m => ({ default: m.MultiplayerCollabLabPanel })),
);
const LocalVisualReviewPanel = lazy(() =>
  import('./LocalVisualReviewPanel').then(m => ({ default: m.LocalVisualReviewPanel })),
);
const WebMcpPolicyPanel = lazy(() =>
  import('./WebMcpPolicyPanel').then(m => ({ default: m.WebMcpPolicyPanel })),
);
const MultiAgentDeliveryPanel = lazy(() =>
  import('./MultiAgentDeliveryPanel').then(m => ({ default: m.MultiAgentDeliveryPanel })),
);
const AgentBenchmarkPanel = lazy(() =>
  import('./AgentBenchmarkPanel').then(m => ({ default: m.AgentBenchmarkPanel })),
);

// Kernel & Geometry Qualification Labs
const NativePointTangentPanel = lazy(() =>
  import('./NativePointTangentPanel').then(m => ({ default: m.NativePointTangentPanel })),
);
const BooleanContactPanel = lazy(() =>
  import('./BooleanContactPanel').then(m => ({ default: m.BooleanContactPanel })),
);
const NurbsSurfaceJoinPanel = lazy(() =>
  import('./NurbsSurfaceJoinPanel').then(m => ({ default: m.NurbsSurfaceJoinPanel })),
);
const DirectManipulationPanel = lazy(() =>
  import('./DirectManipulationPanel').then(m => ({ default: m.DirectManipulationPanel })),
);
const ExactThickenPanel = lazy(() =>
  import('./ExactThickenPanel').then(m => ({ default: m.ExactThickenPanel })),
);
const CertifiedPredicatesPanel = lazy(() =>
  import('./CertifiedPredicatesPanel').then(m => ({ default: m.CertifiedPredicatesPanel })),
);
const NonManifoldBooleanPanel = lazy(() =>
  import('./NonManifoldBooleanPanel').then(m => ({ default: m.NonManifoldBooleanPanel })),
);
const KernelThroughputPanel = lazy(() =>
  import('./KernelThroughputPanel').then(m => ({ default: m.KernelThroughputPanel })),
);
const ProfileSimilarityPanel = lazy(() =>
  import('./ProfileSimilarityPanel').then(m => ({ default: m.ProfileSimilarityPanel })),
);
const SmoothScrewPanel = lazy(() =>
  import('./SmoothScrewPanel').then(m => ({ default: m.SmoothScrewPanel })),
);
const StepNamedUcsPanel = lazy(() =>
  import('./StepNamedUcsPanel').then(m => ({ default: m.StepNamedUcsPanel })),
);
const StepHealingDiagnosticsPanel = lazy(() =>
  import('./StepHealingDiagnosticsPanel').then(m => ({ default: m.StepHealingDiagnosticsPanel })),
);
const RigidBlockPanel = lazy(() =>
  import('./RigidBlockPanel').then(m => ({ default: m.RigidBlockPanel })),
);
const FitCouponPanel = lazy(() =>
  import('./FitCouponPanel').then(m => ({ default: m.FitCouponPanel })),
);
const HingeCablePanel = lazy(() =>
  import('./HingeCablePanel').then(m => ({ default: m.HingeCablePanel })),
);
const BatchFastenerPanel = lazy(() =>
  import('./BatchFastenerPanel').then(m => ({ default: m.BatchFastenerPanel })),
);

export interface VerificationLabsDrawerProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
  defaultOpen?: boolean;
}

/**
 * Collapsible, categorized Verification Labs drawer with a compact Searchable Combobox Select:
 * keeps all QA/qualification workbenches, fixture loaders, and benchmarks completely out of
 * the default Design inspector and renders at most one active workbench at a time.
 */
export function VerificationLabsDrawer({ doc, onCommit, defaultOpen = false }: VerificationLabsDrawerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [category, setCategory] = useState<VerificationLabCategoryId>('domain');
  const [activeLab, setActiveLab] = useState<VerificationLabId>('assembly-kinematics');
  const [comboOpen, setComboOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);

  const comboRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const activeEntry = useMemo(
    () => VERIFICATION_LAB_ENTRIES.find(e => e.id === activeLab) ?? VERIFICATION_LAB_ENTRIES[0],
    [activeLab],
  );
  const filtered = useMemo(
    () => filterVerificationLabs(searchQuery, category),
    [searchQuery, category],
  );
  const position = useMemo(
    () => getVerificationLabIndexInCategory(activeLab, category),
    [activeLab, category],
  );

  useEffect(() => {
    if (!comboOpen) return;
    setHighlightIdx(0);
    const id = requestAnimationFrame(() => searchInputRef.current?.focus());
    const onPointerDown = (ev: MouseEvent) => {
      if (comboRef.current && !comboRef.current.contains(ev.target as Node)) {
        setComboOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      cancelAnimationFrame(id);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [comboOpen]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [searchQuery, category]);

  const selectCategory = (nextCat: VerificationLabCategoryId) => {
    setCategory(nextCat);
    const first = VERIFICATION_LAB_ENTRIES.find(e => e.category === nextCat);
    if (first) setActiveLab(first.id);
    setSearchQuery('');
  };

  const pickLab = (entry: VerificationLabEntry) => {
    setActiveLab(entry.id);
    if (entry.category !== category) setCategory(entry.category);
    setSearchQuery('');
    setComboOpen(false);
  };

  const stepLab = (delta: -1 | 1) => {
    const next = stepVerificationLabInCategory(activeLab, category, delta);
    setActiveLab(next.id);
  };

  const handleSearchKeyDown = (ev: React.KeyboardEvent<HTMLInputElement>) => {
    const list = filtered.entries;
    if (ev.key === 'ArrowDown') {
      ev.preventDefault();
      if (list.length > 0) setHighlightIdx(i => (i + 1) % list.length);
    } else if (ev.key === 'ArrowUp') {
      ev.preventDefault();
      if (list.length > 0) setHighlightIdx(i => (i - 1 + list.length) % list.length);
    } else if (ev.key === 'Enter') {
      ev.preventDefault();
      const target = list[highlightIdx] ?? list[0];
      if (target) pickLab(target);
    } else if (ev.key === 'Escape') {
      ev.preventDefault();
      setComboOpen(false);
    }
  };

  return (
    <div
      className={
        defaultOpen
          ? 'block px-3 py-2.5'
          : open
            ? 'block mt-2 border-t border-[var(--line-soft)] px-3 py-2.5'
            : 'block mt-2 border-t border-[var(--line-soft)] px-3 py-2'
      }
      data-verification-labs-drawer="true"
    >
      <div className="block-title flex items-center justify-between gap-1.5 text-[11px] font-semibold tracking-[0.05em] text-muted-foreground">
        <span>VERIFICATION LABS · {VERIFICATION_LAB_ENTRIES.length}</span>
        {!defaultOpen && (
          <Button
            type="button"
            size="xs"
            variant={open ? 'secondary' : 'outline'}
            data-verification-labs-toggle="true"
            onClick={() => setOpen(v => !v)}
          >
            {open ? 'Hide Labs' : `Open (${VERIFICATION_LAB_ENTRIES.length})`}
          </Button>
        )}
      </div>

      {open && (
        <div className="mt-2 flex flex-col gap-2">
          {/* Category Rail (4-group quick filter) */}
          <DockTabs aria-label="Verification Lab Categories">
            {VERIFICATION_LAB_CATEGORIES.map(cat => (
              <DockTab
                key={cat.id}
                active={category === cat.id}
                cadTabId={`lab-cat-${cat.id}`}
                className="px-1 text-[11px]"
                onClick={() => selectCategory(cat.id)}
              >
                {cat.label}
              </DockTab>
            ))}
          </DockTabs>

          {/* Compact Searchable Combobox Select + Prev/Next Step Controls */}
          <div ref={comboRef} className="relative" data-verification-lab-combobox="true">
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                role="combobox"
                aria-expanded={comboOpen}
                aria-haspopup="listbox"
                aria-controls="verification-labs-listbox"
                data-lab-combobox-trigger="true"
                onClick={() => setComboOpen(v => !v)}
                className="h-7 min-w-0 flex-1 justify-between gap-1.5 px-2 text-left text-[11.5px] font-medium"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{activeEntry.label}</span>
                </span>
                <span className="flex shrink-0 items-center gap-1">
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {position.index}/{position.total}
                  </span>
                  <ChevronDown
                    className={`h-3.5 w-3.5 text-muted-foreground transition-transform ${comboOpen ? 'rotate-180' : ''}`}
                  />
                </span>
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-label="Previous lab"
                title="Previous lab in category"
                data-lab-step-prev="true"
                onClick={() => stepLab(-1)}
                className="h-7 w-6 shrink-0 px-0"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                aria-label="Next lab"
                title="Next lab in category"
                data-lab-step-next="true"
                onClick={() => stepLab(1)}
                className="h-7 w-6 shrink-0 px-0"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </div>

            {comboOpen && (
              <div
                className="absolute left-0 right-0 top-full z-40 mt-1 overflow-hidden rounded-md border border-[var(--line-soft)] bg-popover shadow-lg"
                data-lab-combobox-popover="true"
              >
                <div className="flex items-center gap-1 border-b border-[var(--line-soft)] px-2 py-1.5">
                  <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                  <Input
                    ref={searchInputRef}
                    type="text"
                    value={searchQuery}
                    onChange={e => setSearchQuery(e.target.value)}
                    onKeyDown={handleSearchKeyDown}
                    placeholder={`Search all ${VERIFICATION_LAB_ENTRIES.length} labs…`}
                    aria-label="Search verification labs"
                    data-lab-combobox-search="true"
                    className="h-6 border-0 bg-transparent px-1 text-[11.5px] shadow-none focus-visible:ring-0"
                  />
                  {searchQuery && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      aria-label="Clear lab search"
                      onClick={() => {
                        setSearchQuery('');
                        searchInputRef.current?.focus();
                      }}
                      className="h-5 w-5 shrink-0 px-0 text-muted-foreground"
                    >
                      <X className="h-3 w-3" />
                    </Button>
                  )}
                </div>

                <div className="flex items-center justify-between border-b border-[var(--line-soft)] bg-muted/20 px-2 py-1 text-[10px] text-muted-foreground">
                  <span>
                    {filtered.isGlobalSearch
                      ? `All ${VERIFICATION_LAB_ENTRIES.length} labs · ${filtered.entries.length} match${filtered.entries.length === 1 ? '' : 'es'}`
                      : `${VERIFICATION_LAB_CATEGORY_LABELS[category]} (${filtered.entries.length}) · type to search all`}
                  </span>
                  <span className="font-mono text-[9.5px]">↑↓ ↵</span>
                </div>

                <div
                  id="verification-labs-listbox"
                  role="listbox"
                  aria-label="Verification Labs"
                  className="max-h-64 overflow-y-auto p-1"
                >
                  {filtered.entries.length === 0 ? (
                    <div className="px-2 py-4 text-center text-[11px] text-muted-foreground">
                      No labs match &ldquo;{searchQuery.trim()}&rdquo;
                    </div>
                  ) : (
                    filtered.entries.map((entry, idx) => {
                      const selected = entry.id === activeLab;
                      const highlighted = idx === highlightIdx;
                      return (
                        <Button
                          key={entry.id}
                          type="button"
                          variant="ghost"
                          size="xs"
                          role="option"
                          aria-selected={selected}
                          data-lab-option={entry.id}
                          onMouseEnter={() => setHighlightIdx(idx)}
                          onClick={() => pickLab(entry)}
                          className={`h-7 w-full justify-between gap-1.5 rounded px-2 text-left text-[11px] font-normal ${
                            selected
                              ? 'bg-primary/15 font-medium text-foreground'
                              : highlighted
                                ? 'bg-accent text-accent-foreground'
                                : 'text-foreground/90'
                          }`}
                        >
                          <span className="flex min-w-0 items-center gap-1.5">
                            <Check
                              className={`h-3 w-3 shrink-0 text-primary ${selected ? 'opacity-100' : 'opacity-0'}`}
                            />
                            <span className="truncate">{entry.label}</span>
                          </span>
                          {filtered.isGlobalSearch && (
                            <Badge variant="outline" className="h-4 shrink-0 px-1 font-mono text-[9px]">
                              {VERIFICATION_LAB_CATEGORY_LABELS[entry.category]}
                            </Badge>
                          )}
                        </Button>
                      );
                    })
                  )}
                </div>
              </div>
            )}
          </div>

          {/* Single Active Lab Card with clean card boundary & wrap-safe status strings */}
          <PanelCard
            variant="inset"
            data-active-verification-lab={activeLab}
            className="break-words"
          >
            <Suspense fallback={<div className="muted small">Loading lab…</div>}>
              {activeLab === 'assembly-kinematics' && <AssemblyKinematicsLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'associative-drawing' && <AssociativeDrawingLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'direct-modeling' && <DirectModelingLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'sheet-metal-nesting' && <SheetMetalNestingLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'additive-tpms-simp' && <AdditiveTpmsSimpLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'ecad-mcad-harness' && <EcadMcadHarnessLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'robotics-urdf-ik' && <RoboticsUrdfIkLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'reverse-engineering' && <ReverseEngineeringLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'mold-design' && <MoldDesignLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'tolerance-stackup' && <ToleranceStackUpLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'piping-hvac' && <PipingHvacLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'open-cad-scripting' && <OpenCadScriptingLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'composite-ply-draping' && (
                <CompositePlyDrapingLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'bim-ergo-twin' && (
                <BimErgoTwinLabPanel doc={doc} onCommit={onCommit} />
              )}

              {activeLab === 'structural-fea' && <StructuralFeaLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'fem-solid-validation' && <FemSolidValidationPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'assembly-preview-scaling' && (
                <AssemblyPreviewScalingPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'gpu-physics-xr' && (
                <GpuEngineShowcaseLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'behavioral-modeling' && (
                <BehavioralModelingLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'engineering-calculators' && (
                <EngineeringCalculatorsLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'space-frame-dsm' && (
                <SpaceFrameDsmLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'shrink-fit-vessel' && (
                <ShrinkFitVesselLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'battery-hx-thermal' && (
                <BatteryHxThermalLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'rotor-vibration' && (
                <RotorVibrationLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'aero-acoustics' && (
                <AeroAcousticsLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'contact-springs' && (
                <ContactSpringsLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'optics-photonics' && (
                <OpticsPhotonicsLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'precision-drives' && (
                <PrecisionDrivesLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'power-vacuum' && (
                <PowerVacuumLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'thermal-ultrasonic' && (
                <ThermalUltrasonicLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'fluid-hvac' && (
                <FluidHvacLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'brakes-clutches' && (
                <BrakesClutchesLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'magnetic-piezo' && (
                <MagneticPiezoLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'linkages-hoists' && (
                <LinkagesHoistsLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'steel-viv' && (
                <SteelVivLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'mounts-seals' && (
                <MountsSealsLabPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'girders-cfs' && (
                <GirdersCfsLabPanel doc={doc} onCommit={onCommit} />
              )}

              {activeLab === 'ai-copilot' && <AiCopilotLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'multiplayer-collab' && <MultiplayerCollabLabPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'local-visual-review' && <LocalVisualReviewPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'webmcp-policy' && <WebMcpPolicyPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'multi-agent-delivery' && <MultiAgentDeliveryPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'agent-benchmark' && <AgentBenchmarkPanel doc={doc} onCommit={onCommit} />}

              {activeLab === 'native-point-tangent' && <NativePointTangentPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'boolean-contact' && <BooleanContactPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'nurbs-surface-join' && <NurbsSurfaceJoinPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'direct-manipulation' && <DirectManipulationPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'exact-thicken' && <ExactThickenPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'certified-predicates' && <CertifiedPredicatesPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'non-manifold-boolean' && <NonManifoldBooleanPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'kernel-throughput' && <KernelThroughputPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'profile-similarity' && <ProfileSimilarityPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'smooth-screw' && <SmoothScrewPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'step-named-ucs' && (
                <StepNamedUcsPanel doc={doc} onCommit={next => onCommit(next, false)} />
              )}
              {activeLab === 'step-healing' && (
                <StepHealingDiagnosticsPanel doc={doc} onCommit={onCommit} />
              )}
              {activeLab === 'rigid-block' && <RigidBlockPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'fit-coupon' && <FitCouponPanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'hinge-cable' && <HingeCablePanel doc={doc} onCommit={onCommit} />}
              {activeLab === 'batch-fastener' && <BatchFastenerPanel doc={doc} onCommit={onCommit} />}
            </Suspense>
          </PanelCard>
        </div>
      )}
    </div>
  );
}

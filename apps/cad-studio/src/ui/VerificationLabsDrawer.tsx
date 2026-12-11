import { Suspense, lazy, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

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

export type VerificationLabCategoryId = 'domain' | 'simulation' | 'ai-agents' | 'kernel';

export interface VerificationLabCategory {
  readonly id: VerificationLabCategoryId;
  readonly label: string;
}

export const VERIFICATION_LAB_CATEGORIES: readonly VerificationLabCategory[] = [
  { id: 'domain', label: 'Domain' },
  { id: 'simulation', label: 'CAE & LOD' },
  { id: 'ai-agents', label: 'AI & Agents' },
  { id: 'kernel', label: 'Kernel' },
];

export type VerificationLabId =
  | 'assembly-kinematics'
  | 'associative-drawing'
  | 'direct-modeling'
  | 'sheet-metal-nesting'
  | 'additive-tpms-simp'
  | 'ecad-mcad-harness'
  | 'robotics-urdf-ik'
  | 'reverse-engineering'
  | 'mold-design'
  | 'tolerance-stackup'
  | 'piping-hvac'
  | 'open-cad-scripting'
  | 'composite-ply-draping'
  | 'bim-ergo-twin'
  | 'structural-fea'
  | 'fem-solid-validation'
  | 'assembly-preview-scaling'
  | 'gpu-physics-xr'
  | 'behavioral-modeling'
  | 'engineering-calculators'
  | 'space-frame-dsm'
  | 'shrink-fit-vessel'
  | 'battery-hx-thermal'
  | 'rotor-vibration'
  | 'aero-acoustics'
  | 'contact-springs'
  | 'optics-photonics'
  | 'precision-drives'
  | 'power-vacuum'
  | 'thermal-ultrasonic'
  | 'fluid-hvac'
  | 'brakes-clutches'
  | 'magnetic-piezo'
  | 'linkages-hoists'
  | 'steel-viv'
  | 'mounts-seals'
  | 'girders-cfs'
  | 'ai-copilot'
  | 'multiplayer-collab'
  | 'local-visual-review'
  | 'webmcp-policy'
  | 'multi-agent-delivery'
  | 'agent-benchmark'
  | 'native-point-tangent'
  | 'boolean-contact'
  | 'nurbs-surface-join'
  | 'direct-manipulation'
  | 'exact-thicken'
  | 'certified-predicates'
  | 'non-manifold-boolean'
  | 'kernel-throughput'
  | 'profile-similarity'
  | 'smooth-screw'
  | 'step-named-ucs'
  | 'step-healing'
  | 'rigid-block'
  | 'fit-coupon'
  | 'hinge-cable'
  | 'batch-fastener';

export interface VerificationLabEntry {
  readonly id: VerificationLabId;
  readonly label: string;
  readonly category: VerificationLabCategoryId;
}

export const VERIFICATION_LAB_ENTRIES: readonly VerificationLabEntry[] = [
  // Domain & Plant
  { id: 'assembly-kinematics', label: '3D Kinematics & Sweep', category: 'domain' },
  { id: 'associative-drawing', label: 'Associative 2D Drawing', category: 'domain' },
  { id: 'direct-modeling', label: 'Direct Modeling & Heal', category: 'domain' },
  { id: 'sheet-metal-nesting', label: 'Sheet Relief & Nesting', category: 'domain' },
  { id: 'additive-tpms-simp', label: 'TPMS, SIMP & 3MF', category: 'domain' },
  { id: 'ecad-mcad-harness', label: 'ECAD & Wire Harness', category: 'domain' },
  { id: 'robotics-urdf-ik', label: 'Robotics URDF & IK', category: 'domain' },
  { id: 'reverse-engineering', label: 'Reverse Eng. Scan', category: 'domain' },
  { id: 'mold-design', label: 'Mold & Die Split', category: 'domain' },
  { id: 'tolerance-stackup', label: 'Tolerance & Cpk', category: 'domain' },
  { id: 'piping-hvac', label: 'Piping & HVAC ISO', category: 'domain' },
  { id: 'open-cad-scripting', label: 'Node Scripting & SDK', category: 'domain' },
  { id: 'composite-ply-draping', label: 'CFRP Ply & Draping', category: 'domain' },
  { id: 'bim-ergo-twin', label: 'BIM, Ergo & Twin', category: 'domain' },

  // Simulation & CAE
  { id: 'structural-fea', label: 'Structural FEA', category: 'simulation' },
  { id: 'fem-solid-validation', label: 'FEM Solid Validation', category: 'simulation' },
  { id: 'assembly-preview-scaling', label: 'Preview & LOD Scaling', category: 'simulation' },
  { id: 'gpu-physics-xr', label: 'WebGPU Physics & XR', category: 'simulation' },
  { id: 'behavioral-modeling', label: 'Goal-Seek & BMX', category: 'simulation' },
  { id: 'engineering-calculators', label: 'Bolt & Heatsink Calc', category: 'simulation' },
  { id: 'space-frame-dsm', label: '3D Space Frame', category: 'simulation' },
  { id: 'shrink-fit-vessel', label: 'Shrink-Fit & Vessel', category: 'simulation' },
  { id: 'battery-hx-thermal', label: 'Battery & HX Thermal', category: 'simulation' },
  { id: 'rotor-vibration', label: 'Rotor & Vibration', category: 'simulation' },
  { id: 'aero-acoustics', label: 'Aero & Acoustics', category: 'simulation' },
  { id: 'contact-springs', label: 'Contact & Springs', category: 'simulation' },
  { id: 'optics-photonics', label: 'Optics & Photonics', category: 'simulation' },
  { id: 'precision-drives', label: 'Precision Drives', category: 'simulation' },
  { id: 'power-vacuum', label: 'Power & Vacuum', category: 'simulation' },
  { id: 'thermal-ultrasonic', label: 'Thermal & Ultrasonic', category: 'simulation' },
  { id: 'fluid-hvac', label: 'Fluid & HVAC', category: 'simulation' },
  { id: 'brakes-clutches', label: 'Brakes & Clutches', category: 'simulation' },
  { id: 'magnetic-piezo', label: 'Magnetic & Piezo', category: 'simulation' },
  { id: 'linkages-hoists', label: 'Linkages & Hoists', category: 'simulation' },
  { id: 'steel-viv', label: 'Steel & VIV', category: 'simulation' },
  { id: 'mounts-seals', label: 'Mounts & Seals', category: 'simulation' },
  { id: 'girders-cfs', label: 'Girders & CFS', category: 'simulation' },

  // AI & Agents
  { id: 'ai-copilot', label: 'AI Parametric Copilot', category: 'ai-agents' },
  { id: 'multiplayer-collab', label: 'CRDT Collab & Diff', category: 'ai-agents' },
  { id: 'local-visual-review', label: 'Local Visual Review', category: 'ai-agents' },
  { id: 'webmcp-policy', label: 'WebMCP L2 Policy', category: 'ai-agents' },
  { id: 'multi-agent-delivery', label: 'Multi-Agent Delivery', category: 'ai-agents' },
  { id: 'agent-benchmark', label: 'Agent Benchmark', category: 'ai-agents' },

  // Kernel & Geometry Qualification
  { id: 'native-point-tangent', label: 'Native Point & D1', category: 'kernel' },
  { id: 'boolean-contact', label: 'Boolean Contact', category: 'kernel' },
  { id: 'nurbs-surface-join', label: 'NURBS Surface Join', category: 'kernel' },
  { id: 'direct-manipulation', label: 'Direct Manipulation', category: 'kernel' },
  { id: 'exact-thicken', label: 'Exact Thicken', category: 'kernel' },
  { id: 'certified-predicates', label: 'Certified Predicates', category: 'kernel' },
  { id: 'non-manifold-boolean', label: 'Non-Manifold Boolean', category: 'kernel' },
  { id: 'kernel-throughput', label: 'Kernel Throughput', category: 'kernel' },
  { id: 'profile-similarity', label: 'Profile Similarity', category: 'kernel' },
  { id: 'smooth-screw', label: 'Smooth Screw', category: 'kernel' },
  { id: 'step-named-ucs', label: 'STEP Named UCS', category: 'kernel' },
  { id: 'step-healing', label: 'STEP Heal & Stress', category: 'kernel' },
  { id: 'rigid-block', label: 'Rigid Block', category: 'kernel' },
  { id: 'fit-coupon', label: 'Fit Coupon', category: 'kernel' },
  { id: 'hinge-cable', label: 'Hinge Cable', category: 'kernel' },
  { id: 'batch-fastener', label: 'Batch Fastener', category: 'kernel' },
];

export interface VerificationLabsDrawerProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
  defaultOpen?: boolean;
}

/**
 * Collapsible, categorized Verification Labs drawer:
 * keeps all QA/qualification workbenches, fixture loaders, and benchmarks completely out of
 * the default Design inspector and renders at most one active workbench at a time.
 */
export function VerificationLabsDrawer({ doc, onCommit, defaultOpen = false }: VerificationLabsDrawerProps) {
  const [open, setOpen] = useState(defaultOpen);
  const [category, setCategory] = useState<VerificationLabCategoryId>('domain');
  const [activeLab, setActiveLab] = useState<VerificationLabId>('assembly-kinematics');

  const visibleEntries = VERIFICATION_LAB_ENTRIES.filter(e => e.category === category);

  const selectCategory = (nextCat: VerificationLabCategoryId) => {
    setCategory(nextCat);
    const first = VERIFICATION_LAB_ENTRIES.find(e => e.category === nextCat);
    if (first) setActiveLab(first.id);
  };

  return (
    <div
      className="block"
      data-verification-labs-drawer="true"
      style={{
        marginTop: defaultOpen ? 0 : 8,
        padding: defaultOpen ? '10px 12px' : open ? '10px 12px' : '8px 12px',
        borderTop: defaultOpen ? '0' : '1px solid var(--line-soft)',
      }}
    >
      <div
        className="block-title"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, fontSize: 11, fontWeight: 600, letterSpacing: '0.05em', color: 'var(--muted)' }}
      >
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
        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 8 }}>
          {/* Category Rail (Exclusive 4-group filter so lab buttons never form a scroll wall) */}
          <div
            role="tablist"
            aria-label="Verification Lab Categories"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(4, minmax(0, 1fr))',
              gap: 3,
              padding: 3,
              borderRadius: 7,
              background: 'var(--studio-field)',
              border: '1px solid var(--line-soft)',
            }}
          >
            {VERIFICATION_LAB_CATEGORIES.map(cat => (
              <Button
                key={cat.id}
                type="button"
                role="tab"
                aria-selected={category === cat.id}
                size="xs"
                className="min-w-0 px-1 text-[11px] truncate"
                variant={category === cat.id ? 'secondary' : 'ghost'}
                onClick={() => selectCategory(cat.id)}
              >
                {cat.label}
              </Button>
            ))}
          </div>

          {/* Active Category Lab Selector */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
            {visibleEntries.map(entry => (
              <Button
                key={entry.id}
                type="button"
                size="xs"
                variant={activeLab === entry.id ? 'secondary' : 'outline'}
                onClick={() => setActiveLab(entry.id)}
              >
                {entry.label}
              </Button>
            ))}
          </div>

          {/* Single Active Lab Card with clean card boundary & wrap-safe status strings */}
          <div
            data-active-verification-lab={activeLab}
            style={{
              padding: 10,
              borderRadius: 8,
              background: 'var(--studio-field)',
              border: '1px solid var(--line-soft)',
              overflowWrap: 'break-word',
            }}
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
          </div>
        </div>
      )}
    </div>
  );
}

import { Suspense, lazy, useState } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import { Button } from '@/components/ui/button';

const LocalVisualReviewPanel = lazy(() =>
  import('./LocalVisualReviewPanel').then(m => ({ default: m.LocalVisualReviewPanel })),
);
const NativePointTangentPanel = lazy(() =>
  import('./NativePointTangentPanel').then(m => ({ default: m.NativePointTangentPanel })),
);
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
const StructuralFeaLabPanel = lazy(() =>
  import('./StructuralFeaLabPanel').then(m => ({ default: m.StructuralFeaLabPanel })),
);
const MultiplayerCollabLabPanel = lazy(() =>
  import('./MultiplayerCollabLabPanel').then(m => ({ default: m.MultiplayerCollabLabPanel })),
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
const AiCopilotLabPanel = lazy(() =>
  import('./AiCopilotLabPanel').then(m => ({ default: m.AiCopilotLabPanel })),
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

export type VerificationLabId =
  | 'local-visual-review'
  | 'native-point-tangent'
  | 'assembly-kinematics'
  | 'associative-drawing'
  | 'direct-modeling'
  | 'sheet-metal-nesting'
  | 'structural-fea'
  | 'multiplayer-collab'
  | 'additive-tpms-simp'
  | 'ecad-mcad-harness'
  | 'robotics-urdf-ik'
  | 'ai-copilot'
  | 'reverse-engineering'
  | 'mold-design'
  | 'tolerance-stackup'
  | 'piping-hvac'
  | 'open-cad-scripting'
  | 'composite-ply-draping';

interface VerificationLabEntry {
  readonly id: VerificationLabId;
  readonly label: string;
}

const LAB_ENTRIES: readonly VerificationLabEntry[] = [
  { id: 'local-visual-review', label: 'Local Visual Review' },
  { id: 'native-point-tangent', label: 'Native Point & D1' },
  { id: 'assembly-kinematics', label: '3D Kinematics & Sweep' },
  { id: 'associative-drawing', label: 'Associative 2D Drawing' },
  { id: 'direct-modeling', label: 'Direct Modeling & Heal' },
  { id: 'sheet-metal-nesting', label: 'Sheet Relief & Nesting' },
  { id: 'structural-fea', label: 'Structural FEA' },
  { id: 'multiplayer-collab', label: 'CRDT Collab & Diff' },
  { id: 'additive-tpms-simp', label: 'TPMS, SIMP & 3MF' },
  { id: 'ecad-mcad-harness', label: 'ECAD & Wire Harness' },
  { id: 'robotics-urdf-ik', label: 'Robotics URDF & IK' },
  { id: 'ai-copilot', label: 'AI Parametric Copilot' },
  { id: 'reverse-engineering', label: 'Reverse Eng. Scan' },
  { id: 'mold-design', label: 'Mold & Die Split' },
  { id: 'tolerance-stackup', label: 'Tolerance & Cpk' },
  { id: 'piping-hvac', label: 'Piping & HVAC ISO' },
  { id: 'open-cad-scripting', label: 'Node Scripting & SDK' },
  { id: 'composite-ply-draping', label: 'CFRP Ply & Draping' },
];

export interface VerificationLabsDrawerProps {
  doc: StudioDoc;
  onCommit(next: StudioDoc, reset?: boolean): boolean;
}

/**
 * Collapsible Verification Labs drawer: keeps developer/QA qualification workbenches
 * out of the default Design inspector and shows at most one active lab at a time.
 */
export function VerificationLabsDrawer({ doc, onCommit }: VerificationLabsDrawerProps) {
  const [open, setOpen] = useState(false);
  const [activeLab, setActiveLab] = useState<VerificationLabId>('local-visual-review');

  return (
    <div
      className="block"
      data-verification-labs-drawer="true"
      style={{
        marginTop: 8,
        paddingTop: 8,
        borderTop: '1px solid var(--border-subtle, rgba(255,255,255,0.1))',
      }}
    >
      <div
        className="block-title"
        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}
      >
        <span>VERIFICATION LABS</span>
        <Button
          type="button"
          size="xs"
          variant="outline"
          data-verification-labs-toggle="true"
          onClick={() => setOpen(v => !v)}
        >
          {open ? 'Hide Labs' : `Open (${LAB_ENTRIES.length})`}
        </Button>
      </div>

      {open && (
        <div style={{ marginTop: 8 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 8 }}>
            {LAB_ENTRIES.map(entry => (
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
          <Suspense fallback={null}>
            {activeLab === 'local-visual-review' && (
              <LocalVisualReviewPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'native-point-tangent' && (
              <NativePointTangentPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'assembly-kinematics' && (
              <AssemblyKinematicsLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'associative-drawing' && (
              <AssociativeDrawingLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'direct-modeling' && (
              <DirectModelingLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'sheet-metal-nesting' && (
              <SheetMetalNestingLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'structural-fea' && (
              <StructuralFeaLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'multiplayer-collab' && (
              <MultiplayerCollabLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'additive-tpms-simp' && (
              <AdditiveTpmsSimpLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'ecad-mcad-harness' && (
              <EcadMcadHarnessLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'robotics-urdf-ik' && (
              <RoboticsUrdfIkLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'ai-copilot' && (
              <AiCopilotLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'reverse-engineering' && (
              <ReverseEngineeringLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'mold-design' && (
              <MoldDesignLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'tolerance-stackup' && (
              <ToleranceStackUpLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'piping-hvac' && (
              <PipingHvacLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'open-cad-scripting' && (
              <OpenCadScriptingLabPanel doc={doc} onCommit={onCommit} />
            )}
            {activeLab === 'composite-ply-draping' && (
              <CompositePlyDrapingLabPanel doc={doc} onCommit={onCommit} />
            )}
          </Suspense>
        </div>
      )}
    </div>
  );
}

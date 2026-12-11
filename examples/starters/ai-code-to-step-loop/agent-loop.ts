import * as React from 'react';
import { checkBrep, massPropertiesOf, outputOf } from '@barocss/cad';
import { exportStep } from '@barocss/cad/io';
import { projectFourViews, renderSvg } from '@barocss/cad-projection';
import { Box, Fillet, Hole, Part, evaluateCadElement, param } from '@barocss/cad-react/dsl';
import type { Brep } from '@barocss/cad';

export interface EngineeringTargetSpec {
  readonly widthMm: number;
  readonly depthMm: number;
  readonly thicknessMm: number;
  readonly minWallMm: number;
  readonly maxMassGrams: number;
  readonly densityGCm3: number;
}

export const DEFAULT_AGENT_SPEC: Readonly<EngineeringTargetSpec> = Object.freeze({
  widthMm: 84,
  depthMm: 56,
  thicknessMm: 10,
  minWallMm: 8,
  maxMassGrams: 120,
  densityGCm3: 2.7,
});

export interface CandidateProposal {
  readonly summary: string;
  readonly boreDiameterMm: number;
  readonly cornerFilletMm: number;
  readonly element: React.ReactElement;
}

export interface AgentIterationTrace {
  readonly attempt: number;
  readonly summary: string;
  readonly passed: boolean;
  readonly brepValid: boolean;
  readonly volumeMm3: number | null;
  readonly massGrams: number | null;
  readonly radialWallMm: number | null;
  readonly feedback: readonly string[];
  readonly elapsedMs: number;
}

export interface AgentLoopResult {
  readonly converged: boolean;
  readonly attempts: readonly AgentIterationTrace[];
  readonly brep: Brep | null;
  readonly step: string | null;
  readonly svg: string | null;
}

export type CandidateGenerator = (
  attempt: number,
  spec: EngineeringTargetSpec,
  previousFeedback: readonly string[],
) => CandidateProposal;

const VERTICAL_EDGE_SELECTOR = Object.freeze({ along: 'z' as const });

function buildBracketElement(
  spec: EngineeringTargetSpec,
  boreDiameterMm: number,
  cornerFilletMm: number,
): React.ReactElement {
  const cx = spec.widthMm / 2;
  const cy = spec.depthMm / 2;
  const boltDx = spec.widthMm / 2 - 10;
  const boltDy = spec.depthMm / 2 - 10;

  return React.createElement(
    Part,
    {
      parameters: {
        width: spec.widthMm,
        depth: spec.depthMm,
        thickness: spec.thicknessMm,
        boreRadius: boreDiameterMm / 2,
        fillet: cornerFilletMm,
      },
    },
    React.createElement(
      Hole,
      { id: 'bolt4', center: [cx - boltDx, cy + boltDy], radius: 3 },
      React.createElement(
        Hole,
        { id: 'bolt3', center: [cx + boltDx, cy + boltDy], radius: 3 },
        React.createElement(
          Hole,
          { id: 'bolt2', center: [cx + boltDx, cy - boltDy], radius: 3 },
          React.createElement(
            Hole,
            { id: 'bolt1', center: [cx - boltDx, cy - boltDy], radius: 3 },
            React.createElement(
              Hole,
              { id: 'center_bore', center: [cx, cy], radius: param('boreRadius') },
              React.createElement(
                Fillet,
                { id: 'corners', radius: param('fillet'), selector: VERTICAL_EDGE_SELECTOR },
                React.createElement(Box, {
                  id: 'base',
                  width: param('width'),
                  depth: param('depth'),
                  height: param('thickness'),
                }),
              ),
            ),
          ),
        ),
      ),
    ),
  );
}

/**
 * Deterministic reference generator simulating an LLM agent:
 * - Attempt 1 picks an oversized bore (violating minWallMm) to demonstrate automated critique.
 * - Attempt 2 reads the critique and corrects bore diameter + corner fillet to converge cleanly.
 */
export function defaultCandidateGenerator(
  attempt: number,
  spec: EngineeringTargetSpec,
  _previousFeedback: readonly string[],
): CandidateProposal {
  if (attempt === 1) {
    const oversizedBore = spec.depthMm - spec.minWallMm; // leaves only minWallMm / 2 per side!
    return {
      summary: `Attempt 1 (initial draft): bore=${oversizedBore} mm, fillet=5 mm`,
      boreDiameterMm: oversizedBore,
      cornerFilletMm: 5,
      element: buildBracketElement(spec, oversizedBore, 5),
    };
  }
  const safeBore = Math.max(12, Math.min(28, spec.depthMm - spec.minWallMm * 2 - 12));
  const safeFillet = 6;
  return {
    summary: `Attempt ${attempt} (repaired): bore=${safeBore} mm, fillet=${safeFillet} mm`,
    boreDiameterMm: safeBore,
    cornerFilletMm: safeFillet,
    element: buildBracketElement(spec, safeBore, safeFillet),
  };
}

/**
 * Runs a headless AI Code-to-STEP verification loop:
 * JSX DSL (@barocss/cad-react/dsl) -> exact B-Rep -> checkBrep({ strict: true }) ->
 * engineering wall/mass verification -> 4-view HLR SVG (@barocss/cad-projection) + STEP AP242.
 */
export function runAiCadAgentLoop(
  spec: EngineeringTargetSpec = DEFAULT_AGENT_SPEC,
  generator: CandidateGenerator = defaultCandidateGenerator,
  maxAttempts = 3,
): AgentLoopResult {
  const attempts: AgentIterationTrace[] = [];
  let lastFeedback: readonly string[] = [];

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const t0 = performance.now();
    const proposal = generator(attempt, spec, lastFeedback);
    const feedback: string[] = [];

    try {
      const snapshot = evaluateCadElement(proposal.element);
      const solid = outputOf(snapshot, 'bolt4');
      const audit = checkBrep(solid.brep, { strict: true });
      const mass = massPropertiesOf(solid, spec.densityGCm3);
      const radialWallMm = (Math.min(spec.widthMm, spec.depthMm) - proposal.boreDiameterMm) / 2;

      if (!audit.valid) {
        feedback.push('B-Rep strict validity check failed; simplify colliding features or reduce fillet radius.');
      }
      if (radialWallMm < spec.minWallMm) {
        feedback.push(
          `Minimum radial wall violation: ${radialWallMm.toFixed(1)} mm < required ${spec.minWallMm.toFixed(1)} mm. Reduce boreDiameterMm to <= ${(Math.min(spec.widthMm, spec.depthMm) - spec.minWallMm * 2).toFixed(1)} mm.`,
        );
      }
      if (mass.mass > spec.maxMassGrams) {
        feedback.push(
          `Mass budget exceeded: ${mass.mass.toFixed(1)} g > max ${spec.maxMassGrams.toFixed(1)} g. Lighten plate thickness or enlarge lightening bore.`,
        );
      }

      const passed = feedback.length === 0;
      const elapsedMs = Number((performance.now() - t0).toFixed(2));
      attempts.push({
        attempt,
        summary: proposal.summary,
        passed,
        brepValid: audit.valid,
        volumeMm3: Number(mass.volume.toFixed(2)),
        massGrams: Number(mass.mass.toFixed(2)),
        radialWallMm: Number(radialWallMm.toFixed(2)),
        feedback,
        elapsedMs,
      });

      if (passed) {
        const drawing = projectFourViews([solid.brep], { hidden: true });
        const svg = renderSvg(drawing, { width: 720, height: 480, hidden: true });
        const step = exportStep(solid.brep, { name: 'AiVerifiedBracket', schema: 'AP242' });
        return { converged: true, attempts, brep: solid.brep, step, svg };
      }
      lastFeedback = feedback;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      feedback.push(`Kernel evaluation error: ${msg}`);
      attempts.push({
        attempt,
        summary: proposal.summary,
        passed: false,
        brepValid: false,
        volumeMm3: null,
        massGrams: null,
        radialWallMm: null,
        feedback,
        elapsedMs: Number((performance.now() - t0).toFixed(2)),
      });
      lastFeedback = feedback;
    }
  }

  return { converged: false, attempts, brep: null, step: null, svg: null };
}

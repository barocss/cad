/**
 * Single-source-of-truth industrial-design craft prompt and 4-view visual self-critique
 * rubric for two-stage BaroCAD planning, code generation, and automated visual review.
 *
 * Kept separate from `prompt.ts` so `BAROCAD_SYSTEM_PROMPT` stays readable and compact (`<= 48,000` chars, `<= 240` chars/line).
 */

import { DESIGN_CRAFT_PROMPT_MD, VISUAL_CRITIC_RUBRIC_MD } from './prompts.generated.js';

export type BarocadVisualCriticView = 'iso' | 'front' | 'right' | 'top';
export type BarocadVisualCriticSeverity = 'critical' | 'major' | 'minor';

export interface BarocadVisualCriticDefect {
  readonly view: BarocadVisualCriticView;
  readonly severity: BarocadVisualCriticSeverity;
  readonly issue: string;
  readonly fixHint: string;
}

export interface BarocadVisualCriticResult {
  readonly pass: boolean;
  readonly score: number;
  readonly defects: readonly BarocadVisualCriticDefect[];
}

export const BAROCAD_DESIGN_CRAFT_PROMPT = DESIGN_CRAFT_PROMPT_MD;

export const BAROCAD_VISUAL_CRITIC_RUBRIC = VISUAL_CRITIC_RUBRIC_MD;

/**
 * Formats a complete 4-view Vision Critic prompt combining the user's request,
 * optional deterministic compile/clearance metrics, and `BAROCAD_VISUAL_CRITIC_RUBRIC`.
 */
export function buildBarocadVisualCriticPrompt(userRequest: string, metricsSummary?: string): string {
  const req = userRequest.trim();
  const metrics = metricsSummary?.trim();
  const sections = [
    'You are an expert 3D CAD & industrial-design visual critic reviewing a 2x2 multi-view contact sheet (ISO, FRONT, RIGHT, TOP) rendered from a `.barocad` model.',
    `User Request:\n${req}`,
  ];
  if (metrics) {
    sections.push(`Deterministic Engineering Metrics:\n${metrics}`);
  }
  sections.push(BAROCAD_VISUAL_CRITIC_RUBRIC);
  return sections.join('\n\n');
}

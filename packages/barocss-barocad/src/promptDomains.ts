import {
  CORE_HEADER_MD,
  CORE_QUICKREF_MD,
  DOMAIN_ENCLOSURE_MD,
  DOMAIN_HARDWARE_MD,
  DOMAIN_RENDER_MATE_MD,
  DOMAIN_SHEET_FRAME_MD,
  DOMAIN_SURFACE_SUBD_MD,
  EXAMPLE_ENCLOSURE_MD,
  EXAMPLE_HARDWARE_MD,
  EXAMPLE_RENDER_MATE_MD,
  EXAMPLE_SHEET_FRAME_MD,
  EXAMPLE_SURFACE_SUBD_MD,
} from './prompts.generated.js';

export type BarocadPromptDomain =
  | 'enclosure'
  | 'hardware'
  | 'sheet_frame'
  | 'surface_subd'
  | 'render_mate';

export interface BarocadPromptOptions {
  readonly domains?: readonly BarocadPromptDomain[];
  readonly includeExamples?: boolean;
}

export const BAROCAD_PROMPT_DOMAINS: readonly BarocadPromptDomain[] = [
  'enclosure',
  'hardware',
  'sheet_frame',
  'surface_subd',
  'render_mate',
] as const;

export const BAROCAD_CORE_HEADER = CORE_HEADER_MD;

export const BAROCAD_CORE_PROMPT = `${BAROCAD_CORE_HEADER}\n\n${CORE_QUICKREF_MD}`;

export const BAROCAD_DOMAIN_PACKS: Record<BarocadPromptDomain, string> = {
  enclosure: DOMAIN_ENCLOSURE_MD,
  hardware: DOMAIN_HARDWARE_MD,
  sheet_frame: DOMAIN_SHEET_FRAME_MD,
  surface_subd: DOMAIN_SURFACE_SUBD_MD,
  render_mate: DOMAIN_RENDER_MATE_MD,
};

export const BAROCAD_DOMAIN_EXAMPLES: Record<BarocadPromptDomain, string> = {
  enclosure: EXAMPLE_ENCLOSURE_MD,
  hardware: EXAMPLE_HARDWARE_MD,
  sheet_frame: EXAMPLE_SHEET_FRAME_MD,
  surface_subd: EXAMPLE_SURFACE_SUBD_MD,
  render_mate: EXAMPLE_RENDER_MATE_MD,
};

export function buildBarocadPrompt(options?: BarocadPromptOptions): string {
  const rawDomains = options?.domains ?? BAROCAD_PROMPT_DOMAINS;
  const includeExamples = options?.includeExamples ?? true;
  const seen = new Set<BarocadPromptDomain>();
  const domains: BarocadPromptDomain[] = [];
  for (const d of rawDomains) {
    if (!seen.has(d)) {
      seen.add(d);
      domains.push(d);
    }
  }
  const sections: string[] = [BAROCAD_CORE_PROMPT];
  for (const d of domains) {
    sections.push(BAROCAD_DOMAIN_PACKS[d]);
  }
  if (includeExamples) {
    for (const d of domains) {
      sections.push(BAROCAD_DOMAIN_EXAMPLES[d]);
    }
  }
  return sections.join('\n\n');
}

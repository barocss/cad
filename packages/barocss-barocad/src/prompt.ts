import {
  BAROCAD_CORE_HEADER,
  BAROCAD_CORE_PROMPT,
  BAROCAD_DOMAIN_EXAMPLES,
  BAROCAD_DOMAIN_PACKS,
  BAROCAD_PROMPT_DOMAINS,
  buildBarocadPrompt,
  type BarocadPromptDomain,
  type BarocadPromptOptions,
} from './promptDomains.js';
import {
  SYSTEM_MODIFIERS_RULES_MD,
  SYSTEM_SKETCHES_SOLIDS_MD,
} from './prompts.generated.js';

export {
  BAROCAD_CORE_PROMPT,
  BAROCAD_DOMAIN_EXAMPLES,
  BAROCAD_DOMAIN_PACKS,
  BAROCAD_PROMPT_DOMAINS,
  buildBarocadPrompt,
  type BarocadPromptDomain,
  type BarocadPromptOptions,
};

export const BAROCAD_SYSTEM_PROMPT = `${BAROCAD_CORE_HEADER}

BaroCAD v10 DSL Grammar:

${BAROCAD_DOMAIN_PACKS.render_mate}

${SYSTEM_SKETCHES_SOLIDS_MD}

${BAROCAD_DOMAIN_PACKS.surface_subd}

${BAROCAD_DOMAIN_PACKS.hardware}

${BAROCAD_DOMAIN_PACKS.sheet_frame}

${BAROCAD_DOMAIN_PACKS.enclosure}

${SYSTEM_MODIFIERS_RULES_MD}`;

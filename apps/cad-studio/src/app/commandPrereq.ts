import type { Selection } from '@barocss/cad-model/app';

export type PrereqKind =
  | 'library'
  | 'sketch-or-face'
  | 'sketch'
  | 'loop'
  | 'multi'
  | 'bodies'
  | 'surface'
  | 'edge'
  | 'shaft'
  | 'frame'
  | 'flat-face'
  | 'face'
  | 'body'
  | 'selection';

export type PrereqAction = 'sketch' | 'library' | 'pick';

export interface CommandPrereq {
  readonly kind: PrereqKind;
  /** Compact micro-badge shown on dimmed ribbon tiles (e.g., Sk, Face, Edge, 2+, Lib). */
  readonly badge: string;
  /** Structured prerequisite pill shown in tooltips and notices (e.g., "Requires: Edge"). */
  readonly pill: string;
  /** Cleaned human-readable reason (strips internal `[TAG] Command:` prefixes). */
  readonly reason: string;
  /** Actionable click guidance mode when user clicks the dimmed command. */
  readonly action: PrereqAction;
}

/** Strip internal refusal tags like `[VALUE] Thicken: ` for cleaner user-facing tooltips and notices. */
export function cleanPrereqReason(raw: string): string {
  const trimmed = raw.trim();
  const stripped = trimmed.replace(/^\[[A-Z0-9_]+\]\s*(?:[^:]{1,32}:\s*)?/, '').trim();
  if (!stripped) return trimmed;
  return stripped[0].toUpperCase() + stripped.slice(1);
}

interface PrereqRule {
  readonly pattern: RegExp;
  readonly meta: Omit<CommandPrereq, 'reason'>;
}

const PREREQ_RULES: readonly PrereqRule[] = [
  { pattern: /\blibrary panel\b|\bload (?:a |your )?.*(?:table|rows|sizes)\b/, meta: { kind: 'library', badge: 'Lib', pill: 'Requires: Library table', action: 'library' } },
  { pattern: /\bflat face or a finished sketch\b|\bsketch or .*face\b|\bface or .*sketch\b/, meta: { kind: 'sketch-or-face', badge: 'Sk/F', pill: 'Requires: Sketch or Face', action: 'sketch' } },
  { pattern: /\bclosed loop\b|\b2 or more edges\b/, meta: { kind: 'loop', badge: 'Loop', pill: 'Requires: Edge loop / Face', action: 'pick' } },
  { pattern: /\bthree or more\b/, meta: { kind: 'multi', badge: '3+', pill: 'Requires: 3+ Bodies', action: 'pick' } },
  { pattern: /\bplaced parts?\b/, meta: { kind: 'body', badge: 'Part', pill: 'Requires: Placed part', action: 'pick' } },
  { pattern: /\btwo or more\b|\btwo crossing\b|\btwo sprockets\b|\btwo members\b|\btwo cylindrical\b|\bboth distinct\b/, meta: { kind: 'multi', badge: '2+', pill: 'Requires: 2+ Targets', action: 'pick' } },
  { pattern: /\btwo bodies\b|\b2\+ bodies\b|\banother body\b|\bmultiple bodies\b|\btwo solids\b/, meta: { kind: 'bodies', badge: '2+B', pill: 'Requires: 2+ Bodies', action: 'pick' } },
  { pattern: /\bframe member\b|\bgusset\b/, meta: { kind: 'frame', badge: 'Frame', pill: 'Requires: Frame member', action: 'pick' } },
  { pattern: /\bplanar face\b.*\bwall\b|\bouter wall\b.*\bthrough-bore\b/, meta: { kind: 'face', badge: 'Face', pill: 'Requires: Face', action: 'pick' } },
  { pattern: /\bplanar face\b.*\bsnap groove\b/, meta: { kind: 'flat-face', badge: 'Flat', pill: 'Requires: Flat face', action: 'pick' } },
  { pattern: /\bshaft\b|\bkeyseat\b|\bgroove\b|\bbore\b/, meta: { kind: 'shaft', badge: 'Shaft', pill: 'Requires: Shaft / Bore', action: 'pick' } },
  { pattern: /\bplanar skin face\b/, meta: { kind: 'face', badge: 'Face', pill: 'Requires: Sheet face', action: 'pick' } },
  { pattern: /\bconnected edges\b.*\bsketch\b/, meta: { kind: 'edge', badge: 'Ed/Sk', pill: 'Requires: Edge or Sketch', action: 'pick' } },
  { pattern: /\bsketch(?:es)?\b|\bstandalone .*profile\b|\bclosed line-and-arc\b/, meta: { kind: 'sketch', badge: 'Sk', pill: 'Requires: Sketch', action: 'sketch' } },
  { pattern: /\b1 or more edges\b|\bedge chain\b/, meta: { kind: 'edge', badge: 'Edge', pill: 'Requires: Edge', action: 'pick' } },
  { pattern: /\bopen surfaces?\b.*\bcannot\b|\buse trim for open surfaces\b/, meta: { kind: 'body', badge: 'Solid', pill: 'Requires: Solid body', action: 'pick' } },
  { pattern: /\bsurfaces?\b|\bopen sheets?\b|\bsheet bod(?:y|ies)\b|\bsheet boundar(?:y|ies)\b/, meta: { kind: 'surface', badge: 'Surf', pill: 'Requires: Surface', action: 'pick' } },
  { pattern: /\bedges?\b|\bcorners?\b/, meta: { kind: 'edge', badge: 'Edge', pill: 'Requires: Edge', action: 'pick' } },
  { pattern: /\bflat faces?\b|\bplanar faces?\b/, meta: { kind: 'flat-face', badge: 'Flat', pill: 'Requires: Flat face', action: 'pick' } },
  { pattern: /\bfaces?\b|\bwalls?\b|\bcaps?\b|\bplanar\b|\bflat\b/, meta: { kind: 'face', badge: 'Face', pill: 'Requires: Face', action: 'pick' } },
  { pattern: /\bbod(?:y|ies)\b|\bsolids?\b|\bmesh(?:es)?\b|\bparts?\b|\btext feature\b|\bhistory\b/, meta: { kind: 'body', badge: 'Body', pill: 'Requires: Body', action: 'pick' } },
];

const FALLBACK_PREREQ_META: Omit<CommandPrereq, 'reason'> = {
  kind: 'selection',
  badge: 'Sel',
  pill: 'Requires: Selection',
  action: 'pick',
};

/** Classify any command's unavailable reason into structured prerequisite metadata. */
export function classifyCommandPrereq(rawReason: string): CommandPrereq {
  const reason = cleanPrereqReason(rawReason);
  const lower = reason.toLowerCase();
  for (const rule of PREREQ_RULES) {
    if (rule.pattern.test(lower)) return { ...rule.meta, reason };
  }
  return { ...FALLBACK_PREREQ_META, reason };
}

/** Extract a concise single-sentence description from a command's `hint` for rich tooltips. */
export function summarizeCommandHint(hint?: string): string | undefined {
  if (!hint) return undefined;
  const cleaned = hint.replace(/\.\s*Not validated for manufacturing\.?$/i, '').trim();
  if (!cleaned) return undefined;
  const firstSentence = cleaned.split(/\.\s+/)[0]?.trim() ?? cleaned;
  const normalized = firstSentence.endsWith('.') ? firstSentence : `${firstSentence}.`;
  return normalized.length <= 130 ? normalized : `${normalized.slice(0, 127).trimEnd()}…`;
}

export interface SelectionContextSummary {
  readonly label: string;
  readonly active: boolean;
}

/** Summarize the current viewport selection & domain readiness for the ribbon context chip. */
export function formatSelectionContext(selection: Selection, readyCount: number, totalCount: number): SelectionContextSummary {
  const parts: string[] = [];
  const faces = selection.faces.length;
  const edges = selection.edges.length;
  const bodies = selection.bodies.length;
  const sketches = selection.sketches?.length ?? 0;
  const vertices = selection.vertices?.length ?? 0;
  if (faces > 0) parts.push(`${faces} ${faces === 1 ? 'face' : 'faces'}`);
  if (edges > 0) parts.push(`${edges} ${edges === 1 ? 'edge' : 'edges'}`);
  if (bodies > 0) parts.push(`${bodies} ${bodies === 1 ? 'body' : 'bodies'}`);
  if (sketches > 0) parts.push(`${sketches} ${sketches === 1 ? 'sketch' : 'sketches'}`);
  if (vertices > 0) parts.push(`${vertices} ${vertices === 1 ? 'vertex' : 'vertices'}`);
  if (parts.length === 0) {
    return {
      label: `No selection · ${readyCount}/${totalCount} ready`,
      active: false,
    };
  }
  return {
    label: `${parts.join(', ')} · ${readyCount}/${totalCount} ready`,
    active: true,
  };
}

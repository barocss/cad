/**
 * Scrubbable keyframe animation timeline for assembly explode/mate/camera/section tracks
 * and Composer-style vector SVG step-by-step assembly manual generator (#3466).
 */

export type EasingKind = 'linear' | 'ease-in' | 'ease-out' | 'ease-in-out';
export type TrackKind = 'explode' | 'mate' | 'camera' | 'section';
export type Vec3 = readonly [number, number, number];

export interface AnimationKeyframe {
  readonly timeS: number;
  readonly value: number;
  readonly easing?: EasingKind;
}

export interface AnimationTrack {
  readonly id: string;
  readonly targetId: string;
  readonly kind: TrackKind;
  readonly keyframes: readonly AnimationKeyframe[];
}

export interface AnimationTimeline {
  readonly id: string;
  readonly durationS: number;
  readonly fps: number;
  readonly tracks: readonly AnimationTrack[];
}

export interface TimelineSample {
  readonly timeS: number;
  readonly frameIndex: number;
  readonly values: Readonly<Record<string, number>>;
}

export interface AssemblyManualStepInput {
  readonly stepNumber: number;
  readonly title: string;
  readonly partIds: readonly string[];
  readonly explodeOffsetMM: Vec3;
  readonly torqueNm?: number;
  readonly toolLabel?: string;
}

export interface ComposerPartCallout {
  readonly partId: string;
  readonly label: string;
  readonly arrowDir: Vec3;
}

export interface ComposerStepCard {
  readonly stepNumber: number;
  readonly title: string;
  readonly deltaPartIds: readonly string[];
  readonly callouts: readonly ComposerPartCallout[];
  readonly torqueNm?: number;
  readonly toolLabel?: string;
}

function round4(n: number): number {
  const r = Math.round(n * 10000) / 10000;
  return r === 0 ? 0 : r;
}

function applyEasing(t: number, easing: EasingKind): number {
  const clamped = Math.max(0, Math.min(1, t));
  switch (easing) {
    case 'ease-in':
      return clamped * clamped;
    case 'ease-out':
      return 1 - (1 - clamped) * (1 - clamped);
    case 'ease-in-out':
      return clamped < 0.5
        ? 2 * clamped * clamped
        : 1 - Math.pow(-2 * clamped + 2, 2) / 2;
    case 'linear':
    default:
      return clamped;
  }
}

function normalizeDir(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2]);
  if (!Number.isFinite(len) || len <= 1e-9) {
    return [0, 0, 1];
  }
  const clean = (n: number) => (n === 0 ? 0 : round4(n));
  return [clean(v[0] / len), clean(v[1] / len), clean(v[2] / len)];
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Creates an empty scrubbable animation timeline with validated duration and frame rate.
 */
export function createAnimationTimeline(
  id: string,
  durationS: number,
  fps = 30,
): AnimationTimeline {
  if (!id || !id.trim()) {
    throw new RangeError('timeline id is required');
  }
  if (!Number.isFinite(durationS) || durationS <= 0) {
    throw new RangeError('durationS must be positive');
  }
  if (!Number.isFinite(fps) || fps <= 0) {
    throw new RangeError('fps must be positive');
  }
  return { id, durationS, fps, tracks: [] };
}

/**
 * Adds a validated keyframe track to an animation timeline immutably.
 */
export function addAnimationTrack(
  timeline: AnimationTimeline,
  track: AnimationTrack,
): AnimationTimeline {
  if (!track.id || !track.id.trim()) {
    throw new RangeError('track id is required');
  }
  if (!track.targetId || !track.targetId.trim()) {
    throw new RangeError('track targetId is required');
  }
  if (timeline.tracks.some((existing) => existing.id === track.id)) {
    throw new RangeError(`duplicate track id: ${track.id}`);
  }
  if (!Array.isArray(track.keyframes) || track.keyframes.length === 0) {
    throw new RangeError('track keyframes must be non-empty');
  }
  for (const kf of track.keyframes) {
    if (!Number.isFinite(kf.timeS) || kf.timeS < 0 || kf.timeS > timeline.durationS) {
      throw new RangeError(`keyframe timeS ${kf.timeS} out of range [0, ${timeline.durationS}]`);
    }
    if (!Number.isFinite(kf.value)) {
      throw new RangeError('keyframe value must be finite');
    }
  }
  const sorted = [...track.keyframes].sort((a, b) => a.timeS - b.timeS);
  return {
    ...timeline,
    tracks: [...timeline.tracks, { ...track, keyframes: sorted }],
  };
}

/**
 * Samples a single keyframe track at `timeS` using piecewise easing interpolation.
 */
export function sampleTrackAt(track: AnimationTrack, timeS: number): number {
  const frames = track.keyframes;
  if (frames.length === 0) {
    throw new RangeError('track has no keyframes');
  }
  if (timeS <= frames[0].timeS) return round4(frames[0].value);
  const last = frames[frames.length - 1];
  if (timeS >= last.timeS) return round4(last.value);

  for (let i = 0; i < frames.length - 1; i++) {
    const a = frames[i];
    const b = frames[i + 1];
    if (timeS >= a.timeS && timeS <= b.timeS) {
      const span = b.timeS - a.timeS;
      if (span <= 1e-12) return round4(b.value);
      const u = applyEasing((timeS - a.timeS) / span, a.easing ?? 'linear');
      return round4(a.value + (b.value - a.value) * u);
    }
  }
  return round4(last.value);
}

/**
 * Evaluates every track in a timeline at `timeS` (clamped to `[0, durationS]`).
 */
export function evaluateTimelineAt(timeline: AnimationTimeline, timeS: number): TimelineSample {
  if (!Number.isFinite(timeS)) {
    throw new RangeError('timeS must be finite');
  }
  const clamped = Math.max(0, Math.min(timeline.durationS, timeS));
  const values: Record<string, number> = {};
  for (const track of timeline.tracks) {
    values[track.id] = sampleTrackAt(track, clamped);
  }
  return {
    timeS: round4(clamped),
    frameIndex: Math.round(clamped * timeline.fps),
    values,
  };
}

/**
 * Converts ordered assembly steps into Composer-style step cards with delta part callouts
 * and normalized directional explode arrows.
 */
export function buildComposerStepManual(
  steps: readonly AssemblyManualStepInput[],
): readonly ComposerStepCard[] {
  const seen = new Set<string>();
  const ordered = [...steps].sort((a, b) => a.stepNumber - b.stepNumber);
  return ordered.map((step) => {
    const deltaPartIds: string[] = [];
    for (const partId of step.partIds) {
      if (!seen.has(partId)) {
        seen.add(partId);
        deltaPartIds.push(partId);
      }
    }
    const arrowDir = normalizeDir(step.explodeOffsetMM);
    const callouts: ComposerPartCallout[] = deltaPartIds.map((partId, idx) => ({
      partId,
      label: `${step.stepNumber}.${idx + 1} ${partId}`,
      arrowDir,
    }));
    return {
      stepNumber: step.stepNumber,
      title: step.title,
      deltaPartIds,
      callouts,
      ...(step.torqueNm !== undefined ? { torqueNm: step.torqueNm } : {}),
      ...(step.toolLabel !== undefined ? { toolLabel: step.toolLabel } : {}),
    };
  });
}

/**
 * Renders Composer-style vector SVG instruction sheets from ordered assembly steps.
 */
export function renderComposerManualSvg(
  steps: readonly AssemblyManualStepInput[],
  title = 'Assembly Manual',
): string {
  const cards = buildComposerStepManual(steps);
  const cardHeight = 110;
  const width = 640;
  const height = 60 + cards.length * cardHeight;
  const elements: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<text x="24" y="34" font-family="sans-serif" font-size="20" font-weight="700" fill="#111827">${escapeXml(title)}</text>`,
  ];

  cards.forEach((card, index) => {
    const y = 52 + index * cardHeight;
    elements.push(
      `<g data-step="${card.stepNumber}">`,
      `<rect x="24" y="${y}" width="${width - 48}" height="${cardHeight - 14}" rx="8" fill="#f8fafc" stroke="#cbd5e1"/>`,
      `<text x="40" y="${y + 26}" font-family="sans-serif" font-size="14" font-weight="700" fill="#0f172a">Step ${card.stepNumber}: ${escapeXml(card.title)}</text>`,
    );
    const meta: string[] = [];
    if (card.toolLabel) meta.push(`Tool: ${card.toolLabel}`);
    if (card.torqueNm !== undefined) meta.push(`Torque: ${card.torqueNm} N·m`);
    if (meta.length > 0) {
      elements.push(
        `<text x="40" y="${y + 46}" font-family="sans-serif" font-size="12" fill="#475569">${escapeXml(meta.join(' | '))}</text>`,
      );
    }
    const calloutText = card.callouts.length > 0
      ? card.callouts.map((c) => c.label).join(', ')
      : 'No new parts';
    elements.push(
      `<text x="40" y="${y + 68}" font-family="sans-serif" font-size="12" fill="#1e293b">Parts: ${escapeXml(calloutText)}</text>`,
      `<line x1="${width - 90}" y1="${y + 52}" x2="${width - 52}" y2="${y + 52}" stroke="#2563eb" stroke-width="2" marker-end="url(#arrow)"/>`,
      `</g>`,
    );
  });

  elements.push(
    `<defs><marker id="arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#2563eb"/></marker></defs>`,
    '</svg>',
  );
  return elements.join('\n');
}

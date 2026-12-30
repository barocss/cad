/**
 * Shared internal helpers for `translated-strip/` modules (Layer 1).
 */

export interface TranslatedStripRecipeIdsShape {
  lowerSection: { evaluationId: string; curveId: string; surfacePcurveId: string; planePcurveId: string };
  upperSection: { evaluationId: string; curveId: string; surfacePcurveId: string; planePcurveId: string };
  lowerBinding: { evaluationId: string; pcurveId: string };
  upperBinding: { evaluationId: string; pcurveId: string };
  lowerWall: { evaluationId: string; resultIdPrefix: string };
  upperWall: { evaluationId: string; resultIdPrefix: string };
  cap: { evaluationId: string; resultIdPrefix: string };
  base: { evaluationId: string; baseLeftCurveId: string; baseRightCurveId: string; resultIdPrefix: string };
  ends: { evaluationId: string; resultIdPrefix: string };
  volume: { evaluationId: string };
  body: { evaluationId: string; resultIdPrefix: string };
}

function pushGroup(out: string[], prefix: string, suffixes: readonly string[]): void {
  for (const suffix of suffixes) out.push(prefix + '_' + suffix);
}

function pushRange(out: string[], prefix: string, tag: string, n: number): void {
  for (let i = 0; i < n; i++) out.push(prefix + '_' + tag + i);
}

export function collectTranslatedStripRecipeIds(r: TranslatedStripRecipeIdsShape): string[] {
  const result: string[] = [];
  for (const section of [r.lowerSection, r.upperSection]) {
    result.push(section.evaluationId, section.curveId, section.surfacePcurveId, section.planePcurveId);
  }
  for (const binding of [r.lowerBinding, r.upperBinding]) {
    result.push(binding.evaluationId, binding.pcurveId);
  }
  for (const wall of [r.lowerWall, r.upperWall]) {
    result.push(wall.evaluationId);
    pushGroup(result, wall.resultIdPrefix, ['bottom', 'right', 'left', 'bottom_uv', 'right_uv', 'left_uv']);
    for (const tag of ['v', 'e', 'use']) pushRange(result, wall.resultIdPrefix, tag, 4);
    pushGroup(result, wall.resultIdPrefix, ['loop', 'face']);
  }
  result.push(r.cap.evaluationId);
  pushGroup(result, r.cap.resultIdPrefix, ['right', 'left', 'right_uv', 'left_uv']);
  for (const tag of ['v', 'e', 'use']) pushRange(result, r.cap.resultIdPrefix, tag, 4);
  pushGroup(result, r.cap.resultIdPrefix, ['loop', 'face']);
  result.push(r.base.evaluationId, r.base.baseLeftCurveId, r.base.baseRightCurveId);
  pushGroup(result, r.base.resultIdPrefix, ['surface']);
  for (const tag of ['uv', 'v', 'e', 'use']) pushRange(result, r.base.resultIdPrefix, tag, 4);
  pushGroup(result, r.base.resultIdPrefix, ['loop', 'face']);
  result.push(r.ends.evaluationId);
  for (const tag of ['s', 'f', 'l']) pushRange(result, r.ends.resultIdPrefix, tag, 2);
  for (let i = 0; i < 2; i++) {
    for (const tag of ['v', 'e', 'use', 'uv']) pushRange(result, r.ends.resultIdPrefix + '_f' + i, tag, 4);
  }
  result.push(r.volume.evaluationId, r.body.evaluationId);
  for (const [tag, n] of [['v', 8], ['e', 12], ['f', 6], ['l', 6], ['use', 24]] as const) {
    pushRange(result, r.body.resultIdPrefix, tag, n);
  }
  pushGroup(result, r.body.resultIdPrefix, ['shell', 'body', 'body_material', 'm0', 'm1', 'source0', 'source1']);
  return result;
}

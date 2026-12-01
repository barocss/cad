// SVG viewport overlay marks for Contact Stop (#1186):
// highlights the contacted obstacle face/perimeter, contact point + outward normal,
// and displays the crisp `0.00 mm Contact` badge readout.
import type React from 'react';
import type { Projector } from './gizmo';
import { formatContactStopBadge, type ContactStopFeedback } from './gizmoContactStop';

type XY = [number, number];

const fmtPts = (points: readonly XY[]): string =>
  points.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');

export function contactStopMarks(
  feedback: ContactStopFeedback | null | undefined,
  P: Projector,
  width: number,
  height: number,
): React.ReactNode[] {
  if (!feedback) return [];
  const items: React.ReactNode[] = [];
  const toneClass = feedback.initiallyPenetrating ? 'contact-stop-overlap' : 'contact-stop-hit';

  // 1. Contacted obstacle face translucent fill + perimeter outline
  if (feedback.highlight) {
    const { triangles, perimeter } = feedback.highlight;
    const facePolys: React.ReactNode[] = [];
    for (let i = 0; i < triangles.length; i++) {
      const [a, b, c] = triangles[i];
      const pa = P.project(a), pb = P.project(b), pc = P.project(c);
      if (
        !Number.isFinite(pa[0]) || !Number.isFinite(pa[1]) ||
        !Number.isFinite(pb[0]) || !Number.isFinite(pb[1]) ||
        !Number.isFinite(pc[0]) || !Number.isFinite(pc[1])
      ) continue;
      facePolys.push(
        <polygon key={`cs-f-${i}`} points={fmtPts([pa, pb, pc])} className="contact-stop-face-tri" />,
      );
    }
    const edgeLines: React.ReactNode[] = [];
    for (let i = 0; i < perimeter.length; i++) {
      const [a, b] = perimeter[i];
      const pa = P.project(a), pb = P.project(b);
      if (
        !Number.isFinite(pa[0]) || !Number.isFinite(pa[1]) ||
        !Number.isFinite(pb[0]) || !Number.isFinite(pb[1])
      ) continue;
      edgeLines.push(
        <line
          key={`cs-e-${i}`}
          x1={pa[0].toFixed(1)} y1={pa[1].toFixed(1)}
          x2={pb[0].toFixed(1)} y2={pb[1].toFixed(1)}
          className="contact-stop-face-edge"
        />,
      );
    }
    if (facePolys.length || edgeLines.length) {
      items.push(
        <g key="contact-stop-face" className={`contact-stop-face ${toneClass}`} data-contact-face={feedback.hitBodyKey}>
          {facePolys}
          {edgeLines}
        </g>,
      );
    }
  }

  // 2. Contact point target + outward normal indicator + `0.00 mm Contact` badge
  const pt = P.project(feedback.contactPoint);
  if (Number.isFinite(pt[0]) && Number.isFinite(pt[1])) {
    const normalLen = Math.max(0.28 * P.size, 4);
    const tipWorld: [number, number, number] = [
      feedback.contactPoint[0] + feedback.contactNormal[0] * normalLen,
      feedback.contactPoint[1] + feedback.contactNormal[1] * normalLen,
      feedback.contactPoint[2] + feedback.contactNormal[2] * normalLen,
    ];
    const tip = P.project(tipWorld);
    const showNormal = Number.isFinite(tip[0]) && Number.isFinite(tip[1]) && Math.hypot(tip[0] - pt[0], tip[1] - pt[1]) >= 4;

    const label = formatContactStopBadge(feedback);
    const badgeW = Math.max(122, label.length * 7.2 + 28);
    const badgeH = 24;
    const rawX = pt[0] + 22;
    const rawY = pt[1] + 10;
    const bx = Math.max(10, Math.min(Math.max(10, width - badgeW - 10), rawX));
    const by = Math.max(10, Math.min(Math.max(10, height - badgeH - 10), rawY));

    items.push(
      <g
        key="contact-stop-point"
        className={`contact-stop-indicator ${toneClass}`}
        data-contact-stop-badge="true"
        data-contact-hit-body={feedback.hitBodyKey}
        data-contact-clearance-mm={feedback.clearanceMm.toFixed(2)}
      >
        {showNormal && (
          <line
            x1={pt[0].toFixed(1)} y1={pt[1].toFixed(1)}
            x2={tip[0].toFixed(1)} y2={tip[1].toFixed(1)}
            className="contact-stop-normal"
          />
        )}
        <circle cx={pt[0]} cy={pt[1]} r={9} className="contact-stop-halo" />
        <circle cx={pt[0]} cy={pt[1]} r={4.2} className="contact-stop-dot" />
        <line
          x1={pt[0].toFixed(1)} y1={pt[1].toFixed(1)}
          x2={(bx + 4).toFixed(1)} y2={(by + badgeH / 2).toFixed(1)}
          className="contact-stop-leader"
        />
        <rect x={bx} y={by} width={badgeW} height={badgeH} rx={6} className="contact-stop-badge-bg" />
        <circle cx={bx + 11} cy={by + badgeH / 2} r={3.5} className="contact-stop-badge-dot" />
        <text x={bx + 21} y={by + 16} className="contact-stop-badge-text">{label}</text>
      </g>,
    );
  }

  return items;
}

import type { AlignmentAnchorKind, AlignmentAxisMatch, SketchAlignmentResult } from '../sketch/sketchAlignmentGuides';

function anchorGlyph(kind: AlignmentAnchorKind, x: number, y: number) {
  if (kind === 'end') {
    return <rect x={x - 4.5} y={y - 4.5} width={9} height={9} />;
  }
  if (kind === 'mid') {
    return <polygon points={`${x},${y - 5.5} ${x + 5},${y + 4} ${x - 5},${y + 4}`} />;
  }
  if (kind === 'centre') {
    return (
      <>
        <circle cx={x} cy={y} r={5} />
        <line x1={x - 3} y1={y} x2={x + 3} y2={y} />
        <line x1={x} y1={y - 3} x2={x} y2={y + 3} />
      </>
    );
  }
  return <polygon points={`${x},${y - 5.5} ${x + 5.5},${y} ${x},${y + 5.5} ${x - 5.5},${y}`} />;
}

export function AlignmentGuideMarks({
  alignment,
  project,
}: {
  alignment: SketchAlignmentResult;
  project(u: number, v: number): readonly number[];
}) {
  const cursorPx = project(alignment.point[0], alignment.point[1]);
  if (!Number.isFinite(cursorPx[0]) || !Number.isFinite(cursorPx[1])) return null;

  const entries: { match: AlignmentAxisMatch; anchorPx: readonly number[] }[] = [];
  for (const match of [alignment.horizontal, alignment.vertical]) {
    if (!match) continue;
    const anchorPx = project(match.anchor.at[0], match.anchor.at[1]);
    if (!Number.isFinite(anchorPx[0]) || !Number.isFinite(anchorPx[1])) continue;
    entries.push({ match, anchorPx });
  }
  if (!entries.length) return null;

  const label = alignment.snappedAxes === 'hv' ? 'H+V' : alignment.snappedAxes === 'h' ? 'H' : 'V';

  return (
    <g
      className="sk-alignment-guides"
      data-alignment-axes={alignment.snappedAxes}
      data-alignment-point={`${alignment.point[0]},${alignment.point[1]}`}
      data-alignment-x={alignment.vertical ? String(alignment.point[0]) : undefined}
      data-alignment-y={alignment.horizontal ? String(alignment.point[1]) : undefined}
      pointerEvents="none"
    >
      {entries.map(({ match, anchorPx }) => (
        <g key={match.axis}>
          <line
            className="sk-alignment-line"
            data-alignment-axis={match.axis}
            data-alignment-kind={match.anchor.kind}
            x1={anchorPx[0]}
            y1={anchorPx[1]}
            x2={cursorPx[0]}
            y2={cursorPx[1]}
          />
          <g
            className={`sk-alignment-anchor kind-${match.anchor.kind}`}
            data-alignment-anchor-kind={match.anchor.kind}
            data-alignment-registered={match.anchor.registered ? 'true' : undefined}
          >
            {anchorGlyph(match.anchor.kind, anchorPx[0], anchorPx[1])}
          </g>
        </g>
      ))}
      <circle cx={cursorPx[0]} cy={cursorPx[1]} r={3.5} className="sk-alignment-point" />
      <text x={cursorPx[0] + 11} y={cursorPx[1] - 9} className="sk-alignment-label">
        {label}
      </text>
    </g>
  );
}

// CAD command icons, drawn to one system so they read as a set: a 24 × 24 grid, 1.5 strokes in the current
// colour, solids in one isometric view (built from model coordinates by `iso`, so every block, cylinder
// and prism shares its angles and proportions) and shaded in three tones (top lightest, then right, then
// left), with the part the command makes or changes in the accent colour (`--icon-ac`). No dashes: at
// rail size they break up; construction lines are lighter strokes instead. `Icon` uses these for `cad-` names.
import type { ReactNode } from 'react';

type V3 = [number, number, number];
type XY = [number, number];
const K = 8.5, OY = 12;
/** Model (x, y, z) in units of a cube's side (0…1 fills the icon) to icon coordinates. */
const iso = ([x, y, z]: V3): XY => [12 + (x - y) * 0.866 * K, OY + (x + y) * 0.5 * K - z * K];
const f1 = (v: number) => String(Math.round(v * 100) / 100);
const d = (pts: XY[], close = true) => 'M' + pts.map(p => f1(p[0]) + ' ' + f1(p[1])).join('L') + (close ? 'Z' : '');
const isoPath = (pts: V3[], close = true) => d(pts.map(iso), close);

const TONE = { top: 0.34, right: 0.2, left: 0.1 } as const;
// Faces are opaque (the current colour mixed into the icon's background, `--icon-bg`), so what is behind
// them is hidden as on a solid, and lines never show through.
const BG = 'var(--icon-bg, #242529)';
const tone = (p: number) => ({ fill: `color-mix(in srgb, currentColor ${Math.round(p * 100)}%, ${BG})` });
const acTone = { fill: `color-mix(in srgb, var(--icon-ac) 55%, ${BG})` };
const dark = { fill: `color-mix(in srgb, ${BG} 45%, #000)` };
/** A filled face, no outline. `ac`: in the accent colour. */
const toneOf = tone;
const face = (path: string, t: number, ac = false, key?: string | number) => <path key={key} d={path} style={ac ? acTone : toneOf(t)} stroke="none" />;
const line = (path: string, key?: string | number) => <path key={key} d={path} />;
const ac = (path: string, key?: string | number) => <path key={key} d={path} className="ac" />;
const ghost = (path: string, key?: string | number) => <path key={key} d={path} strokeOpacity={0.45} strokeWidth={1.1} />;
/** An arrow head at `tip` pointing away from `from` (filled, accent by default). */
function head(from: XY, tip: XY, size = 3.4, accent = true): ReactNode {
  const l = Math.hypot(tip[0] - from[0], tip[1] - from[1]) || 1, u: XY = [(tip[0] - from[0]) / l, (tip[1] - from[1]) / l], n: XY = [-u[1], u[0]];
  const b: XY = [tip[0] - u[0] * size, tip[1] - u[1] * size], w = size * 0.62;
  return <path d={d([tip, [b[0] + n[0] * w, b[1] + n[1] * w], [b[0] - n[0] * w, b[1] - n[1] * w]])} className={accent ? 'acf ac' : undefined} fill={accent ? undefined : 'currentColor'} strokeWidth={1} />;
}

/**
 * A prism: a profile in the model's XZ plane (x right, z up; counter-clockwise; arcs already sampled)
 * pulled along Y from y0 to y1. Draws the side faces turned to the view, the near cap (y1), and the edges:
 * the cap's outline, the far ends of the seen faces and the runs along Y at silhouette and sharp corners.
 * `accent(i)`: the side face from point i to i + 1 in the accent colour.
 */
function prism(pts: XY[], y0 = 0, y1 = 1, opts: { accent?: (i: number) => boolean; capAccent?: boolean } = {}): ReactNode[] {
  const n = pts.length, out: ReactNode[] = [];
  // Outward normal of edge a→b (counter-clockwise in x, z): (dz, −dx); seen when it leans to the viewer (+x, +z).
  const sides = pts.map((a, i) => {
    const b = pts[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (b[1] - a[1]) / l, nz = -(b[0] - a[0]) / l;
    return { i, a, b, nx, nz, seen: nx + nz > 1e-6, depth: a[0] + b[0] + a[1] + b[1] };
  });
  for (const s of sides.filter(x => x.seen).sort((p, q) => p.depth - q.depth)) {
    const tone = TONE.left + (TONE.top - TONE.left) * Math.max(0, s.nz) + (TONE.right - TONE.left) * Math.max(0, s.nx);
    out.push(face(isoPath([[s.a[0], y0, s.a[1]], [s.b[0], y0, s.b[1]], [s.b[0], y1, s.b[1]], [s.a[0], y1, s.a[1]]]), tone, opts.accent?.(s.i) ?? false, 'f' + s.i));
  }
  const cap = pts.map(p => [p[0], y1, p[1]] as V3);
  out.push(face(isoPath(cap), TONE.left, !!opts.capAccent, 'cap'), line(isoPath(cap), 'capl'));
  const far = sides.filter(x => x.seen).map(x => isoPath([[x.a[0], y0, x.a[1]], [x.b[0], y0, x.b[1]]], false)).join('');
  const turn = (k: number) => {
    const p = pts[(k - 1 + n) % n], c = pts[k], q = pts[(k + 1) % n];
    let t = Math.abs(Math.atan2(q[1] - c[1], q[0] - c[0]) - Math.atan2(c[1] - p[1], c[0] - p[0])); if (t > Math.PI) t = 2 * Math.PI - t;
    return t;
  };
  const runs = pts.map((c, k) => { const was = sides[(k - 1 + n) % n].seen, is = sides[k].seen; return was !== is || (was && is && turn(k) > 0.35) ? isoPath([[c[0], y0, c[1]], [c[0], y1, c[1]]], false) : ''; }).join('');
  out.push(line(far + runs, 'edges'));
  return out;
}
/** An arc in the profile plane, sampled (degrees, counter-clockwise from +x). */
const arc = (c: XY, r: number, from: number, to: number, steps = 8): XY[] => Array.from({ length: steps + 1 }, (_, i) => { const a = (from + (to - from) * i / steps) * Math.PI / 180; return [c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]; });

/** A horizontal circle (centre in model x, y, at height z) as an iso ellipse. */
function ellipse(c: V3, r: number, extra: Record<string, unknown> = {}, key?: string): ReactNode {
  const [x, y] = iso(c);
  return <ellipse key={key} cx={f1(x)} cy={f1(y)} rx={f1(1.2247 * r * K)} ry={f1(0.7071 * r * K)} {...extra} />;
}
/** An upright cylinder (or a cone's frustum: top radius `rt`) about (c, c) from z0 to z1. */
function cylinder(c: number, r: number, z0: number, z1: number, rt = r, opts: { bore?: number; accentTop?: boolean } = {}): ReactNode[] {
  const [bx, by] = iso([c, c, z0]), [tx, ty] = iso([c, c, z1]), rx = 1.2247 * K, ry = 0.7071 * K;
  const wall = `M${f1(tx - rt * rx)} ${f1(ty)}L${f1(bx - r * rx)} ${f1(by)}A${f1(r * rx)} ${f1(r * ry)} 0 0 0 ${f1(bx + r * rx)} ${f1(by)}L${f1(tx + rt * rx)} ${f1(ty)}` + (rt > 0 ? `A${f1(rt * rx)} ${f1(rt * ry)} 0 0 1 ${f1(tx - rt * rx)} ${f1(ty)}Z` : 'Z');
  const outline = `M${f1(tx - rt * rx)} ${f1(ty)}L${f1(bx - r * rx)} ${f1(by)}A${f1(r * rx)} ${f1(r * ry)} 0 0 0 ${f1(bx + r * rx)} ${f1(by)}L${f1(tx + rt * rx)} ${f1(ty)}`;
  const out: ReactNode[] = [face(wall, TONE.right, false, 'w'), line(outline, 'wl')];
  if (rt > 0) {
    out.push(ellipse([c, c, z1], rt, { style: opts.accentTop ? acTone : tone(TONE.top), stroke: 'none' }, 'tf'), ellipse([c, c, z1], rt, {}, 'tl'));
    if (opts.bore) out.push(ellipse([c, c, z1], opts.bore, { style: dark }, 'b'));
  }
  return out;
}

/** The unit block's three seen faces and edges, between (x0, y0, z0) and (x1, y1, z1). */
const block = (x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, opts: { accent?: (i: number) => boolean } = {}) =>
  prism([[x0, z0], [x1, z0], [x1, z1], [x0, z1]], y0, y1, opts);

/** Points one clicks, as small accent dots. */
const dots = (pts: XY[]) => <g>{pts.map(([x, y], k) => <circle key={k} cx={x} cy={y} r={1.7} className="acf" stroke="none" />)}</g>;
// Flat (2D) parts share these: a 1.5 stroke, round ends, filled heads.
const arrow = (from: XY, to: XY, accent = true): ReactNode[] => [accent ? ac(d([from, to], false), 's') : line(d([from, to], false), 's'), <g key="h">{head(from, to, 3.6, accent)}</g>];

// Booleans: two circles r 6.5 at x 9 and 15 meeting at x 12, y 12 ± 5.77.
const BA = 'M12 6.23A6.5 6.5 0 1 0 12 17.77';
/** A coil seen from the side: five turns, each a front half (solid) and a back half (faint), between two ground plates. */
const SPRING = (() => {
  let front = '', back = '';
  for (let k = 0; k < 5; k++) { const y = 5 + k * 2.9; front += `M5 ${y.toFixed(2)}C5 ${(y + 2.6).toFixed(2)} 19 ${(y + 2.9).toFixed(2)} 19 ${(y + 1.45).toFixed(2)}`; back += `M19 ${(y + 1.45).toFixed(2)}C19 ${(y - 0.2).toFixed(2)} 5 ${(y + 0.3).toFixed(2)} 5 ${(y + 2.9).toFixed(2)}`; }
  return { front, back };
})();
const circles = [<circle key="a" cx="9" cy="12" r="6.5" />, <circle key="b" cx="15" cy="12" r="6.5" />];

export const CAD_ICONS: Record<string, ReactNode> = {
  // A pencil drawing a profile on a plane.
  'cad-sketch': <>{face(isoPath([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]), 0.12)}{ghost(isoPath([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]))}
    {ac(isoPath([[0.2, 0.25, 0], [0.75, 0.25, 0], [0.75, 0.75, 0], [0.2, 0.75, 0]]))}
    <path d="M13.2 13.8l6.6-6.6 2.2 2.2-6.6 6.6-3 .8z" style={tone(0.34)} /><path d="M18.4 8.6l2.2 2.2" /></>,
  // A spatial polyline above a quiet three-axis corner: no sketch plane.
  'cad-sketch3d': <>{ghost('M4 18.5v-7M4 18.5l7 3M4 18.5l-2.5 2')}{ac('M4 12.5l6-6 5 4 5-6')}{dots([[4, 12.5], [10, 6.5], [15, 10.5], [20, 4.5]])}</>,
  // The highlighted curve follows the front of a cylinder rather than wrapping lines of text.
  'cad-cylindrical-wrap': <>{cylinder(0.5, 0.5, -0.05, 0.95)}{ac('M5.2 12.2c3 4.4 10.6 4.4 13.6 0')}{head([16, 14.5], [18.8, 12.2], 2.8)}{dots([[5.2, 12.2]])}</>,
  // A 2D curve projected onto a curved surface wall as a highlighted 3D curve.
  'cad-project-curve': <>{cylinder(0.5, 0.5, -0.05, 0.95)}{ghost('M5.5 4.8h13')}{arrow([12, 5.2], [12, 9.6])}{ac('M5.4 12.8c3.2 4.2 10 4.2 13.2 0')}{dots([[5.4, 12.8], [18.6, 12.8]])}</>,
  'cad-surface-emboss': <>{cylinder(0.5, 0.5, -0.05, 0.95)}{ghost('M6 4.8h12')}{arrow([12, 5.0], [12, 9.0])}{ac('M6.8 11.4c2.8 3.2 7.6 3.2 10.4 0v2.6c-2.8 3.2-7.6 3.2-10.4 0z')}</>,
  'cad-cell-grid': <>{face('M4.5 5.5h15v13h-15z', 0)}{ac('M8.5 8.5l2 2-2 2-2-2zM15.5 8.5l2 2-2 2-2-2zM8.5 13.5l2 2-2 2-2-2zM15.5 13.5l2 2-2 2-2-2z')}</>,
  // A pencil changes an edge of existing solid geometry.
  'cad-edit': <><g transform="translate(-3 5) scale(.72)">{block(0, 0, 0, 1, 1, 1)}</g>{face('M10.3 14.4l7.9-7.9 3 3-7.9 7.9-4.1 1.1z', 0, true)}{ac('M10.3 14.4l7.9-7.9 3 3-7.9 7.9-4.1 1.1z')}{line('M16.8 7.9l3 3M10.3 14.4l3 3')}</>,
  // A flat outlined glyph on a baseline, drawn as paths instead of a font.
  'cad-text': <>{ghost('M3 21h18')}<path d="M5 18.5L10.4 4h3.2L19 18.5h-3.5l-1.1-3.4H9.6l-1.1 3.4zM10.5 12.3h3L12 8z" fillRule="evenodd" style={acTone} className="ac" /></>,
  // A raised glyph: its top and right extrusion faces distinguish it from flat text.
  'cad-text-relief': <>{face('M7 17L12.4 3.5h3.2L21 17h-3.5l-1.1-3.5h-4.8L10.5 17z', TONE.top)}{line('M7 17L12.4 3.5h3.2L21 17h-3.5')}{face('M11.6 6.5l4-3L21 17l-4 3z', TONE.right)}{line('M11.6 6.5l4-3L21 17l-4 3z')}<path d="M3 20L8.4 6.5h3.2L17 20h-3.5l-1.1-3.5H7.6L6.5 20zM8.5 13.8h3L10 9.4z" fillRule="evenodd" style={acTone} className="ac" /></>,
  // Profile relief: a closed sketch profile raised or recessed on a flat +Z slab cap.
  'cad-profile-relief': <>{block(0, 0, 0, 1, 1, 0.45)}{prism([[0.22, 0.22], [0.78, 0.22], [0.78, 0.78], [0.22, 0.78]], 0.45, 0.9, { accent: () => true, capAccent: true })}{arrow([12, 4], [12, 1.4])}</>,
  // A profile pulled up into a block: the new block in the accent colour, the pull arrow.
  'cad-extrude': <>{face(isoPath([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]), 0.1)}{ghost(isoPath([[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0]]))}
    {prism([[0.15, 0], [0.85, 0], [0.85, 0.55], [0.15, 0.55]], 0.15, 0.85, { accent: () => true, capAccent: true })}
    {arrow(iso([0.5, 0.5, 0.55]), [12, 1.6])}</>,
  // Open or closed thin wall pulled along normal: constant-thickness channel wall in accent colour.
  'cad-thin-extrude': <>{ghost(isoPath([[0.15, 0.15, 0], [0.85, 0.15, 0], [0.85, 0.85, 0]], false))}
    {prism([[0.12, 0.1], [0.88, 0.1], [0.88, 0.88], [0.7, 0.88], [0.7, 0.28], [0.12, 0.28]], 0.12, 0.82, { accent: () => true, capAccent: true })}
    {arrow(iso([0.5, 0.5, 0.6]), [12, 1.6])}</>,
  // A profile beside an axis, and the turn round the axis it is swept through.
  'cad-revolve': <>{ghost('M8 2.5V21.5')}{face('M10.5 5.5h4l2.5 3v7l-2.5 3h-4z', TONE.right)}{line('M10.5 5.5h4l2.5 3v7l-2.5 3h-4z')}
    {ac('M8 9.2c-3.6 0-5.4 1-5.4 2.8s1.8 2.8 5.4 2.8c1.2 0 2.2-.1 3-.3')}<g>{head([9.6, 14.6], [13.2, 14.1])}</g></>,
  // A round section carried along a bent path.
  'cad-sweep': <>{ac('M4.5 19.5V13a7 7 0 0 1 7-7h8')}{line('M2.5 19.5V13a9 9 0 0 1 9-9h8M6.5 19.5V13a5 5 0 0 1 5-5h8')}
    <ellipse cx="4.5" cy="19.5" rx="2" ry="0.9" style={tone(0.34)} /><ellipse cx="19.5" cy="6" rx="0.9" ry="2" /></>,
  // A square section blended into a round one above it.
  'cad-loft': (() => {
    const l = iso([0, 1, -0.2]), b = iso([1, 1, -0.2]), r = iso([1, 0, -0.2]), t = iso([0, 0, -0.2]), [cx, cy] = iso([0.5, 0.5, 1.05]), rx = 4.4, ry = 2.5;
    const body = `M${f1(l[0])} ${f1(l[1])}L${f1(b[0])} ${f1(b[1])}L${f1(r[0])} ${f1(r[1])}L${f1(cx + rx)} ${f1(cy)}A${rx} ${ry} 0 0 0 ${f1(cx - rx)} ${f1(cy)}Z`;
    return <>{ghost(d([l, t, r], false))}{face(`M${f1(l[0])} ${f1(l[1])}L${f1(b[0])} ${f1(b[1])}L${f1(cx)} ${f1(cy + ry)}A${rx} ${ry} 0 0 1 ${f1(cx - rx)} ${f1(cy)}Z`, TONE.left)}
      {face(`M${f1(b[0])} ${f1(b[1])}L${f1(r[0])} ${f1(r[1])}L${f1(cx + rx)} ${f1(cy)}A${rx} ${ry} 0 0 1 ${f1(cx)} ${f1(cy + ry)}Z`, TONE.right)}
      {line(body.replace(/A[^Z]*Z$/, '') + `M${f1(b[0])} ${f1(b[1])}L${f1(cx)} ${f1(cy + ry)}`)}
      <ellipse cx={f1(cx)} cy={f1(cy)} rx={rx} ry={ry} style={acTone} className="ac" /></>;
  })(),
  // A plate with a round hole in its top.
  'cad-hole': <>{block(0, 0, 0, 1, 1, 0.6)}<g transform="translate(0 3.4)">{ellipse([0.5, 0.5, 0.6], 0.24, { style: dark })}{ellipse([0.5, 0.5, 0.6], 0.24, { className: 'ac' })}</g></>,
  // A block with its front top edge rounded.
  'cad-fillet': <>{face('M3 21V8h5a8 8 0 0 1 8 8v5z', TONE.left)}{face('M3 8l4-2.3h5L8 8z', TONE.top)}{face('M16 16l4-2.3v5l-4 2.3z', TONE.right)}{face('M8 8l4-2.3a8 8 0 0 1 8 8L16 16a8 8 0 0 0-8-8z', 0, true)}{line('M3 21V8l4-2.3h5a8 8 0 0 1 8 8v5L16 21zM3 8h5a8 8 0 0 1 8 8v5')}{ac('M8 8a8 8 0 0 1 8 8')}</>,
  // An L whose inside corner is one round, tangent to its floor and its wall.
  'cad-face-fillet': <>{prism([[0, 0], [1, 0], [1, 0.3], ...arc([0.7, 0.7], 0.4, 270, 180).slice(1), [0.3, 1], [0, 1]], 0, 1, { accent: i => i >= 2 && i < 10 })}{ac(isoPath(arc([0.7, 0.7], 0.4, 270, 180).map(p => [p[0], 1, p[1]] as V3), false))}</>,
  // A rod with a helix wound round it.
  'cad-thread': <>{prism([[0.3, 0], [0.7, 0], [0.7, 1], [0.3, 1]], 0, 1)}{ac(isoPath(Array.from({ length: 49 }, (_, i) => { const t = i / 48 * 6 * Math.PI; return [0.5 + 0.24 * Math.cos(t), 0.5 + 0.24 * Math.sin(t), 0.08 + 0.84 * i / 48] as V3; }), false))}</>,
  // A flat solid cap topped with a raised convex dome crown.
  'cad-dome': <>{face('M3 16.5v3.2c0 1.4 4 2.5 9 2.5s9-1.1 9-2.5v-3.2c0 1.4-4 2.5-9 2.5s-9-1.1-9-2.5z', TONE.left)}{face('M3 16.5C3 9.2 7 4.2 12 4.2s9 5 9 12.3c0 1.4-4 2.5-9 2.5s-9-1.1-9-2.5z', 0, true)}{line('M3 16.5v3.2c0 1.4 4 2.5 9 2.5s9-1.1 9-2.5v-3.2')}{ac('M3 16.5C3 9.2 7 4.2 12 4.2s9 5 9 12.3')}{ac('M3 16.5c0 1.4 4 2.5 9 2.5s9-1.1 9-2.5')}{ghost('M12 4.2v14.8')}</>,
  // A cylindrical knob with a DIN 82 cross-hatch diamond knurl band.
  'cad-knurl': <>{face('M6.5 6.5C6.5 5 9 4 12 4S17.5 5 17.5 6.5V17.5C17.5 19 15 20 12 20S6.5 19 6.5 17.5Z', TONE.left)}{line('M6.5 6.5C6.5 5 9 4 12 4S17.5 5 17.5 6.5C17.5 8 15 9 12 9S6.5 8 6.5 6.5ZM6.5 6.5V17.5C6.5 19 9 20 12 20S17.5 19 17.5 17.5V6.5')}{ac('M7.5 9.5L16.5 16.5M7.5 13.5L13 18M11 8.5L16.5 13M16.5 9.5L7.5 16.5M16.5 13.5L11 18M13 8.5L7.5 13')}</>,
  // A wall whose top is one half cylinder, side to side.
  'cad-full-round': <>{prism([[0.2, 0], [0.8, 0], ...arc([0.5, 0.7], 0.3, 0, 180), [0.2, 0.7]], 0, 1, { accent: i => i >= 2 && i < 10 })}{ac(isoPath(arc([0.5, 0.7], 0.3, 0, 180).map(p => [p[0], 1, p[1]] as V3), false))}</>,
  // A block with its front top edge cut at 45°.
  'cad-chamfer': <>{face('M3 21V8h5l8 8v5z', TONE.left)}{face('M3 8l4-2.3h5L8 8z', TONE.top)}{face('M16 16l4-2.3v5L16 21z', TONE.right)}{face('M8 8l4-2.3 8 8-4 2.3z', 0, true)}{line('M3 21V8l4-2.3h5l8 8v5L16 21zM3 8h5l8 8v5')}{ac('M8 8l8 8')}</>,
  // A block hollowed to thin walls, open at the top.
  'cad-shell': <>{face('M3 8l9 5 9-5v7l-9 5-9-5z', TONE.right)}{face('M3 8l9 5v7l-9-5z', TONE.left)}<path d="M3 8l9-5 9 5-9 5zM5.5 8l6.5-3.5L18.5 8 12 11.5z" fillRule="evenodd" style={acTone} className="ac" />{face('M5.5 8L12 11.5 18.5 8 12 9.5z', TONE.left)}{line('M3 8v7l9 5 9-5V8M12 13v7')}{ghost('M12 4.5v5')}</>,
  'cad-draft': <>{face('M3 21L7 6h9l5 15z', 0, true)}{face('M7 6l4-3h7l-2 3z', TONE.top)}{face('M16 6l2-3 5 15-2 3z', TONE.right)}{line('M3 21L7 6h9l5 15zM16 6l2-3 5 15-2 3')}{ghost('M3 6v15')}{ac('M11.5 17V8')}{head([11.5, 12], [11.5, 8], 2.5)}</>,
  // Four arrows from a centre.
  'cad-move': <>{line('M12 3.5v17M3.5 12h17')}<g>{head([12, 8], [12, 2.5], 3.6, false)}{head([12, 16], [12, 21.5], 3.6, false)}{head([8, 12], [2.5, 12], 3.6, false)}{head([16, 12], [21.5, 12], 3.6, false)}</g><circle cx="12" cy="12" r="2.2" className="acf ac" /></>,
  // A turn about a centre.
  'cad-rotate': <>{ac('M19.2 9.5A7.5 7.5 0 1 0 19.5 13')}<g>{head([18, 6.8], [19.6, 10.2], 3.8)}</g><circle cx="12" cy="12" r="1.8" fill="currentColor" stroke="none" /></>,
  // A small square grown into a large one along the diagonal.
  'cad-scale': <>{face('M3.5 11.5h9v9h-9z', TONE.right)}{line('M3.5 11.5h9v9h-9z')}{ghost('M3.5 3.5h17v17')}{arrow([9, 15], [19.5, 4.5])}</>,
  // A block brought down onto another's top face.
  'cad-align': <>{block(0, 0, 0, 1, 1, 0.38, { accent: i => i === 2 })}<g transform="translate(0 -6.2)">{block(0.22, 0.22, 0.38, 0.78, 0.78, 0.8)}</g>{arrow([12, 0.9], [12, 4.6])}</>,
  // Three blocks evenly spaced between two fixed outer guides.
  'cad-distribute': <>{ac('M3.2 3.5v17M20.8 3.5v17')}{face('M5.4 7h2.8v10H5.4z', TONE.left)}{line('M5.4 7h2.8v10H5.4z')}{face('M10.4 5.5h3.2v13h-3.2z', 0, true)}{ac('M10.4 5.5h3.2v13h-3.2z')}{face('M15.8 7h2.8v10h-2.8z', TONE.right)}{line('M15.8 7h2.8v10h-2.8z')}</>,
  // A source point snapped along an arrow onto a target corner point.
  'cad-snap': <>{face('M3 13.5h6.5V20H3z', TONE.left)}{line('M3 13.5h6.5V20H3z')}{face('M14.5 4H21v6.5h-6.5z', TONE.right)}{line('M14.5 4H21v6.5h-6.5z')}<circle cx="9.5" cy="13.5" r="2.1" className="acf ac" /><circle cx="14.5" cy="10.5" r="2.1" fill="currentColor" stroke="none" />{ac('M9.5 13.5L14.5 10.5')}</>,
  // A hex head bolt: the head, the shank with cosmetic thread lines.
  'cad-fastener': <>{cylinder(0.5, 0.18, -0.95, 0.35, 0.18)}{prism([[0.12, 0.35], [0.88, 0.35], [0.88, 0.62], [0.12, 0.62]], 0.12, 0.88)}{ac('M10.6 15.4l2.8 1.4M10.6 17.6l2.8 1.4M10.6 19.8l2.8 1.4')}</>,
  // A block and its copy beside it.
  'cad-duplicate': <><g transform="translate(-2.5 -2) scale(.72)">{block(0, 0, 0, 1, 1, 1)}</g><g transform="translate(6 5) scale(.78)">{block(0, 0, 0, 1, 1, 1, { accent: () => true })}</g>{ghost('M11 8l3 3')}{head([11, 8], [14, 11], 2.2)}</>,
  // A shape and its mirror image across a plane.
  'cad-mirror': <>{ac('M12 2.5v19')}{face('M9.5 6.5v11h-6z', TONE.right)}{line('M9.5 6.5v11h-6z')}{ghost('M14.5 6.5v11h6z')}</>,
  // Copies in a row along an arrow.
  'cad-pattern-linear': <>{[3, 9.5, 16].map((x, k) => <rect key={x} x={x} y="5.5" width="5" height="5" rx="1" className={k === 0 ? 'ac' : undefined} style={k ? tone(0.2) : acTone} strokeOpacity={k ? 0.6 : 1} />)}
    {arrow([3, 16.5], [21.5, 16.5], false)}</>,
  // Copies round an axis.
  'cad-pattern-circular': <>{ghost('M12 4.5a7.5 7.5 0 1 1-.01 0')}<circle cx="12" cy="12" r="1.3" fill="currentColor" stroke="none" />
    {[0, 90, 180, 270].map((a, k) => { const r = a * Math.PI / 180, x = 12 + 7.5 * Math.sin(r), y = 12 - 7.5 * Math.cos(r); return <rect key={a} x={f1(x - 2.3)} y={f1(y - 2.3)} width="4.6" height="4.6" rx="1" className={k === 0 ? 'ac' : undefined} style={k ? tone(0.2) : acTone} strokeOpacity={k ? 0.6 : 1} />; })}</>,
  // A block cut in two by a plane between the halves.
  // (A block whose top is fine triangles on its near half and two coarse ones, in the accent, on the far half.)
  'cad-decimate': <>{face('M3 7l10-4 8 6-3 11-11 1z', TONE.right)}{face('M3 7l10-4-2 10-4 8z', TONE.left)}{face('M11 13l10-4-3 11z', 0, true)}{line('M3 7l10-4 8 6-3 11-11 1z')}{ac('M3 7l8 6 2-10M7 21l4-8 7 7M11 13l10-4')}</>,
  'cad-split': <>{face('M2 7l5-3 5 3-5 3z', TONE.top)}{face('M2 7l5 3v11l-5-3z', TONE.left)}{face('M7 10l5-3v11l-5 3z', 0, true)}{line('M2 7l5-3 5 3v11l-5 3-5-3zM7 10v11')}{face('M14 5l5-2 4 3-5 2z', TONE.top)}{face('M14 5l4 3v10l-4-3z', 0, true)}{face('M18 8l5-2v10l-5 2z', TONE.right)}{line('M14 5l5-2 4 3v10l-5 2-4-3zM18 8v10')}</>,
  // Two blocks overlapping, the overlap lit.
  'cad-interference': <><g transform="translate(-3.4 -1.6)">{block(0.05, 0.05, 0.1, 0.62, 0.62, 0.7)}</g><g transform="translate(3.4 1.6)">{block(0.05, 0.05, 0.1, 0.62, 0.62, 0.7)}</g>{face('M10.2 8.6l3.6 1.8v3.8l-3.6-1.8z', 0, true)}{ac('M10.2 8.6l3.6 1.8v3.8l-3.6-1.8z')}</>,
  // A rule with ticks.
  'cad-measure': <>{face('M2.8 15.6L15.6 2.8l5.6 5.6L8.4 21.2z', TONE.right)}{line('M2.8 15.6L15.6 2.8l5.6 5.6L8.4 21.2z')}{ac('M6.2 12.2l2.2 2.2M9 9.4l1.5 1.5M11.8 6.6l2.2 2.2M14.6 3.8l1.5 1.5')}</>,
  // A parts list: a sheet with its lines, their item marks in the accent (O147's BOM).
  'cad-bom': <>{face('M5 2.8h10.4l3.6 3.6v14.8H5z', TONE.right)}{line('M5 2.8h10.4l3.6 3.6v14.8H5z')}{line('M10.4 9.2h5.6M10.4 13h5.6M10.4 16.8h4')}{ac('M7.4 9.2h1.2M7.4 13h1.2M7.4 16.8h1.2')}</>,
  // A rebuild (O10): a block in a turning arrow, the arrow in the accent.
  'cad-rebuild': <><g transform="translate(0 1.2)">{block(0.22, 0.22, 0.05, 0.78, 0.78, 0.6)}</g>{ac('M20.2 11.4A8.2 8.2 0 1 1 17.8 5.8')}{ac('M18.4 2.6l-.4 3.4-3.4-.2')}</>,
  // Primitive solids.
  'cad-box': <>{block(0, 0, 0, 1, 1, 1)}</>,
  'cad-cylinder': <>{cylinder(0.5, 0.5, -0.05, 0.95)}</>,
  'cad-sphere': <><circle cx="12" cy="12" r="8.5" style={tone(TONE.right)} /><path d="M3.5 12a8.5 3.2 0 0 0 17 0" strokeOpacity={0.55} /><ellipse cx="9" cy="8.6" rx="2.6" ry="1.8" style={tone(0.3)} stroke="none" /><circle cx="12" cy="12" r="8.5" /></>,
  'cad-cone': <>{cylinder(0.5, 0.52, -0.08, 1.05, 0)}</>,
  'cad-gear': <><path d="M12 2.5l1.6 2.6 3-.6.6 3 2.6 1.6-1.4 2.9 1.4 2.9-2.6 1.6-.6 3-3-.6L12 21.5l-1.6-2.6-3 .6-.6-3-2.6-1.6 1.4-2.9-1.4-2.9 2.6-1.6.6-3 3 .6z" style={tone(TONE.right)} /><circle cx="12" cy="12" r="2.6" style={dark} /></>,
  // An O-ring (R12c.5): the ring's section as a torus seen across, its gland's groove in the accent colour.
  'cad-oring': <><ellipse cx="12" cy="13.2" rx="9" ry="6.7" style={tone(TONE.right)} /><ellipse cx="12" cy="11" rx="9" ry="6.7" style={acTone} className="ac" /><ellipse cx="12" cy="11" rx="5.8" ry="3.7" style={dark} />{line('M3 11v2.2a9 6.7 0 0 0 18 0V11')}</>,
  // A bearing (R12c.4): its outer and inner rings, the balls between in the accent colour.
  'cad-bearing': <><circle cx="12" cy="12" r="9.5" style={tone(TONE.right)} /><circle cx="12" cy="12" r="4" style={dark} />{[0,1,2,3].map(k=><circle key={k} cx={12+6.5*Math.cos(k*Math.PI/2)} cy={12+6.5*Math.sin(k*Math.PI/2)} r="2.2" className="acf" stroke="none" />)}{line('M8 3.4A9.5 9.5 0 0 1 20.6 8M20.6 16A9.5 9.5 0 0 1 16 20.6M8 20.6A9.5 9.5 0 0 1 3.4 16M3.4 8A9.5 9.5 0 0 1 8 3.4')}</>,
  // A key (R12c.3b): a round-ended block, its top in the accent colour.
  'cad-key': <><path d="M7 9h10a3 3 0 0 1 0 6H7a3 3 0 0 1 0-6z" style={tone(TONE.right)} />{ac('M7 9h10')}</>,
  // A shaft (R12c.3a): three steps side by side, the middle one larger, its keyseat in the accent colour.
  'cad-shaft': <><path d="M2.5 9.5h6v-2h7v2h6v5h-6v2h-7v-2h-6z" style={tone(TONE.right)} />{ac('M10.2 7.5h3.6')}<path d="M8.5 7.5v9M15.5 7.5v9" strokeOpacity={0.55} /></>,
  // A fit (R12c.2): a shaft in its bore, the gap between them in the accent colour.
  'cad-fit': <>{face('M3 8l7-4 7 4v10l-7 4-7-4z', TONE.right)}{face('M3 8l7 4v10l-7-4z', TONE.left)}<ellipse cx="10" cy="8" rx="6.8" ry="3.5" style={dark} />{face('M10 5l7-3 5 3v10l-7 4-5-3z', TONE.top)}{face('M10 5l5 3 7-3v10l-7 4-5-3z', 0, true)}{line('M10 5l7-3 5 3v10l-7 4-5-3zM15 8v11')}{ac('M3.5 8c1 5 12 5 13 0')}</>,
  // A gusset (FRk1): an L of two members, the clipped plate in its corner in the accent colour.
  'cad-gusset': <><path d="M3 3h4v14h14v4H3z" style={tone(TONE.right)} /><path d="M7 9.5v7.5h7.5z" style={dark} />{ac('M7 9.5v7.5h7.5z')}</>,
  // An end cap (FRk1): a tube seen along its end, the cap over it in the accent colour.
  'cad-end-cap': <><path d="M4 9h11v10H4z" style={tone(TONE.right)} /><path d="M6.5 11.5h6v5h-6z" style={dark} /><path d="M15 7.5h2.5v13H15z" style={tone(TONE.top)} />{ac('M15 7.5h2.5v13H15z')}</>,
  // A fillet weld bead (FRk2): a triangular fillet sitting along the corner of two perpendicular members.
  'cad-weld-bead': <><path d="M3 3h5v13h13v5H3z" style={tone(TONE.right)} /><path d="M8 10.5L13.5 16H8z" style={acTone} className="ac" />{ac('M8 10.5L13.5 16')}</>,
  // A connector opening (R12c.7): a panel with a stadium opening, the opening in the accent colour.
  'cad-connector': <><path d="M3 5h18v14H3z" style={tone(TONE.right)} /><path d="M8.5 10.5h7a1.5 1.5 0 0 1 0 3h-7a1.5 1.5 0 0 1 0-3z" style={dark} />{ac('M8.5 10.5h7a1.5 1.5 0 0 1 0 3h-7a1.5 1.5 0 0 1 0-3z')}</>,
  // A sprocket (R12c.6b): its teeth round the seats, the bore; the seats' circle in the accent colour.
  'cad-sprocket': <><path d="M18.96 10.15L21.35 11.06L21.35 12.94L18.96 13.85L18.95 13.88L20.57 15.86L19.63 17.49L17.10 17.08L17.08 17.10L17.49 19.63L15.86 20.57L13.88 18.95L13.85 18.96L12.94 21.35L11.06 21.35L10.15 18.96L10.12 18.95L8.14 20.57L6.51 19.63L6.92 17.10L6.90 17.08L4.37 17.49L3.43 15.86L5.05 13.88L5.04 13.85L2.65 12.94L2.65 11.06L5.04 10.15L5.05 10.12L3.43 8.14L4.37 6.51L6.90 6.92L6.92 6.90L6.51 4.37L8.14 3.43L10.12 5.05L10.15 5.04L11.06 2.65L12.94 2.65L13.85 5.04L13.88 5.05L15.86 3.43L17.49 4.37L17.08 6.90L17.10 6.92L19.63 6.51L20.57 8.14L18.95 10.12Z" style={tone(TONE.right)} /><circle cx="12" cy="12" r="2.4" style={dark} />{ac('M12 4.8a7.2 7.2 0 1 1 -0.01 0')}</>,
  // A pulley (R12c.6b): a V-grooved wheel seen across, the groove in the accent colour.
  'cad-pulley': <><path d="M6 3h12v6l-3 3 3 3v6H6v-6l3-3-3-3z" style={tone(TONE.right)} />{ac('M9 12h6')}<path d="M12 3v18" strokeOpacity={0.4} /></>,
  // A belt drive (R12c.6b): two wheels and the belt round them in the accent colour.
  'cad-belt': <><circle cx="7" cy="12" r="3.4" style={tone(TONE.right)} /><circle cx="18" cy="12" r="2.2" style={tone(TONE.right)} />{ac('M7 7.2L18 8.4a3.6 3.6 0 0 1 0 7.2L7 16.8a4.8 4.8 0 0 1 0-9.6z')}</>,
  // A coupling (R12c.6b): a sleeve joining two shaft ends, the sleeve in the accent colour.
  'cad-coupling': <><path d="M2.5 10h6v4h-6zM15.5 10h6v4h-6z" style={tone(TONE.top)} /><path d="M8.5 7h7v10h-7z" style={tone(TONE.right)} />{ac('M8.5 7h7v10h-7z')}</>,
  // A disc cam (R12c.6a): its lobed profile round a bore, the roller follower on top and its stem in the accent colour.
  'cad-cam': <><path d="M17.76 15.5L17.56 16.23L17.33 16.93L17.08 17.6L16.76 18.25L16.36 18.85L15.89 19.39L15.35 19.86L14.75 20.26L14.1 20.58L13.42 20.81L12.72 20.95L12 21L11.28 20.95L10.58 20.81L9.9 20.58L9.25 20.26L8.65 19.86L8.11 19.39L7.64 18.85L7.24 18.25L6.92 17.6L6.69 16.92L6.55 16.22L6.5 15.5L6.55 14.78L6.69 14.08L6.91 13.39L7.18 12.72L7.48 12.03L7.83 11.33L8.27 10.63L8.8 9.95L9.44 9.31L10.19 8.76L11.06 8.33L12 8.06L12.99 7.97L13.99 8.08L14.95 8.39L15.82 8.89L16.57 9.55L17.17 10.33L17.6 11.2L17.88 12.1L18.01 13.01L18.01 13.89L17.92 14.72Z" style={tone(TONE.right)} /><circle cx="12" cy="15.5" r="1.6" style={dark} /><circle cx="12" cy="6.25" r="1.8" style={tone(TONE.top)} />{ac('M12 4.45V1.5')}</>,
  // A compression spring (R12c.1a): its coil between the ground plates.
  'cad-spring': <>{ghost(SPRING.back)}{line(SPRING.front)}{ac('M4 4.2h16M4 20.4h16')}</>,
  // A rack: a bar with trapezoid teeth along its top.
  'cad-rack': <><path d="M2.5 19.5v-6h1.4l1.2-3.4h2l1.2 3.4h1.4l1.2-3.4h2l1.2 3.4h1.4l1.2-3.4h2l1.2 3.4h.5v6z" style={tone(TONE.right)} /></>,
  'cad-subd': <><ellipse cx="12" cy="12.5" rx="9.5" ry="5.5" style={tone(TONE.right)} /><ellipse cx="12" cy="11.6" rx="4.2" ry="2.1" style={dark} />{ac('M12 7v3.5M12 13.7v4.3M2.5 12.5h5.3M16.2 12.5h5.3')}</>,
  'cad-torus': <><ellipse cx="12" cy="12.5" rx="9.5" ry="5.5" style={tone(TONE.right)} /><ellipse cx="12" cy="11.6" rx="4.2" ry="2.1" style={dark} />
    <path d="M7.8 11.6a4.2 2.1 0 0 0 8.4 0" strokeOpacity={0.6} /><ellipse cx="12" cy="12.5" rx="9.5" ry="5.5" /></>,
  'cad-tube': <>{cylinder(0.5, 0.5, -0.05, 0.95, 0.5, { bore: 0.27 })}</>,
  'cad-wedge': <>{prism([[0, 0], [1, 0], [0, 1]])}</>,
  // Sheet metal (R12.1): a thin plate, its top the sheet; an L of sheet, its bend in the accent colour.
  'cad-sheet-plate': <>{prism([[0, 0.3], [1, 0.3], [1, 0.44], [0, 0.44]], 0, 1, { accent: i => i === 2 })}</>,
  // A plate with a flange bent up from its edge, the flange in the accent colour.
  'cad-sheet-flange': <>{(() => {
    const t = 0.12, r = 0.14, c: XY = [1 - t - r, t + r];
    const pts: XY[] = [[0, 0], ...arc(c, r + t, 270, 360, 6), [1, 0.95], [1 - t, 0.95], ...arc(c, r, 0, -90, 6), [0, t]];
    return prism(pts, 0, 1, { accent: i => i >= 1 && i < 10 });
  })()}</>,
  // Solid plate converted into a sheet-metal base with accent top skin and conversion chevron.
  'cad-sheet-convert': <>{prism([[0, 0.2], [1, 0.2], [1, 0.38], [0, 0.38]], 0, 1)}{face(isoPath([[0.08, 0.1, 0.38], [0.92, 0.1, 0.38], [0.92, 0.9, 0.38], [0.08, 0.9, 0.38]]), 0, true)}{ac('M14.5 6.5l3 2.5-3 2.5M17.5 9H11a2 2 0 0 0-2 2v1')}</>,
  // A plate with a 180° folded safety hem curled back over its edge in the accent colour.
  'cad-sheet-hem': <>{(() => {
    const t = 0.12, r = 0.13, c: XY = [0.76, t + r];
    const pts: XY[] = [[0, 0], ...arc(c, r + t, 270, 450, 8), [0.34, t + 2 * r + t], [0.34, t + 2 * r], ...arc(c, r, 90, -90, 8), [0, t]];
    return prism(pts, 0, 1, { accent: i => i >= 1 && i < 13 });
  })()}</>,
  // A plate with a two-bend Z-step offset jog in the accent colour.
  'cad-sheet-jog': <>{(() => {
    const pts: XY[] = [[0, 0.1], [0.46, 0.1], [0.46, 0.62], [1, 0.62], [1, 0.76], [0.32, 0.76], [0.32, 0.24], [0, 0.24]];
    return prism(pts, 0, 1, { accent: i => i >= 1 && i <= 5 });
  })()}</>,
  // Interior plate bend: flat fixed half folded up cleanly at an interior bend line.
  'cad-sheet-bend': <>{(() => {
    const pts: XY[] = [[0, 0.12], [0.56, 0.12], [0.96, 0.78], [0.84, 0.86], [0.48, 0.26], [0, 0.26]];
    return prism(pts, 0, 1, { accent: i => i >= 1 && i <= 3 });
  })()}</>,
  // Swept path flange along connected line and tangent arc edges.
  'cad-sheet-path-flange': <>{face(isoPath([[0.05, 0.1, 0.15], [0.65, 0.1, 0.15], [0.95, 0.45, 0.15], [0.95, 0.95, 0.15], [0.15, 0.95, 0.15]]), TONE.top)}{line(isoPath([[0.05, 0.1, 0.15], [0.65, 0.1, 0.15], [0.95, 0.45, 0.15], [0.95, 0.95, 0.15], [0.15, 0.95, 0.15]]))}{face(isoPath([[0.65, 0.1, 0.15], [0.95, 0.45, 0.15], [0.95, 0.45, 0.72], [0.65, 0.1, 0.72]]), 0, true)}{face(isoPath([[0.95, 0.45, 0.15], [0.95, 0.95, 0.15], [0.95, 0.95, 0.72], [0.95, 0.45, 0.72]]), 0, true)}{ac(isoPath([[0.65, 0.1, 0.15], [0.65, 0.1, 0.72], [0.95, 0.45, 0.72], [0.95, 0.95, 0.72], [0.95, 0.95, 0.15]], false))}</>,
  // Stamped stiffening gusset pressed diagonally across a sheet-metal bend.
  'cad-sheet-gusset': <>{prism([[0, 0.14], [0.84, 0.14], [0.84, 0.94], [0.7, 0.94], [0.7, 0.28], [0, 0.28]], 0, 1)}{face(isoPath([[0.22, 0.34, 0.28], [0.7, 0.34, 0.28], [0.7, 0.34, 0.72]]), 0, true)}{face(isoPath([[0.22, 0.34, 0.28], [0.7, 0.34, 0.72], [0.7, 0.66, 0.72], [0.22, 0.66, 0.28]]), 0, true)}{ac(isoPath([[0.22, 0.34, 0.28], [0.7, 0.34, 0.72], [0.7, 0.66, 0.72], [0.22, 0.66, 0.28]], true))}</>,
  // Sheet metal lofted flange: square-to-round faceted press-brake transition hopper.
  'cad-sheet-lofted-flange': <>{face('M3.5 16.5L12 20.5L20.5 16.5L16.5 7.5C15 9 9 9 7.5 7.5Z', 0, true)}{line('M3.5 16.5L7.5 7.5M20.5 16.5L16.5 7.5M12 20.5L12 9.2M3.5 16.5L12 20.5L20.5 16.5')}{ac('M7.5 7.5C9 5.6 15 5.6 16.5 7.5C15 9.2 9 9.2 7.5 7.5Z')}{line('M8 14L10 9M16 14L14 9')}</>,
  // Formed stiffening bead raised on a sheet metal plate.
  'cad-sheet-bead': <>{prism([[0, 0.2], [1, 0.2], [1, 0.34], [0, 0.34]], 0, 1)}{face(isoPath([[0.22, 0.36, 0.34], [0.78, 0.36, 0.34], [0.78, 0.64, 0.34], [0.22, 0.64, 0.34]]), TONE.right)}{face(isoPath([[0.28, 0.42, 0.56], [0.72, 0.42, 0.56], [0.72, 0.58, 0.56], [0.28, 0.58, 0.56]]), 0, true)}{ac(isoPath([[0.22, 0.36, 0.34], [0.28, 0.42, 0.56], [0.72, 0.42, 0.56], [0.78, 0.36, 0.34], [0.78, 0.64, 0.34], [0.72, 0.58, 0.56], [0.72, 0.42, 0.56]], false))}</>,
  'cad-sheet-louver': <>{face('M3 6h18v12H3z', TONE.right)}{line('M3 6h18v12H3z')}{ac('M6 9.5h12l-1.5 2.5h-9zM6 14h12l-1.5 2.5h-9z')}</>,
  // Sheet bridge lance: a raised U-bridge cable-tie loop punched out of a sheet face with a through tunnel.
  // Sheet extruded hole (burring collar): a drawn cylindrical flanged collar rising from a sheet face with a through bore.
  'cad-sheet-extruded-hole': <>{face('M3 15l4-3.5h10l4 3.5-4 4H7z', TONE.right)}{line('M3 15l4-3.5h10l4 3.5-4 4H7z')}{face('M8.5 13V7.5C8.5 6.4 10.1 5.5 12 5.5S15.5 6.4 15.5 7.5V13C15.5 14.1 13.9 15 12 15S8.5 14.1 8.5 13Z', 0, true)}{ac('M8.5 7.5C8.5 6.4 10.1 5.5 12 5.5S15.5 6.4 15.5 7.5C15.5 8.6 13.9 9.5 12 9.5S8.5 8.6 8.5 7.5ZM8.5 7.5V13M15.5 7.5V13')}{line('M10.4 7.5a1.6 0.8 0 1 0 3.2 0a1.6 0.8 0 1 0 -3.2 0')}</>,
  'cad-sheet-bridge-lance': <>{face('M3 13.5l4-3h10l4 3-4 4.5H7z', TONE.right)}{line('M3 13.5l4-3h10l4 3-4 4.5H7z')}{face('M6.5 14l2.2-5.5h6.6l2.2 5.5H15l-1.2-3H10.2L9 14z', 0, true)}{ac('M6.5 14l2.2-5.5h6.6l2.2 5.5M9 14l1.2-3h3.6l1.2 3')}</>,
  // Sheet knockout: flat plate with concentric broken conduit knockout arcs leaving micro-tabs.
  'cad-sheet-knockout': <>{face('M3.5 5.5h17v13h-17z', TONE.top)}{line('M3.5 5.5h17v13h-17z')}{ac('M8.5 8.8a4.8 4.8 0 0 1 7 0M15.5 15.2a4.8 4.8 0 0 1-7 0')}{line('M10 10.2a2.6 2.6 0 0 0 0 3.6M14 10.2a2.6 2.6 0 0 1 0 3.6')}</>,
  // Sheet card guide: twin parallel raised stamped bridge rails flanking a PCB slide channel.
  'cad-sheet-card-guide': <>{block(0, 0, 0, 1, 1, 0.22)}{block(0.14, 0.16, 0.22, 0.86, 0.36, 0.62, { accent: i => i === 2 })}{block(0.14, 0.64, 0.22, 0.86, 0.84, 0.62, { accent: i => i === 2 })}</>,
  // Half-shear: flat sheet metal plate with a raised circular registration dowel partially sheared out of the top skin.
  'cad-sheet-half-shear': <>{block(0, 0, 0, 1, 1, 0.24)}<path d="M8.4 10.6 L8.4 7.7 A3.6 2 0 0 0 15.6 7.7 L15.6 10.6 A3.6 2 0 0 1 8.4 10.6 Z" fill="currentColor" fillOpacity={TONE.left} stroke="currentColor" strokeWidth={1.25} strokeLinejoin="round" /><ellipse cx="12" cy="7.7" rx="3.6" ry="2" fill="currentColor" fillOpacity={TONE.top} stroke="var(--accent)" strokeWidth={1.35} /><ellipse cx="12" cy="14.5" rx="3.2" ry="1.6" fill="none" stroke="var(--accent)" strokeWidth={1.05} strokeDasharray="1.8 1.5" /></>,
  // Lance tab: flat sheet plate with a punched 3-sided U-cut relief opening and single-hinged 90° bent retaining tab.
  'cad-sheet-lance-tab': <>{block(0, 0, 0, 1, 1, 0.22)}{face(isoPath([[0.32, 0.26, 0.22], [0.8, 0.26, 0.22], [0.8, 0.74, 0.22], [0.32, 0.74, 0.22]]), 0, true)}{block(0.24, 0.26, 0.22, 0.36, 0.74, 0.84, { accent: i => i === 2 })}{ac(isoPath([[0.36, 0.26, 0.22], [0.8, 0.26, 0.22], [0.8, 0.74, 0.22], [0.36, 0.74, 0.22]]))}</>,
  // Sheet flat cut (Unfold -> Cut across bend -> Refold): bent L-sheet with an amber opening spanning right across the bend line.
  'cad-sheet-flat-cut': <>{block(0, 0.1, 0, 0.56, 0.9, 0.18)}{block(0.46, 0.1, 0, 0.62, 0.9, 0.86)}{ac(isoPath([[0.28, 0.32, 0.18], [0.46, 0.32, 0.18], [0.46, 0.32, 0.56], [0.46, 0.68, 0.56], [0.46, 0.68, 0.18], [0.28, 0.68, 0.18]]))}</>,
  // Stamped sheet-metal dimple / emboss frustum raised on a sheet plate.
  'cad-sheet-dimple': <>{prism([[0, 0.2], [1, 0.2], [1, 0.34], [0, 0.34]], 0, 1)}{face(isoPath([[0.22, 0.34, 0.34], [0.78, 0.34, 0.34], [0.78, 0.72, 0.34], [0.22, 0.72, 0.34]]), TONE.right)}{face(isoPath([[0.32, 0.42, 0.64], [0.68, 0.42, 0.64], [0.68, 0.64, 0.64], [0.32, 0.64, 0.64]]), 0, true)}{ac(isoPath([[0.22, 0.34, 0.34], [0.32, 0.42, 0.64], [0.68, 0.42, 0.64], [0.78, 0.34, 0.34], [0.78, 0.72, 0.34], [0.68, 0.64, 0.64], [0.32, 0.64, 0.64], [0.22, 0.72, 0.34]], true))}</>,
  // Sketch-bounded perforation pattern punched through a sheet metal face.
  'cad-sheet-perforate': <>{prism([[0, 0.2], [1, 0.2], [1, 0.34], [0, 0.34]], 0, 1)}{ac(isoPath([[0.16, 0.2, 0.34], [0.84, 0.2, 0.34], [0.84, 0.8, 0.34], [0.16, 0.8, 0.34]], true))}{face(isoPath([[0.26, 0.32, 0.34], [0.42, 0.32, 0.34], [0.42, 0.46, 0.34], [0.26, 0.46, 0.34]]), 0, true)}{face(isoPath([[0.58, 0.32, 0.34], [0.74, 0.32, 0.34], [0.74, 0.46, 0.34], [0.58, 0.46, 0.34]]), 0, true)}{face(isoPath([[0.26, 0.56, 0.34], [0.42, 0.56, 0.34], [0.42, 0.7, 0.34], [0.26, 0.7, 0.34]]), 0, true)}{face(isoPath([[0.58, 0.56, 0.34], [0.74, 0.56, 0.34], [0.74, 0.7, 0.34], [0.58, 0.7, 0.34]]), 0, true)}</>,
  // A plate with its corner cut away in the accent colour.
  'cad-sheet-corner': <>{prism([[0, 0.3], [0.62, 0.3], [0.62, 0.44], [0, 0.44]], 0, 1)}{prism([[0.62, 0.3], [1, 0.3], [1, 0.44], [0.62, 0.44]], 0.38, 1)}{face(isoPath([[0.62, 0, 0.44], [1, 0, 0.44], [1, 0.38, 0.44], [0.62, 0.38, 0.44]]), 0, true)}</>,
  // Tab & Slot joinery: base plate with two accent slots and mating vertical wall with tabs above.
  'cad-tab-slot': <>{prism([[0, 0], [1, 0], [1, 0.16], [0, 0.16]], 0, 1)}{face(isoPath([[0.22, 0.42, 0.16], [0.42, 0.42, 0.16], [0.42, 0.56, 0.16], [0.22, 0.56, 0.16]]), 0, true)}{face(isoPath([[0.62, 0.42, 0.16], [0.82, 0.42, 0.16], [0.82, 0.56, 0.16], [0.62, 0.56, 0.16]]), 0, true)}{prism([[0.12, 0.42], [0.92, 0.42], [0.92, 0.92], [0.12, 0.92]], 0.42, 0.56, { accent: i => i === 0 })}</>,
  // Interlocking box/finger joint between two orthogonal plates.
  'cad-finger-joint': <>{prism([[0, 0], [0.8, 0], [0.8, 0.16], [0, 0.16]], 0, 0.34)}{prism([[0, 0], [0.8, 0], [0.8, 0.16], [0, 0.16]], 0.66, 1)}{prism([[0.58, 0], [0.76, 0], [0.76, 0.78], [0.58, 0.78]], 0.34, 0.66, { accent: () => true, capAccent: true })}{line(isoPath([[0.58, 0.34, 0.16], [0.76, 0.34, 0.16], [0.76, 0.66, 0.16], [0.58, 0.66, 0.16]]))}</>,
  // CNC Dogbone circular corner relief on a concave pocket corner.
  'cad-dogbone': <><path d="M3 4h18v16H3z" style={tone(TONE.right)} /><path d="M10 9.5A2.2 2.2 0 1 1 7.5 12V20h11V9.5z" style={dark} /><path d="M10 9.5A2.2 2.2 0 1 1 7.5 12" className="ac" /><path d="M10 9.5h8.5V20M7.5 12v8" /></>,
  'cad-sheet-profile': <>{(() => {
    const t = 0.14, r = 0.16, c: XY = [t + r, t + r];
    const pts: XY[] = [[1, 0], [1, t], ...arc(c, r, 270, 180, 6), [t, 1], [0, 1], ...arc(c, r + t, 180, 270, 6)];
    return prism(pts, 0, 1, { accent: i => i >= 2 && i < 8 });
  })()}</>,
  // A structural member (FR1): an angle's length, its section's cap in the accent colour.
  'cad-frame-member': <>{prism([[0, 0], [0.62, 0], [0.62, 0.16], [0.16, 0.16], [0.16, 0.62], [0, 0.62]], 0, 1, { capAccent: true })}</>,
  // A frame (FR2): a table's top rail on two legs, the members' caps in the accent colour.
  'cad-frame': <>{prism([[0, 0], [0.16, 0], [0.16, 0.84], [0.84, 0.84], [0.84, 0], [1, 0], [1, 1], [0, 1]], 0.2, 0.8, { capAccent: true })}</>,
  'cad-prism': <>{face('M3 18L10 4l6 14z', 0, true)}{face('M10 4l5-2 7 14-6 2z', TONE.right)}{face('M3 18l6 4 13-6-6 2z', TONE.left)}{line('M3 18L10 4l5-2 7 14-13 6zM10 4l6 14 6-2M3 18h13')}</>,
  'cad-coil': <>{line('M6 6.5C6 4.8 18 4.8 18 6.5C18 8.2 6 8.2 6 10.5C6 12.2 18 12.2 18 14C18 15.8 6 15.8 6 18C6 19.6 18 19.6 18 18')}{ac('M6 10.5C6 8.8 18 8.8 18 10.5M6 14.5C6 12.8 18 12.8 18 14.5')}</>,
  'cad-capsule': <>{face('M7 8a5 5 0 0 1 10 0v8a5 5 0 0 1-10 0z', TONE.right)}{line('M7 8a5 5 0 0 1 10 0v8a5 5 0 0 1-10 0z')}{ac('M7 8c1.5 1.3 8.5 1.3 10 0M7 16c1.5 1.3 8.5 1.3 10 0')}</>,
  'cad-web': <>{face('M3 6l9-3 9 3v12l-9 3-9-3z', TONE.right)}{line('M3 6l9 3 9-3M12 9v12M3 6l9-3 9 3v12l-9 3-9-3z')}{ac('M6 10.5l12 4M6 14.5l12-4M9 8v9M15 8v9')}</>,
  'cad-ellipsoid': <><ellipse cx="12" cy="12" rx="9.5" ry="6" style={tone(TONE.right)} /><ellipse cx="12" cy="12" rx="9.5" ry="2.2" className="ac" /><ellipse cx="12" cy="12" rx="3.4" ry="6" strokeOpacity={0.55} /></>,
  'cad-internal-gear': (() => {
    const bore: XY[] = [];
    for (let k = 0; k < 8; k++) for (const [offset, radius] of [[-.22, 8], [-.14, 5.8], [.14, 5.8], [.22, 8]]) { const a = k * Math.PI / 4 + offset; bore.push([12 + radius * Math.cos(a), 12 + radius * Math.sin(a)]); }
    return <><circle cx="12" cy="12" r="10" style={tone(TONE.right)} /><path d={d(bore)} style={dark} className="ac" /></>;
  })(),
  // A toothed cone: wide heel below, narrow hub above.
  'cad-bevel-gear': <><ellipse cx="12" cy="6" rx="3.2" ry="1.7" style={tone(TONE.top)} /><path d="M8.8 6L3 17q9 6 18 0L15.2 6" style={tone(TONE.right)} /><path d="M3 17l1 3 2.4-.5 1.7 2 2.5-1 2.4 1 2.4-1 2.5.4L21 17" className="ac" /><path d="M9 9L6 17M12 9v10M15 9l3 8" strokeOpacity={0.55} /></>,
  // A threaded worm above its crossed wheel.
  'cad-worm-pair': <><path d="M2.5 3.5h19v5h-19z" style={tone(TONE.right)} /><path d="M5 8.5l3-5m1 5 3-5m1 5 3-5m1 5 3-5" className="ac" /><path d="M7 12l2-1 2 1 2-1 2 1 2-.3 1 2 2 1-1 2 .3 2-2 1-1 2-2-1-2 .3-1-2-2-1 1-2z" style={tone(TONE.right)} /><circle cx="13.2" cy="16" r="2.3" style={dark} /><path d="M13.2 13.7V10" className="ac" /></>,
  // Two separate toothed wheels engaging on a diagonal.
  'cad-gear-mesh': <><path d="M6 2.5h3l.6 2 2 .6 1.5 2.6-1.4 1.5.3 2.1-2.6 1.5L7.5 12 5 13l-2-2 .8-2.2L2.5 7l1.5-2.5L6 4z" style={tone(TONE.right)} /><circle cx="7.7" cy="7.7" r="1.6" style={dark} /><path d="M15.4 11l2.6.7.6 2 2 .7.8 2.6-1.5 1.6-.2 2.1-2.7.8-1.5-1.4-2.1.3-1.8-2.1.7-2-1-1.9 1.9-2z" style={acTone} className="ac" /><circle cx="16.6" cy="16.8" r="1.6" style={dark} /></>,
  // A hub with the rectangular key slot cut into its bore.
  'cad-keyway': <>{face('M5 5l13-2 4 7-3 10-13 2-4-7z', TONE.right)}<ellipse cx="10" cy="13" rx="7" ry="8" style={tone(TONE.top)} /><path d="M8 6h4v4a4 4.8 0 1 1-4 0z" style={dark} className="ac" />{face('M8 6l10-2 4 3-10 3V6z', 0, true)}{line('M8 6h4v4')}</>,
  // An open circlip with two plier holes.
  'cad-retaining-ring': <><path d="M6 4a10 10 0 1 0 12 0l-2.6 5a4.5 4.5 0 1 1-6.8 0z" style={acTone} className="ac" /><circle cx="6.5" cy="6.4" r="1.5" style={dark} /><circle cx="17.5" cy="6.4" r="1.5" style={dark} /></>,
  // A long dowel, with its circular end and chamfer visible.
  'cad-pin': <><path d="M5 17L15.5 3.5q3.5-1 4.5 3L9.5 20q-3.5 1-4.5-3z" style={tone(TONE.right)} /><ellipse cx="7.3" cy="18.5" rx="2.6" ry="1.6" transform="rotate(38 7.3 18.5)" style={tone(TONE.top)} /><path d="M15 4.2l4.4 3" className="ac" /></>,
  // An elbow pipe with open annular ends; the sweep icon retains its section/path view.
  'cad-pipe': <><path d="M3 19V12a9 9 0 0 1 9-9h7v6h-7a3 3 0 0 0-3 3v7" style={tone(TONE.right)} /><ellipse cx="6" cy="19" rx="3" ry="1.8" style={tone(TONE.top)} /><ellipse cx="6" cy="19" rx="1.3" ry=".8" style={dark} /><ellipse cx="19" cy="6" rx="1.8" ry="3" style={tone(TONE.top)} /><ellipse cx="19" cy="6" rx=".8" ry="1.3" style={dark} /><path d="M6 13a7 7 0 0 1 7-7" className="ac" /></>,
  // An existing face displaced outwards, with its former plane still visible.
  'cad-offset-face': <>{block(0.05, 0.05, 0, 0.8, 0.8, 0.65)}{ghost(isoPath([[0.8, 0.05, 0], [0.8, 0.8, 0], [0.8, 0.8, 0.65], [0.8, 0.05, 0.65]]))}{face('M18 8l4-2v9l-4 2z', 0, true)}{ac('M18 8l4-2v9l-4 2z')}{arrow([15.5, 11], [20.5, 8.5])}</>,
  // A closed print body with an exposed cavity and a small drain below.
  'cad-hollow': <>{face('M3 7l9-5 9 5v11l-9 5-9-5z', TONE.right)}{face('M3 7l9 5v11l-9-5z', TONE.left)}{face('M3 7l9-5 9 5-9 5z', TONE.top)}<path d="M8 9.8l4 2.2 7-3.8v8.5l-7 4-4-2.2z" style={dark} />{ac('M8 9.8v8.7l4 2.2 7-4V8.2')}{line('M3 7l9-5 9 5v11l-9 5-9-5z')}<ellipse cx="6" cy="16.2" rx="1.2" ry="1.8" style={dark} className="ac" /></>,
  // An open frame filled with crossing struts, rather than a hollow wall.
  'cad-lattice': <><path d="M3 5h18v15H3z" style={tone(TONE.left)} /><path d="M3 10l5-5 10 15 3-5M3 15L13 5l8 10M3 20L18 5M8 20L21 7" className="ac" /><path d="M3 5h18v15H3z" /></>,
  // Two keyed pieces on a printer bed, rather than a single cutting plane.
  'cad-split-bed': <><path d="M2 18l10-4 10 4-10 4z" style={tone(TONE.left)} /><path d="M3 7h7v4h2v3h-2v3H3z" style={tone(TONE.right)} /><path d="M14 7h7v10h-7v-3h2v-3h-2z" style={tone(TONE.top)} /><path d="M10 11h2v3h-2M14 11h2v3h-2" className="ac" /></>,
  // A shaft and its mating bore, separated along their common axis.
  'cad-fit-pair': <><path d="M2 9h8v6H2z" style={tone(TONE.right)} /><ellipse cx="10" cy="12" rx="1.7" ry="3" style={tone(TONE.top)} /><ellipse cx="18.5" cy="12" rx="3.5" ry="7" style={tone(TONE.right)} /><ellipse cx="18.5" cy="12" rx="1.4" ry="3" style={dark} /><path d="M11.5 5h5m-2-2 2 2-2 2" className="ac" /></>,
  // Rounded SubD forms retain visible quad loops, distinct from analytic primitives.
  'cad-subd-box': <><path d="M8 3h8q5 1 5 6v6q0 5-5 6H8q-5-1-5-6V9q0-5 5-6z" style={tone(TONE.right)} /><path d="M8 3q-3 9 0 18M16 3q3 9 0 18M3 8q9 3 18 0M3 16q9-3 18 0" strokeOpacity={0.55} /><path d="M8 8h8v8H8z" className="ac" /></>,
  'cad-subd-tube': <><path d="M4 6v12a8 3.5 0 0 0 16 0V6" style={tone(TONE.right)} /><ellipse cx="12" cy="6" rx="8" ry="3.5" style={tone(TONE.top)} /><ellipse cx="12" cy="6" rx="4.5" ry="1.7" style={dark} /><path d="M4 12a8 3.5 0 0 0 16 0M8 9v12M16 9v12" className="ac" /></>,
  'cad-subd-plane': <>{face('M3 13.5L12 8.5L21 13.5L12 18.5z', TONE.top)}{line('M3 13.5L12 8.5L21 13.5L12 18.5z')}{ac('M7.5 11L16.5 16M16.5 11L7.5 16')}</>,
  'cad-subd-cone': <>{face('M12 4L4.5 17.5a7.5 2.5 0 0 0 15 0z', TONE.right)}{line('M12 4L4.5 17.5a7.5 2.5 0 0 0 15 0z')}{ac('M8.2 10.8a3.8 1.2 0 0 0 7.6 0M12 4v16')}</>,
  'cad-subd-torus': <><ellipse cx="12" cy="12" rx="9.5" ry="7" style={tone(TONE.right)} /><ellipse cx="12" cy="12" rx="4" ry="2.6" style={dark} /><path d="M2.5 12h5.5m8 0h5.5M12 5v4.4m0 5.2V19M5.3 7.1l3.9 3.1m5.6 3.6 3.9 3.1M18.7 7.1l-3.9 3.1m-5.6 3.6-3.9 3.1" className="ac" /></>,
  // A control cage: wire edges and selected vertices, without a shaded body.
  'cad-subd-edit': <>{ghost('M5 7l9-4 6 5v9l-9 4-6-5zM5 7l6 5 9-4M11 12v9M14 3v9l6 5M5 16l9-4')}{ac('M5 7l6 5 9-4M11 12v9')}{dots([[5, 7], [11, 12], [20, 8], [11, 21]])}</>,
  // A mounting plate: a pilot bore surrounded by a four-bolt pattern.
  'cad-mount': <><rect x="3" y="3" width="18" height="18" rx="2" style={tone(TONE.right)} /><circle cx="12" cy="12" r="4" style={dark} />{[[6.5, 6.5], [17.5, 6.5], [6.5, 17.5], [17.5, 17.5]].map(([x, y]) => <circle key={`${x},${y}`} cx={x} cy={y} r="1.3" className="ac" />)}</>,
  // Sketch tools: flat drawings with their defining points (the points you click) in the accent colour.
  'cad-sk-rect': <>{face('M4.5 7h15v10h-15z', 0.12)}{line('M4.5 7h15v10h-15z')}{dots([[4.5, 7], [19.5, 17]])}</>,
  'cad-sk-circle': <><circle cx="12" cy="12" r="7.5" style={tone(0.12)} /><circle cx="12" cy="12" r="7.5" />{ghost('M12 12l5.3-5.3')}{dots([[12, 12], [17.3, 6.7]])}</>,
  // A belt band: two circles wrapped by one outline.
  'cad-sk-band': <><path d="M7 6.5h9a5.5 5.5 0 0 1 0 11H7a5.5 5.5 0 0 1 0-11z" style={tone(0.12)} />{line('M7 6.5h9a5.5 5.5 0 0 1 0 11H7a5.5 5.5 0 0 1 0-11z')}{ghost('M7 12m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0M16 12m-2.5 0a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0')}{dots([[7, 12], [16, 12]])}</>,
  'cad-sk-ellipse': <><ellipse cx="12" cy="12" rx="9" ry="5.5" style={tone(0.12)} /><ellipse cx="12" cy="12" rx="9" ry="5.5" />{ghost('M12 12h9M12 12v-5.5')}{dots([[12, 12], [21, 12], [12, 6.5]])}</>,
  'cad-sk-line': <>{line('M4 18L9 7l6 8 5-9')}{dots([[4, 18], [9, 7], [15, 15], [20, 6]])}</>,
  'cad-sk-arc': <>{ghost('M5 18L19 18')}{line('M5 18A8 8 0 0 1 19 18')}{dots([[5, 18], [19, 18], [12, 10.2]])}</>,
  // Centre arc: the centre and the two ends lit, the radii to them ghosted.
  'cad-sk-carc': <>{ghost('M7 17l10-0.01M7 17l8.5-8.5')}{line('M17 17A10 10 0 0 0 14.07 9.93')}{dots([[7, 17], [17, 17], [14.07, 9.93]])}</>,
  // Spline: a smooth curve through its lit points.
  'cad-sk-spline': <>{line('M4 17C7 5 11 5 12 12S17 19 20 7')}{dots([[4, 17], [12, 12], [20, 7]])}</>,
  // Bézier: a curve with tangent control polygon arms and off-curve control handles.
  'cad-sk-bezier': <>{ghost('M4 18L7.5 6M20 16L16.5 5')}{line('M4 18C7.5 6 16.5 5 20 16')}{dots([[4, 18], [20, 16]])}<rect x="5.9" y="4.4" width="3.2" height="3.2" rx="0.6" className="ac" style={{ fill: BG }} /><rect x="14.9" y="3.4" width="3.2" height="3.2" rx="0.6" className="ac" style={{ fill: BG }} /></>,
  // Equation curve: coordinate axes with a parametric trigonometric wave between accent endpoints.
  'cad-sk-equation': <>{ghost('M3.5 12h17M12 4.5v15')}{line('M4 15.5C6.5 6.5 9.5 6.5 12 12s5.5 5.5 8-3.5')}{dots([[4, 15.5], [20, 8.5]])}</>,
  // Sketch text: an outlined glyph on its baseline anchored at a sketch point.
  'cad-sk-text': <>{ghost('M3.5 18.5h17')}{line('M5.5 18L10.8 5.5h2.4L18.5 18M8.7 13.4h6.6')}{dots([[5.5, 18]])}</>,
  // Explode text: a text glyph broken into independent editable sketch curve segments with vertices.
  'cad-explode-text': <>{ghost('M3.5 19h17')}{line('M5 17.5L9.8 6M14.2 6L19 17.5')}{ac('M8 12.8c2.2-1.8 5.8-1.8 8 0M10.5 5.2c1-.4 2-.4 3 0')}{dots([[5, 17.5], [9.8, 6], [14.2, 6], [19, 17.5]])}</>,
  'cad-sk-slot': <><path d="M8 8h8a4 4 0 0 1 0 8H8a4 4 0 0 1 0-8z" style={tone(0.12)} />{line('M8 8h8a4 4 0 0 1 0 8H8a4 4 0 0 1 0-8z')}{ghost('M8 12h8')}{dots([[8, 12], [16, 12]])}</>,
  // Trim: a line across two others, the piece between them cut away (dashed), its new ends lit.
  'cad-sk-trim': <>{line('M7.5 4.5v15M16.5 4.5v15')}{line('M3 12h4.5M16.5 12h4.5')}<path d="M9.6 12h4.8" className="ac" strokeDasharray="1.4 1.7" />{dots([[7.5, 12], [16.5, 12]])}</>,
  // Extend: a line run on (dashed) to a boundary it meets, the new end lit.
  'cad-sk-extend': <>{line('M19 4.5v15')}{line('M4 12h7')}<path d="M11 12h8" className="ac" strokeDasharray="1.6 1.7" />{dots([[19, 12]])}</>,
  // Split: one line broken at a lit point, its two halves apart.
  'cad-sk-split': <>{line('M4 16.5l6.6-4.2M13.4 10.5L20 6.5')}<circle cx="12" cy="11.4" r="2.2" className="ac" />{dots([[4, 16.5], [20, 6.5]])}</>,
  'cad-sk-select': <>{ghost('M4 15l7-9 9 7')}<path d="M10 9.5l9 3.6-3.9 1.3 2.6 3.7-1.7 1.2-2.6-3.7-2.6 3z" style={acTone} className="ac" strokeWidth={1.2} />{dots([[4, 15]])}</>,
  'cad-sk-construction': <>{ghost('M3 18L21 6M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14')}{ac('M4 17.3L20 6.7')}{dots([[4,17.3],[20,6.7]])}</>,
  'cad-sk-dim': <>{line('M5 17V9M19 17V9')}{ac('M5 12h14')}<g>{head([9, 12], [5, 12], 3.2)}{head([15, 12], [19, 12], 3.2)}</g>{ghost('M5 19h14')}</>,
  // Booleans: the result shaded in the accent colour.
  'cad-union': <><path d={BA + 'A6.5 6.5 0 1 0 12 6.23Z'} style={acTone} stroke="none" /><path d={BA + 'A6.5 6.5 0 1 0 12 6.23'} /></>,
  'cad-subtract': <><path d={BA + 'A6.5 6.5 0 0 1 12 6.23Z'} style={acTone} stroke="none" /><path d={BA + 'A6.5 6.5 0 0 1 12 6.23'} />{ghost('M12 6.23A6.5 6.5 0 1 1 12 17.77')}</>,
  'cad-intersect': <><path d="M12 6.23A6.5 6.5 0 0 0 12 17.77A6.5 6.5 0 0 0 12 6.23Z" style={acTone} stroke="none" />{circles.map(c => <g key={c.key} strokeOpacity={0.5}>{c}</g>)}<path d="M12 6.23A6.5 6.5 0 0 0 12 17.77A6.5 6.5 0 0 0 12 6.23Z" /></>,
  // Distinct command icons (#1073) replacing shared fallbacks.
  // Rib: a vertical triangular stiffening web between a floor and a back wall.
  'cad-rib': <>{block(0, 0, 0, 1, 1, 0.22)}{block(0, 0, 0.22, 0.22, 1, 0.95)}{face(isoPath([[0.22, 0.5, 0.22], [0.9, 0.5, 0.22], [0.22, 0.5, 0.88]]), 0, true)}{ac(isoPath([[0.22, 0.5, 0.22], [0.9, 0.5, 0.22], [0.22, 0.5, 0.88]]))}</>,
  // Sew: two adjacent surface sheets stitched along a glowing seam.
  'cad-sew': <>{face('M3 16L9 5l4 2-6 11z', TONE.left)}{face('M13 7l8-2-6 11-8 2z', TONE.right)}{line('M3 16L9 5l4 2 8-2-6 11-8 2z')}{ac('M13 7l-6 11M8.2 10.2l3.6 1.8M6.2 13.8l3.6 1.8')}</>,
  // Thicken: a curved surface sheet given solid wall thickness along an arrow.
  'cad-thicken': <>{ghost('M4 16c4-3 10-3 16 0')}{face('M4 12c4-3 10-3 16 0v4c-6-3-12-3-16 0z', 0, true)}{line('M4 12c4-3 10-3 16 0v4c-6-3-12-3-16 0z')}{arrow([12, 9.5], [12, 3.2])}</>,
  // Replace face: a solid whose top is replaced by a curved target surface.
  'cad-replace-face': <>{block(0.05, 0.05, 0, 0.95, 0.95, 0.55)}{face('M3.5 9.2c4.5-3.2 12.5-3.2 17 0l-8.5 4.2z', 0, true)}{ac('M3.5 9.2c4.5-3.2 12.5-3.2 17 0')}{arrow([12, 2.8], [12, 7.2])}</>,
  // Assembly cut: two stacked components cut through by a shared bore.
  'cad-assembly-cut': <>{block(0, 0, 0, 1, 1, 0.38)}{block(0, 0, 0.5, 1, 1, 0.88)}<g transform="translate(0 1.4)">{ellipse([0.5, 0.5, 0.88], 0.24, { style: dark })}{ellipse([0.5, 0.5, 0.88], 0.24, { className: 'ac' })}</g>{ac('M12 10.5v6.5')}</>,
  // Band surface: a smooth ribbon bridging two opposite curves.
  'cad-band-surface': <>{face('M3.5 16.5C7 9 13 9 20.5 7.5L17.5 14C12 15.5 8 16 6.5 19.5z', 0, true)}{ac('M3.5 16.5C7 9 13 9 20.5 7.5M6.5 19.5C8 16 12 15.5 17.5 14')}{line('M3.5 16.5L6.5 19.5M20.5 7.5L17.5 14')}</>,
  // Blend surface: G1/G2 tangent S-curve surface smoothly bridging two separated faces.
  'cad-blend-surface': <>{face('M3 16.5L6.5 13.5L6.5 18.5L3 20.5Z', TONE.left)}{face('M17.5 5.5L21 3.5V8.5L17.5 10.5Z', TONE.right)}{face('M6.5 13.5C11 13.5 12.5 5.5 17.5 5.5V10.5C12.5 10.5 11 18.5 6.5 18.5Z', 0, true)}{line('M3 16.5L6.5 13.5M3 20.5L6.5 18.5M17.5 5.5L21 3.5M17.5 10.5L21 8.5')}{ac('M6.5 13.5C11 13.5 12.5 5.5 17.5 5.5M6.5 18.5C11 18.5 12.5 10.5 17.5 10.5')}</>,
  // Network surface: Gordon transfinite NURBS surface sculpted over an intersecting U/V curve grid.
  'cad-network-surface': <>{face('M3.5 15.5C8 8.5 14 7 20.5 9.5L18.5 17.5C13 15 8.5 16.5 3.5 15.5Z', 0, true)}{line('M3.5 15.5C8 8.5 14 7 20.5 9.5L18.5 17.5C13 15 8.5 16.5 3.5 15.5Z')}{ac('M4.5 12.5C9.5 10 14.5 10 19.5 13.5M11.5 8.5C11 11.5 10.8 14 11.2 16.2M15.8 8.7C15.2 11.8 14.8 14.2 15 16.6')}</>,
  // Surface patch: closed 3D boundary curves filled by a smooth C0/G1 sculpted surface patch.
  'cad-surface-patch': <>{face('M4 15.5C7 8.5 14 7 20 8.5L17.5 17C12 18.5 7.5 18 4 15.5z', 0, true)}{ac('M4 15.5C7 8.5 14 7 20 8.5M17.5 17C12 18.5 7.5 18 4 15.5')}{line('M4 15.5L17.5 17M20 8.5L17.5 17M7.5 11.2c3.5-1.2 7-.5 10.5 1.8')}</>,
  // Ruled surface: straight draft rulings swept along an edge chain.
  'cad-surface-extrude': <>{face('M5 17.5V9.5L12 6.5L19 9.5V17.5L12 14.5z', 0, true)}{line('M5 17.5V9.5M19 17.5V9.5M5 17.5L12 20.5L19 17.5')}{ac('M5 9.5L12 6.5L19 9.5L12 12.5z')}{ac('M12 10V3.5M10 5.5L12 3.5L14 5.5')}</>,
  'cad-surface-revolve': <>{face('M7 7.5C7 11.5 5 14 5.5 17.5C7.5 19.5 16.5 19.5 18.5 17.5C19 14 17 11.5 17 7.5C15 9 9 9 7 7.5z', 0, true)}{line('M7 7.5C7 11.5 5 14 5.5 17.5C7.5 19.5 16.5 19.5 18.5 17.5C19 14 17 11.5 17 7.5')}{ac('M12 3V21')}{ac('M7 7.5C8.5 6 15.5 6 17 7.5C15.5 9 8.5 9 7 7.5z')}</>,
  'cad-surface-loft': <>{face('M5 17L7.5 7.5C9.5 6 14.5 6 16.5 7.5L19 17L12 20z', 0, true)}{line('M5 17L7.5 7.5M19 17L16.5 7.5M12 20V11')}{ac('M5 17L12 14L19 17L12 20z')}{ac('M7.5 7.5C9.5 5.5 14.5 5.5 16.5 7.5C14.5 9.5 9.5 9.5 7.5 7.5z')}</>,
  'cad-surface-sweep': <>{face('M4.5 14.5C8.5 14.5 10.5 9.5 14 7C16 5.5 18 5.2 20 5.5L20 11.5C18 11.2 16 11.5 14 13C10.5 15.5 8.5 20.5 4.5 20.5z', 0, true)}{line('M4.5 14.5C8.5 14.5 10.5 9.5 14 7C16 5.5 18 5.2 20 5.5M4.5 20.5C8.5 20.5 10.5 15.5 14 13C16 11.5 18 11.2 20 11.5')}{ac('M4.5 17.5C8.5 17.5 10.5 12.5 14 10C16 8.5 18 8.2 20 8.5')}{ac('M4.5 14.5C3.2 15.5 3.2 19.5 4.5 20.5C5.8 19.5 5.8 15.5 4.5 14.5z')}</>,
  'cad-offset-surface': <>{face('M4 17.5C8.5 14 14 14 19.5 17L21 12.5C15.5 9.5 10 9.5 5.5 13z', 0, true)}{line('M4 17.5C8.5 14 14 14 19.5 17L21 12.5C15.5 9.5 10 9.5 5.5 13z')}{ac('M4 11.5C8.5 8 14 8 19.5 11L21 6.5C15.5 3.5 10 3.5 5.5 7z')}{ac('M12.5 12V6.5M10.5 8.5L12.5 6.5L14.5 8.5')}</>,
  'cad-ruled-surface': <>{face('M3.5 17.5C8 13.5 13 13 19.5 16L21 8C14 5.5 9.5 6 5.5 9.5z', 0, true)}{ac('M3.5 17.5C8 13.5 13 13 19.5 16')}{line('M5.5 9.5C9.5 6 14 5.5 21 8M3.5 17.5L5.5 9.5M11.5 14.3L13 6.8M19.5 16L21 8')}</>,
  // Trim surface: a surface sheet cleanly cut along a plane/curve intersection.
  'cad-trim-surface': <>{face('M3.5 15L11.5 5.5l2.5 2L6 17z', 0, true)}{ghost('M14 7.5l6.5 5-8 9.5-6.5-5')}{line('M3.5 15L11.5 5.5l2.5 2L6 17z')}{ac('M4.5 19L17.5 5.5')}</>,
  // Extend surface: an open sheet boundary extended smoothly outward.
  'cad-extend-surface': <>{face('M3.5 15.5l7.5-9 4 3-7.5 9z', TONE.left)}{face('M11 6.5c2.8 1.5 5.2 2.5 8 3l-4 5c-2.5-.8-5.2-1.8-7.5-3.5z', 0, true)}{line('M3.5 15.5l7.5-9 8 3-4 5-7.5 4z')}{ac('M15 9.5l5.5-2.5M18 6l2.5 1-1 2.5')}</>,
  'cad-cap-surface': <>{face('M6 9.5V17.5C6 19.2 8.7 20.5 12 20.5C15.3 20.5 18 19.2 18 17.5V9.5', TONE.left)}{line('M6 9.5V17.5C6 19.2 8.7 20.5 12 20.5C15.3 20.5 18 19.2 18 17.5V9.5')}{face('M6 8.5C6 6.8 8.7 5.5 12 5.5C15.3 5.5 18 6.8 18 8.5C18 10.2 15.3 11.5 12 11.5C8.7 11.5 6 10.2 6 8.5z', 0, true)}{ac('M6 8.5C6 6.8 8.7 5.5 12 5.5C15.3 5.5 18 6.8 18 8.5C18 10.2 15.3 11.5 12 11.5C8.7 11.5 6 10.2 6 8.5z')}{ac('M12 2.5V6.5M10 4.8L12 6.5L14 4.8')}</>,
  'cad-reverse-surface': <>{face('M4 13.5C8 10.5 16 10.5 20 13.5L17.5 16.5C14 14 10 14 6.5 16.5z', TONE.top)}{line('M4 13.5C8 10.5 16 10.5 20 13.5L17.5 16.5C14 14 10 14 6.5 16.5z')}{ac('M12 11.5V3.5M9.5 6L12 3.5L14.5 6')}{ac('M12 15.5V21M9.5 18.5L12 21L14.5 18.5')}</>,
  'cad-unstitch-surface': <>{face('M3 8.5L9.5 5.5V16.5L3 19.5z', TONE.left)}{line('M3 8.5L9.5 5.5V16.5L3 19.5z')}{face('M14.5 5.5L21 8.5V19.5L14.5 16.5z', TONE.right)}{line('M14.5 5.5L21 8.5V19.5L14.5 16.5z')}{ac('M12 6.5V17.5')}{ac('M8.5 12H5.5M6.8 10.5L5.5 12L6.8 13.5M15.5 12H18.5M17.2 10.5L18.5 12L17.2 13.5')}</>,
  'cad-untrim-surface': <>{face('M4 7.5L12 4L20 7.5V16.5L12 20L4 16.5Z', TONE.top)}{line('M4 7.5L12 4L20 7.5V16.5L12 20L4 16.5Z')}{ac('M9 12A3 2 0 1 0 15 12A3 2 0 1 0 9 12')}{ac('M10.5 12H13.5M12 10.5V13.5')}</>,
  // Boundary fill: intersecting surfaces materialized into a watertight solid core.
  'cad-boundary-fill': <>{ghost('M3 14.5C7 6 14 5.5 21 10.5')}{block(0.18, 0.25, 0.15, 0.78, 0.78, 0.72)}{face(isoPath([[0.18, 0.25, 0.72], [0.78, 0.25, 0.72], [0.78, 0.78, 0.72], [0.18, 0.78, 0.72]]), 0, true)}{ac('M5.5 11.5h13')}</>,
  // Smooth screw: a twisted helical loft shaft.
  'cad-smooth-screw': <>{cylinder(0.5, 0.34, -0.05, 0.95)}{ac('M7.8 18.2c3-2.4 5.6-2.4 8.4-4.8M7.8 13.8c3-2.4 5.6-2.4 8.4-4.8M7.8 9.4c3-2.4 5.6-2.4 8.4-4.8')}</>,
  // Fill pattern: staggered instances filling a rectangular region.
  'cad-pattern-fill': <>{ghost('M3.5 4.5h17v15h-17z')}{[[7, 8], [12, 8], [17, 8], [9.5, 12], [14.5, 12], [7, 16], [12, 16], [17, 16]].map(([x, y], k) => <circle key={`${x},${y}`} cx={x} cy={y} r="1.4" className={k === 0 ? 'ac acf' : undefined} fill={k === 0 ? undefined : 'currentColor'} stroke="none" />)}</>,
  // Curve pattern: copies arrayed along a curved path.
  'cad-pattern-curve': <>{ghost('M4 18C6 7 15 6 20 13')}{[[4.5, 16], [8.5, 9.5], [14.5, 8.2], [19.5, 12.2]].map(([x, y], k) => <rect key={`${x},${y}`} x={x - 1.9} y={y - 1.9} width="3.8" height="3.8" rx="0.8" className={k === 0 ? 'ac' : undefined} style={k === 0 ? acTone : tone(0.24)} />)}</>,
  // Rectangular pattern: a 2 × 2 grid of copies.
  'cad-pattern-rect': <>{[[4.5, 4.5], [13.5, 4.5], [4.5, 13.5], [13.5, 13.5]].map(([x, y], k) => <rect key={`${x},${y}`} x={x} y={y} width="6" height="6" rx="1" className={k === 0 ? 'ac' : undefined} style={k === 0 ? acTone : tone(0.22)} strokeOpacity={k ? 0.65 : 1} />)}</>,
  // Delete face: a block with its top face marked for removal.
  'cad-delete-face': <>{block(0, 0, 0, 1, 1, 0.85)}{face(isoPath([[0, 0, 0.85], [1, 0, 0.85], [1, 1, 0.85], [0, 1, 0.85]]), 0, true)}{ac('M9.2 6.8l5.6 4.4M14.8 6.8l-5.6 4.4')}</>,
  // Auto-Defeature: clean solid block with amber sweep clearing a small bore/detail for FEA/IP simplification.
  'cad-defeature': <>{block(0, 0, 0, 1, 1, 0.85)}<circle cx="12" cy="8.5" r="2.2" fill="none" stroke="var(--accent)" strokeWidth={1.3} strokeDasharray="1.8 1.4" />{ac('M9.6 10.6 L14.4 6.4')}</>,
  // Split Line: solid face cleanly divided into two sub-faces by an amber parting / intersection seam.
  'cad-split-line': <>{block(0, 0, 0, 1, 1, 0.85)}{ac(isoPath([[0.5, 0, 0.85], [0.5, 1, 0.85]]))}{ac(isoPath([[0.5, 0, 0.85], [0.5, 0, 0.15]]))}</>,
  // Place on face: a sloped/vertical surface with a block snapping flush along its outward normal.
  'cad-place-on-face': <>{face('M3.5 18.5L11.5 5.5l8 4-8 13z', TONE.right)}{line('M3.5 18.5L11.5 5.5l8 4-8 13z')}{face('M12.5 9.2l4.2 2.1-2.1 4.2-4.2-2.1z', 0, true)}{ac('M12.5 9.2l4.2 2.1-2.1 4.2-4.2-2.1z')}{arrow([17.5, 5.2], [14.5, 8.6])}</>,
  // Center between faces: two opposing walls with a centered part placed on their midpoint plane.
  'cad-center': <>{face('M3 5h3.5v14H3z', TONE.left)}{face('M17.5 5H21v14h-3.5z', TONE.left)}{line('M6.5 5v14M17.5 5v14')}{face('M9.5 8h5v8h-5z', 0, true)}{ac('M9.5 8h5v8h-5z')}{ghost('M12 3v18')}</>,
  // Select edge loop: a continuous closed loop of edges highlighted around a form.
  'cad-edge-loop': <>{block(0.08, 0.08, 0.08, 0.92, 0.92, 0.85)}{ac(isoPath([[0.08, 0.08, 0.85], [0.92, 0.08, 0.85], [0.92, 0.92, 0.85], [0.08, 0.92, 0.85]]))}{dots([iso([0.08, 0.08, 0.85]), iso([0.92, 0.92, 0.85])])}</>,
  // Select boundary edges: a shaded sheet face with its outer perimeter edges highlighted.
  'cad-boundary-edges': <>{face('M4 8l8-4 8 4-8 8-8-8z', TONE.top)}{ac('M4 8l8-4 8 4-8 8z')}{dots([[4, 8], [12, 4], [20, 8], [12, 16]])}</>,
  // Invert selection: swapping selected and unselected entities.
  'cad-invert-selection': <>{face('M3.5 4.5h7.5v15H3.5z', TONE.left)}{line('M3.5 4.5h7.5v15H3.5z')}{face('M13 4.5h7.5v15H13z', 0, true)}{ac('M13 4.5h7.5v15H13z')}{arrow([9, 9.5], [15, 9.5])}{arrow([15, 14.5], [9, 14.5])}</>,
  // Select sharp edges: sharp dihedral crease edges highlighted across a faceted block corner.
  'cad-sharp-edges': <>{block(0.08, 0.08, 0.08, 0.92, 0.92, 0.85)}{ac(isoPath([[0.08, 0.08, 0.85], [0.92, 0.08, 0.85], [0.92, 0.92, 0.85]]))}{dots([iso([0.92, 0.08, 0.85])])}</>,
  // Remove history: collapsing upstream feature steps into one standalone base solid.
  'cad-remove-history': <>{ghost('M3 6.5h4.2M3 10.5h4.2M3 14.5h3.5')}{arrow([7.2, 11.5], [10.8, 11.5])}<g transform="translate(7.4 4.2) scale(0.64)">{block(0, 0, 0, 1, 1, 1, { accent: () => true })}</g></>,
  // Plastic rest: a flat raised/stepped mounting landing pad on an enclosure wall.
  'cad-plastic-rest': <>{block(0, 0, 0, 1, 1, 0.34)}{block(0.2, 0.2, 0.34, 0.8, 0.8, 0.78, { accent: i => i === 2 })}{ac(isoPath([[0.32, 0.32, 0.78], [0.68, 0.32, 0.78], [0.68, 0.68, 0.78], [0.32, 0.68, 0.78]]))}</>,
  // Living hinge: thin flat wall with alternating staggered kerf-bend flexure slits.
  'cad-living-hinge': <>{block(0, 0, 0, 1, 1, 0.28)}{ac(isoPath([[0.28, 0.2, 0.28], [0.28, 0.8, 0.28]], false))}{ac(isoPath([[0.5, 0.05, 0.28], [0.5, 0.4, 0.28]], false))}{ac(isoPath([[0.5, 0.6, 0.28], [0.5, 0.95, 0.28]], false))}{ac(isoPath([[0.72, 0.2, 0.28], [0.72, 0.8, 0.28]], false))}</>,
  // Frame base plate: wide bolted steel mounting footplate supporting a centered structural column.
  'cad-frame-base-plate': <>{block(0, 0, 0, 1, 1, 0.26, { accent: i => i === 2 })}{dots([iso([0.16, 0.16, 0.26]), iso([0.84, 0.16, 0.26]), iso([0.84, 0.84, 0.26]), iso([0.16, 0.84, 0.26])])}{block(0.32, 0.32, 0.26, 0.68, 0.68, 0.96)}</>,
  // Snap groove: mating recessed catch pocket with sloped lead-in on an enclosure wall.
  'cad-snap-groove': <>{block(0, 0, 0, 1, 1, 0.36)}{ac(isoPath([[0.22, 0.24, 0.36], [0.78, 0.24, 0.36], [0.78, 0.76, 0.36], [0.22, 0.76, 0.36]]))}{ac(isoPath([[0.22, 0.24, 0.36], [0.22, 0.24, 0.14], [0.78, 0.24, 0.14], [0.78, 0.24, 0.36]], false))}{ac(isoPath([[0.22, 0.76, 0.36], [0.22, 0.24, 0.14]], false))}</>,
  // Frame mounting lug: structural base with vertical welded lifting ear and pin bore.
  'cad-frame-lug': <>{block(0, 0, 0, 1, 1, 0.24)}{block(0.24, 0.36, 0.24, 0.76, 0.64, 0.92, { accent: i => i === 0 || i === 2 })}{dots([iso([0.5, 0.36, 0.64])])}</>,
  // Frame tube clamp: bolted DIN 3567 U-strap pipe saddle with arched bridge and two anchor feet.
  'cad-frame-clamp': <><path d="M2.8 16.8 H6.4 V11.6 A5.6 5.6 0 0 1 17.6 11.6 V16.8 H21.2 V19.4 H15 V11.6 A3 3 0 0 0 9 11.6 V19.4 H2.8 Z" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" /><circle cx="12" cy="11.6" r="2.2" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.2} strokeDasharray="2.2 1.6" />{dots([[4.6, 18.1], [19.4, 18.1]])}</>,
  // A structural splice / fish plate spanning a joint seam with symmetric bolt holes.
  'cad-frame-splice': <>{block(0.05, 0.22, 0.14, 0.95, 0.78, 0.56, { accent: i => i === 2 })}{ghost(isoPath([[0.5, 0.22, 0.56], [0.5, 0.78, 0.56]], false))}{dots([iso([0.24, 0.38, 0.56]), iso([0.24, 0.62, 0.56]), iso([0.76, 0.38, 0.56]), iso([0.76, 0.62, 0.56])])}</>,
  // Pipe flange: circular bolted flange disc with raised hub collar and PCD bolt circle holes.
  'cad-pipe-flange': <><ellipse cx="12" cy="14" rx="9" ry="5" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.3} /><ellipse cx="12" cy="11.5" rx="4.2" ry="2.3" fill="currentColor" fillOpacity={TONE.left} stroke="var(--accent)" strokeWidth={1.35} /><ellipse cx="12" cy="11.5" rx="2.1" ry="1.15" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.1} />{dots([[6.2, 14], [17.8, 14], [9.2, 16.9], [14.8, 16.9]])}</>,
  // Keyhole slot: wall-mount plate with circular screw-head entry bore leading into narrow locking slot.
  'cad-keyhole-slot': <>{block(0, 0, 0, 1, 1, 0.32)}<circle cx="12" cy="14" r="3.2" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.4} /><path d="M10.4 11.4 L10.4 7.2 A1.6 1.6 0 0 1 13.6 7.2 L13.6 11.4" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.4} strokeLinejoin="round" /></>,
  // Captive nut trap: enclosure wall pocket with hexagonal anti-rotation nut recess and coaxial bolt clearance bore.
  'cad-captive-nut-slot': <>{block(0, 0, 0, 1, 1, 0.32)}<polygon points="12,5.6 17.2,8.6 17.2,14.6 12,17.6 6.8,14.6 6.8,8.6" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.4} strokeLinejoin="round" /><circle cx="12" cy="11.6" r="2.1" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.2} /></>,
  // Panel cutout: bulkhead Double-D anti-rotation cutout with twin flange mounting holes.
  'cad-panel-cutout': <><rect x="2.5" y="4.5" width="19" height="15" rx="2.2" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.35} /><path d="M9.4 8.2 H14.6 A4.5 4.5 0 0 1 14.6 15.8 H9.4 A4.5 4.5 0 0 1 9.4 8.2 Z" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.45} strokeLinejoin="round" /><circle cx="5.2" cy="12" r="1.2" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.1} /><circle cx="18.8" cy="12" r="1.2" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.1} /></>,
  // Cable grommet: bulkhead enclosure plate with recessed grommet flange ring & raised anti-chafe guide collar sleeve.
  'cad-cable-grommet': <>{block(0, 0, 0, 1, 1, 0.22)}<ellipse cx="12" cy="13" rx="6.2" ry="3.3" fill="none" stroke="currentColor" strokeWidth={1.15} strokeDasharray="2 1.3" /><path d="M8.3 12.6 V8.1 A3.7 2 0 0 0 15.7 8.1 V12.6 A3.7 2 0 0 1 8.3 12.6 Z" fill="currentColor" fillOpacity={TONE.left} stroke="currentColor" strokeWidth={1.25} strokeLinejoin="round" /><ellipse cx="12" cy="8.1" rx="3.7" ry="2" fill="currentColor" fillOpacity={TONE.top} stroke="var(--accent)" strokeWidth={1.35} /><ellipse cx="12" cy="8.1" rx="1.8" ry="0.95" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.15} /></>,
  // Star knob: DIN 6336 5-lobe ergonomic clamping grip with center hex-nut capture pocket.
  'cad-lobed-knob': <><path d="M12 3.2 C13.7 3.2 14.3 5.2 15.6 5.9 C16.9 6.6 18.8 5.6 19.7 7.1 C20.6 8.6 19.1 10.1 19.1 11.6 C19.1 13.1 20.6 14.6 19.7 16.1 C18.8 17.6 16.9 16.6 15.6 17.3 C14.3 18 13.7 20 12 20 C10.3 20 9.7 18 8.4 17.3 C7.1 16.6 5.2 17.6 4.3 16.1 C3.4 14.6 4.9 13.1 4.9 11.6 C4.9 10.1 3.4 8.6 4.3 7.1 C5.2 5.6 7.1 6.6 8.4 5.9 C9.7 5.2 10.3 3.2 12 3.2 Z" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" /><polygon points="12,8.4 14.8,10 14.8,13.2 12,14.8 9.2,13.2 9.2,10" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.35} strokeLinejoin="round" /></>,
  // Ratchet wheel: asymmetric sawtooth escapement wheel with hub ring and keyed shaft bore.
  'cad-ratchet-wheel': <><path d="M12 3.2 L14.5 6.8 L17.6 5.2 L17.3 9.4 L20.8 10.6 L18.2 14 L20.2 17.2 L16 17.2 L15.2 20.8 L11.8 18.2 L8.8 20.4 L8.6 16.4 L4.8 16.8 L6.8 13 L3.6 10.2 L7.6 9.2 L6.8 5.2 L10.6 6.8 Z" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" /><circle cx="12" cy="12" r="3.9" fill="currentColor" fillOpacity={TONE.left} stroke="var(--accent)" strokeWidth={1.3} /><path d="M11.2 9.4 h1.6 v1.1 a2 2 0 1 1 -1.6 0 z" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.05} /></>,
  // Geneva wheel: Maltese-cross intermittent indexing wheel with radial drive slots and concave locking crescents.
  'cad-geneva-wheel': <><path d="M10.7 3.2 L10.7 7.6 A1.3 1.3 0 0 0 13.3 7.6 L13.3 3.2 A8.9 8.9 0 0 1 15.2 3.8 A4.2 4.2 0 0 0 20.2 8.8 A8.9 8.9 0 0 1 20.8 10.7 L16.4 10.7 A1.3 1.3 0 0 0 16.4 13.3 L20.8 13.3 A8.9 8.9 0 0 1 20.2 15.2 A4.2 4.2 0 0 0 15.2 20.2 A8.9 8.9 0 0 1 13.3 20.8 L13.3 16.4 A1.3 1.3 0 0 0 10.7 16.4 L10.7 20.8 A8.9 8.9 0 0 1 8.8 20.2 A4.2 4.2 0 0 0 3.8 15.2 A8.9 8.9 0 0 1 3.2 13.3 L7.6 13.3 A1.3 1.3 0 0 0 7.6 10.7 L3.2 10.7 A8.9 8.9 0 0 1 3.8 8.8 A4.2 4.2 0 0 0 8.8 3.8 A8.9 8.9 0 0 1 10.7 3.2 Z" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.25} strokeLinejoin="round" /><circle cx="12" cy="12" r="2.3" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.3} /></>,
  // Bellcrank: 90-degree L-shaped rocker lever arm with raised pivot boss and twin end pin bores.
  'cad-bellcrank': <><path d="M6.2 4.2 A2.6 2.6 0 0 1 10.2 6.4 L10.7 13.2 L17.6 13.8 A2.6 2.6 0 0 1 17.6 19.0 L7.6 19.8 A3.8 3.8 0 0 1 4.2 16.4 L5.0 6.4 A2.6 2.6 0 0 1 6.2 4.2 Z" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" /><circle cx="7.8" cy="16.2" r="2.1" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.35} /><circle cx="7.6" cy="6.6" r="1.25" fill="var(--bg)" stroke="currentColor" strokeWidth={1.2} /><circle cx="17.4" cy="16.4" r="1.25" fill="var(--bg)" stroke="currentColor" strokeWidth={1.2} /></>,
  // Turnbuckle: forged open-body rigging tensioner sleeve with central window and coaxial end bosses.
  'cad-turnbuckle': <><rect x="5" y="7.2" width="14" height="9.6" rx="4.4" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.35} /><rect x="8.2" y="9.8" width="7.6" height="4.4" rx="2.1" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.25} /><path d="M2 12 H6.2 M17.8 12 H22" stroke="var(--accent)" strokeWidth={1.7} strokeLinecap="round" /></>,
  // Crush rib: boss bore with 3 inward-pointing triangular press-fit retention ribs.
  'cad-crush-rib': <>{face('M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18ZM12 6.5a5.5 5.5 0 1 1 0 11a5.5 5.5 0 1 1 0-11Z', TONE.top)}{line('M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18ZM12 6.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 1 0 0-11Z')}{ac('M10.7 6.7L12 9.4L13.3 6.7M16.1 13.7L14.2 13.3L15.1 15.8M7.9 13.7L9.8 13.3L8.9 15.8')}</>,
  // Handwheel: DIN 950 3-spoke circular rim wheel with center keyed hub and revolving crank handle.
  'cad-handwheel': <><circle cx="12" cy="12" r="8.4" fill="none" stroke="currentColor" strokeWidth={2.2} /><circle cx="12" cy="12" r="2.7" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.3} /><path d="M12 3.8v5.5M5.1 16l4.7-2.7M18.9 16l-4.7-2.7" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" /><circle cx="18.2" cy="6.2" r="2.2" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.5} /></>,
  // Eye bolt: DIN 580 forged shoulder lifting eye ring with collar and threaded stud shank.
  'cad-eye-bolt': <><circle cx="12" cy="8.2" r="5.2" fill="none" stroke="currentColor" strokeWidth={2.2} /><circle cx="12" cy="8.2" r="2.7" fill="none" stroke="var(--accent)" strokeWidth={1.1} /><rect x="7.8" y="13.2" width="8.4" height="3.2" rx="0.8" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.3} /><path d="M10 16.4v4.2l1 1h2l1-1v-4.2" fill="currentColor" fillOpacity={TONE.left} stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" /></>,
  // Shaft collar: split clamping shaft collar ring with radial slit and tangential clamping screw.
  'cad-shaft-collar': <><path d="M19.8 10.4 A8 8 0 1 0 19.8 13.6 L15.4 13.6 A3.8 3.8 0 1 1 15.4 10.4 Z" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.4} strokeLinejoin="round" /><path d="M17.4 6.5 V17.5" stroke="var(--accent)" strokeWidth={1.5} strokeLinecap="round" /><circle cx="17.4" cy="6.2" r="1.4" fill="var(--accent)" stroke="none" /></>,
  // T-Slot Nut: DIN 508 / aluminum extrusion stepped inverted-T nut with highlighted coaxial center bore.
  'cad-t-slot-nut': <><path d="M3 19.2h18v-5.6h-4.6V7.6l-1.4-1.4H9l-1.4 1.4v6H3z" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.6} strokeLinejoin="round" /><line x1="9.6" y1="6.6" x2="9.6" y2="19.0" stroke="var(--accent)" strokeWidth={1.4} strokeDasharray="2.2 1.6" /><line x1="14.4" y1="6.6" x2="14.4" y2="19.0" stroke="var(--accent)" strokeWidth={1.4} strokeDasharray="2.2 1.6" /></>,
  // Clevis fork: DIN 71752 U-yoke rod end with twin fork ears, transverse clevis pin bore, and coaxial rear shank.
  'cad-clevis-fork': <><path d="M2.8 9.2 H7.8 V5.6 H18.2 A2.8 2.8 0 0 1 21 8.4 V9.4 H12.6 V14.6 H21 V15.6 A2.8 2.8 0 0 1 18.2 18.4 H7.8 V14.8 H2.8 Z" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.35} strokeLinejoin="round" /><path d="M17.2 4.3 V19.7" stroke="var(--accent)" strokeWidth={1.5} strokeLinecap="round" /><circle cx="17.2" cy="7.5" r="1.2" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.1} /><circle cx="17.2" cy="16.5" r="1.2" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.1} /></>,
  // Jaw coupling: 3-jaw Lovejoy/Rotex spider coupling hub with top axial jaws & keyed center bore.
  'cad-jaw-coupling': <><rect x="4.2" y="12.2" width="15.6" height="7.6" rx="1.8" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.35} /><path d="M4.2 12.2 V6.2 H8.2 V12.2 M10.1 12.2 V6.2 H13.9 V12.2 M15.8 12.2 V6.2 H19.8 V12.2" fill="currentColor" fillOpacity={TONE.top} stroke="var(--accent)" strokeWidth={1.35} strokeLinejoin="round" /><circle cx="12" cy="16" r="1.5" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.15} /></>,
  // Pillow block: UCP bolted pedestal bearing housing with mounting foot slots, arch bore, and top lubrication boss.
  'cad-pillow-block': <><path d="M2.2 19.2 H21.8 V14.8 H17.4 V11.4 A5.4 5.4 0 0 0 6.6 11.4 V14.8 H2.2 Z" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.35} strokeLinejoin="round" /><path d="M10.4 6 V4.2 H13.6 V6" stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" /><circle cx="12" cy="11.4" r="2.7" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.5} /><line x1="4.8" y1="14.8" x2="4.8" y2="19.2" stroke="var(--accent)" strokeWidth={1.4} /><line x1="19.2" y1="14.8" x2="19.2" y2="19.2" stroke="var(--accent)" strokeWidth={1.4} /></>,
  // Frame corner bracket: 90° gusseted structural L-bracket with diagonal stiffening web and dual leg bolt slots.
  'cad-frame-corner-bracket': <><path d="M3.5 3.5 H8.5 V8 L16 15.5 H20.5 V20.5 H3.5 Z" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.4} strokeLinejoin="round" /><path d="M8.5 8 V15.5 H16" stroke="currentColor" strokeWidth={1.2} strokeLinejoin="round" /><circle cx="6" cy="9.5" r="1.15" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.2} /><circle cx="14.5" cy="18" r="1.15" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.2} /></>,
  // Wing nut: ergonomic butterfly thumb nut with central cylindrical barrel, washer base, and twin sweeping rounded ears.
  'cad-wing-nut': <><path d="M8.6 15.8 L4.4 12.2 A2.7 2.7 0 1 1 8.8 8.4 L10 11.4 H14 L15.2 8.4 A2.7 2.7 0 1 1 19.6 12.2 L15.4 15.8 Z" fill="currentColor" fillOpacity={TONE.top} stroke="var(--accent)" strokeWidth={1.35} strokeLinejoin="round" /><rect x="8.8" y="11" width="6.4" height="7" rx="1.1" fill="currentColor" fillOpacity={TONE.left} stroke="currentColor" strokeWidth={1.3} /><path d="M7.2 18 H16.8" stroke="currentColor" strokeWidth={1.45} strokeLinecap="round" /><path d="M12 11.4 V17.6" stroke="var(--accent)" strokeWidth={1.1} strokeDasharray="1.5 1.3" /></>,
  // Rod end (Heim joint): forged circular eye with amber spherical ball race bore, hex wrench collar, and threaded shank.
  'cad-rod-end': <><path d="M12.8 9.2 H15.4 V14.8 H12.8 Z" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" /><path d="M15.4 10.4 H21.6 V13.6 H15.4" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.3} strokeLinejoin="round" /><circle cx="8" cy="12" r="5.2" fill="currentColor" fillOpacity={TONE.top} stroke="currentColor" strokeWidth={1.4} /><circle cx="8" cy="12" r="2.6" fill="var(--bg)" stroke="var(--accent)" strokeWidth={1.5} /><line x1="17.5" y1="10.4" x2="17.5" y2="13.6" stroke="var(--accent)" strokeWidth={1.1} /><line x1="19.6" y1="10.4" x2="19.6" y2="13.6" stroke="var(--accent)" strokeWidth={1.1} /></>,
};

export function CadIcon({ name, small }: { name: string; small?: boolean }) {
  const s = small ? 16 : 20;
  return <svg className="cad-icon" width={s} height={s} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{CAD_ICONS[name]}</svg>;
}

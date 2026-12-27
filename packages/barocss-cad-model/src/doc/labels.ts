// Human-readable UI labels for CAD feature nodes, shapes, planes, and frame sections.
import { bevelSpiral, bevelTeeth, frameSegmentCount, wormOf } from './graph';
import { formatDim, isDimLinear, type Dim, type Made, type MemberSection, type ModelNode } from './types';

export const fmt = (v: number) => Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');

/** Preserve source cap identity without implying a world-space direction. */
export function offsetFaceEndLabel(face: unknown): string {
  return typeof face === 'string' && /\.top$/.test(face) ? 'Top end' : typeof face === 'string' && /\.bottom$/.test(face) ? 'Bottom end' : '';
}
function offsetFaceLabelSuffix(face: unknown): string { const end = offsetFaceEndLabel(face); return end ? ` · ${end}` : ''; }

/** A shape command's solid by its shape and main sizes: Box 32×32×16, Cylinder Ø16×24, Sphere Ø20 … */
export function shapeLabel(made: Made): string {
  const v = (k: string) => fmt(Number(made.values[k])), d = (k: string) => fmt(Number(made.values[k]) * 2);
  switch (made.command) {
    case 'offset-face': {
      const distance = made.values?.d;
      return typeof distance === 'number' && Number.isFinite(distance)
        ? `Offset face ${distance > 0 ? '+' : ''}${distance} mm${offsetFaceLabelSuffix(made.values.face)}` : 'Offset face';
    }
    case 'box': return `Box ${v('w')}×${v('d')}×${v('h')}`;
    case 'cylinder': return `Cylinder Ø${d('r')}×${v('h')}`;
    case 'sphere': return `Sphere Ø${d('r')}`;
    case 'cone': return Number(made.values.rt) > 0 ? `Frustum Ø${d('r')}–Ø${d('rt')}×${v('h')}` : `Cone Ø${d('r')}×${v('h')}`;
    case 'torus': return `Torus Ø${d('R')}×Ø${d('r')}`;
    case 'tube': return `Tube Ø${d('r')}/Ø${d('ri')}×${v('h')}`;
    case 'wedge': return `Wedge ${v('w')}×${v('d')}×${v('h')}`;
    case 'prism': return `Prism ${v('n')}-sided ${v('s')}×${v('h')}`;
    case 'fastener': {
      const size = String(made.values.size), kind = String(made.values.kind);
      return kind === 'hex-nut' ? `Nut ${size}` : kind === 'washer' ? `Washer ${size}` : `${kind === 'socket-screw' ? 'Cap screw' : kind === 'csk-screw' ? 'Csk screw' : 'Bolt'} ${size}×${String(made.values.length)}`;
    }
    default: return made.command;
  }
}

/** A plane's left side as written: [1, 1, 0] → "X+Y", [1, 0, -0.5] → "X−0.5Z". */
export function planeText(n: readonly number[]): string {
  const out = n.map((c, k) => ({ c: Math.round(c * 1000) / 1000, a: 'XYZ'[k] })).filter(t => t.c !== 0)
    .map((t, j) => `${t.c < 0 ? '−' : j ? '+' : ''}${Math.abs(t.c) === 1 ? '' : Math.abs(t.c)}${t.a}`).join('');
  return out || '0';
}

/** Whether gear node `i` is helical: its own helix angle, or that of the gear it meshes with. */
function helical(nodes: readonly ModelNode[], i: number, guard = 0): boolean {
  const n = nodes[i];
  if (n?.kind === 'internal-gear') return !!n.helixAngle;
  return n?.kind === 'gear' && guard < 64 && (!!n.helixAngle || (!!n.mesh && helical(nodes, n.mesh.gear, guard + 1)));
}

/** A member's section in a feature's label (FR1, D123): `RHS 40×40×3`, `Tube Ø33.7×2.6`, `L 50×30×5`, `C 80×40`, `T-slot 20×40`. */
export function sectionLabel(s: MemberSection, n: (v: Dim) => string): string {
  switch (s.kind) {
    case 'rect-tube': return `RHS ${n(s.width)}×${n(s.height)}×${n(s.wall)}`;
    case 'round-tube': return `Tube Ø${n(s.diameter)}×${n(s.wall)}`;
    case 'angle': return `L ${n(s.legX)}×${n(s.legY)}×${n(s.thickness)}`;
    case 'channel': return `C ${n(s.height)}×${n(s.width)}${s.flangeSlope !== undefined && s.flangeSlope !== 0 ? ` · slope ${n(s.flangeSlope)}` : ''}`;
    case 'i-beam': return `I/H ${n(s.height)}×${n(s.width)}×${n(s.web)}×${n(s.flange)} · slope ${n(s.flangeSlope)}`;
    case 'tslot': return `T-slot ${n(s.size)}${s.cells === 2 ? `×${typeof s.size === 'number' ? fmt(2 * s.size) : '2a'}` : ''}`;
    case 'sketch': return `sketch ${s.sketch + 1}`;
    case 'library': return s.id;
  }
}

/** A member's length, its line's (numbers only; a parametric end reads as such). */
function memberLength(node: Extract<ModelNode, { kind: 'frame-member' }>): string {
  const p = [...node.start, ...node.end];
  if (!p.every(v => typeof v === 'number')) return 'parametric';
  const [a, b, c, d, e, f] = p as number[];
  return `${fmt(Math.hypot(d - a, e - b, f - c))} mm`;
}

export function featureLabel(node: ModelNode, index: number, nodes: readonly ModelNode[]): string {
  if (!node) return `Feature ${index + 1}`;
  const n = (v: Dim) => formatDim(v, fmt);
  const dia = (r: Dim) => typeof r === 'number' ? fmt(r * 2) : isDimLinear(r) && Math.abs((r.scale ?? 1) - 0.5) <= 1e-12 && !r.offset ? r.parameter : formatDim(r, fmt);
  if ('made' in node && node.made) return shapeLabel(node.made);
  switch (node.kind) {
    case 'plane-along-path': {
      const loc = node.distanceMm !== undefined ? `${n(node.distanceMm)} mm` : `t=${fmt(node.t ?? 0.5)}`;
      const flags = [node.fromEnd ? 'from end' : '', node.flip ? 'flipped' : ''].filter(Boolean).join(', ');
      const title = node.name ? `Plane ${node.name}` : 'Plane along path';
      return `${title} · ${loc}${flags ? ` (${flags})` : ''}`;
    }
    case 'tangent-plane': {
      const title = node.name ? `Plane ${node.name}` : 'Tangent plane';
      const detail = node.referencePoint ? 'by point'
        : node.parallelPlane ? 'parallel'
          : `${n(node.angleDeg ?? 0)}°`;
      return `${title} · ${detail}${node.flip ? ' (flipped)' : ''}`;
    }
    case 'plane-at-angle': {
      const title = node.name ? `Plane ${node.name}` : 'Plane at angle';
      const axisText = node.axis.kind === 'datum' ? node.axis.axis.toUpperCase()
        : node.axis.kind === 'edge' ? node.axis.edge
          : node.axis.kind;
      return `${title} · ${n(node.angleDeg)}° (${axisText})${node.flip ? ' (flipped)' : ''}`;
    }
    case 'three-point-plane': {
      const title = node.name ? `Plane ${node.name}` : '3-point plane';
      return `${title}${node.flip ? ' (flipped)' : ''}`;
    }
    case 'midplane': {
      const title = node.name ? `Plane ${node.name}` : 'Midplane';
      const flags = [node.alternate ? 'alternate' : '', node.flip ? 'flipped' : ''].filter(Boolean).join(', ');
      return `${title}${flags ? ` (${flags})` : ''}`;
    }
    case 'offset-plane': {
      const title = node.name ? `Plane ${node.name}` : 'Offset plane';
      return `${title} · ${n(node.offset)} mm${node.flip ? ' (flipped)' : ''}`;
    }
    case 'text': return `Text · ${node.text}`;
    case 'cylindrical-wrap': return 'Cylindrical wrap';
    case 'offset-face': return (node.target ? 'Offset face to plane' : `Offset face ${node.distance > 0 ? '+' : ''}${node.distance} mm`) + offsetFaceLabelSuffix(node.faces[0]);
    case 'replace-face': return 'Replace face';
    case 'band-surface': return 'Band surface';
    case 'blend-surface': return `Blend surface ${(node.continuity ?? 'g1').toUpperCase()}`;
    case 'network-surface': return node.mode === 'ruled' ? 'Network surface · ruled' : 'Network surface';
    case 'project-curve': return node.name ? `Project curve · ${node.name}` : `Project curve (${node.mode === 'closest-point' ? 'closest' : 'direction'})`;
    case 'surface-emboss': {
      const verb = node.mode === 'emboss' ? 'Surface emboss' : node.mode === 'deboss' ? 'Surface deboss' : 'Surface split';
      return node.name ? `${verb} · ${node.name}` : node.text ? `${verb} · ${node.text.text}` : verb;
    }
    case 'surface-patch': return `Surface patch${node.continuity === 'G1' ? ' · G1' : ''}`;
    case 'surface-extrude': {
      const dirTag = node.direction === 'symmetric' ? ' · sym' : node.direction === 'two' ? ` + ${n(node.distance2 ?? node.distance)}` : '';
      const edgeCount = node.edges?.length ?? node.edgeIndices?.length ?? 0;
      const edgeTag = edgeCount > 0 ? ` (${edgeCount} ${edgeCount === 1 ? 'edge' : 'edges'})` : '';
      return `Extrude surface ${n(node.distance)}${dirTag}${edgeTag}`;
    }
    case 'surface-revolve': {
      const a = node.angle ?? 360;
      const dirTag = node.direction === 'symmetric' ? ' · sym' : node.direction === 'two' ? ` + ${fmt(node.angle2 ?? 90)}°` : '';
      return `Revolve surface ${fmt(a)}°${dirTag}`;
    }
    case 'rail-revolve': {
      const tags = [
        node.scaleMode === 'rigid-offset' ? 'rigid' : null,
        node.solid === false ? 'surface' : null,
      ].filter(Boolean).join(' · ');
      return `Rail revolve${tags ? ` · ${tags}` : ''}`;
    }
    case 'surface-loft': {
      const tags = [node.smooth ? 'smooth' : null, node.closed ? 'closed' : null].filter(Boolean).join(' · ');
      return `Loft surface (${node.sections.length})${tags ? ` · ${tags}` : ''}`;
    }
    case 'surface-sweep': {
      const tags = [
        node.orientation === 'parallel' ? 'parallel' : null,
        node.twistAngle ? `${fmt(node.twistAngle)}°` : null,
        node.endScale !== undefined && Math.abs(node.endScale - 1) > 1e-6 ? `${fmt(node.endScale)}×` : null,
      ].filter(Boolean).join(' · ');
      return `Sweep surface${tags ? ` · ${tags}` : ''}`;
    }
    case 'offset-surface': {
      const dist = typeof node.distance === 'number' ? node.distance : Number(node.distance);
      return dist === 0 ? `Copy surface (${node.faces.length} ${node.faces.length === 1 ? 'face' : 'faces'})` : `Offset surface ${n(node.distance)}${node.flip ? ' (flipped)' : ''}`;
    }
    case 'ruled-surface': return `Ruled surface ${n(node.length)}${node.draftAngle ? ` · ${node.draftAngle}°` : ''}`;
    case 'trim-surface': return 'Trim surface';
    case 'extend-surface': return `Extend surface ${n(node.distance)}`;
    case 'cap-surface': return node.mode === 'sheet' ? 'Cap surface (sheet)' : 'Cap holes -> solid';
    case 'reverse-surface': return 'Reverse normal';
    case 'unstitch-surface': return node.faces?.length ? `Unstitch ${node.faces.length} face${node.faces.length === 1 ? '' : 's'}` : 'Unstitch surface';
    case 'untrim-surface': return node.mode === 'all' ? 'Untrim surface (all edges)' : 'Untrim surface (holes)';
    case 'boundary-fill': return 'Boundary fill solid';
    case 'text-relief': return `${node.mode === 'emboss' ? 'Text emboss' : 'Text engrave'} · ${node.text}`;
    case 'profile-relief': return `${node.mode === 'emboss' ? 'Profile emboss' : 'Profile engrave'} ${n(node.depth)} on ${node.faces[0]}`;
    case 'driven-sketch': return 'Sketch · driven outline';
    case 'rounded-rectangle-inset': return 'Sketch · rounded inset';
    case 'sketch': return `Sketch · ${node.profile === 'loop' ? 'outline' : node.profile === 'equation-curve' ? 'equation curve' : node.profile}`;
    case 'face-end-extrude': return 'Extrude to face';
    case 'region-extrude': return `Extrude region ${n(node.height)}`;
    case 'thin-extrude': return `Thin extrude ${n(node.wallThickness)}${node.height !== undefined ? ` · ${n(node.height)}` : ''}${node.draft ? ` · ${node.draft}°` : ''}`;
    case 'extrude': {
      if (node.cutDepth === 'through') return 'Extrude · Through all';
      const s = nodes[node.sketch];
      const kind = s && s.kind === 'sketch' && s.profile === 'circle' ? 'Cylinder' : 'Extrude';
      if (node.to === 'next') return `${kind} · To next${node.draft ? ` · ${node.draft}°` : ''}`;
      if (node.to !== undefined && node.height === undefined) return `${kind} · To object${node.draft ? ` · ${node.draft}°` : ''}`;
      return `${kind} ${n(node.height ?? 0)}${node.draft ? ` · ${node.draft}°` : ''}`;
    }
    case 'revolve': return node.to !== undefined && node.angle === undefined
      ? 'Revolve · To object'
      : node.direction === 'symmetric'
        ? `Revolve ${node.angle ?? 360}° sym`
        : node.direction === 'two-sided'
          ? `Revolve ${node.angle ?? 360}° / ${node.angle2 ?? 0}°`
          : `Revolve ${node.angle ?? 360}°`;
    case 'delete-face': return node.sigs?.[node.faces[0]]?.k === 'plane'
      ? /\.face(?:#[12])?$/.test(node.faces[0]) ? 'Delete face · Heal chamfer' : 'Delete face · Heal boss'
      : node.faces[0].endsWith('.face') ? 'Delete face · Heal fillet' : 'Delete face · Heal through hole';
    case 'defeature': {
      const parts: string[] = [];
      if (node.removeHoles) parts.push(typeof node.removeHoles === 'object' && node.removeHoles.maxDiameter !== undefined ? `Holes ≤${fmt(node.removeHoles.maxDiameter)}` : 'Holes');
      if (node.removeFillets) parts.push(typeof node.removeFillets === 'object' && node.removeFillets.maxRadius !== undefined ? `Fillets ≤${fmt(node.removeFillets.maxRadius)}` : 'Fillets');
      if (node.removeChamfers) parts.push(typeof node.removeChamfers === 'object' && node.removeChamfers.maxWidth !== undefined ? `Chamfers ≤${fmt(node.removeChamfers.maxWidth)}` : 'Chamfers');
      if (node.removePockets) parts.push(typeof node.removePockets === 'object' && node.removePockets.maxDepth !== undefined ? `Pockets ≤${fmt(node.removePockets.maxDepth)}` : 'Pockets');
      if (node.removeBosses) parts.push(typeof node.removeBosses === 'object' && node.removeBosses.maxDiameter !== undefined ? `Bosses ≤${fmt(node.removeBosses.maxDiameter)}` : 'Bosses');
      return parts.length ? `Defeature (${parts.join(', ')})` : 'Defeature';
    }
    case 'split-line': {
      if (node.mode === 'silhouette') return `Split line · Silhouette (${(node.pullAxis ?? 'z').toUpperCase()})`;
      if (node.mode === 'projection') return 'Split line · Sketch projection';
      return `Split line · ${(node.planeAxis ?? 'x').toUpperCase()} = ${n(node.planeOffset ?? 0)} mm`;
    }
    case 'transform-face': return node.mode === 'normal-offset'
      ? `Offset faces ${n(node.distance ?? 0)} mm` : node.mode === 'resize-cylinder'
      ? `Resize cylinder R${n(node.radius ?? 0)} mm` : node.mode === 'translate'
      ? `Move face × ${node.faces.length}`
      : `Rotate face ${node.angle !== undefined ? n(node.angle) + '° ' : ''}× ${node.faces.length}`;
    case 'direct-move-edge': return node.mode === 'fillet'
      ? `Direct edge fillet R${n(node.radius ?? 0)} mm` : node.mode === 'chamfer'
      ? `Direct edge chamfer ${n(node.distance ?? 0)} mm` : node.mode === 'slide'
      ? `Slide edge ${n(node.distance ?? 0)} mm` : node.mode === 'tilt'
      ? `Tilt edge ${n(node.angle ?? 0)}°`
      : `Move edge × ${node.edges.length}`;
    case 'blind-drill-hole': return `Blind drill Ø${dia(node.radius)}${node.pointAngle !== undefined && node.pointAngle !== 118 ? ` · ${node.pointAngle}°` : ''}`;
    case 'hole': return (node.thread ? `Tapped ${node.thread}` : `${node.countersink ? 'Countersunk' : node.counterbore ? 'Counterbored' : 'Hole'} Ø${dia(node.radius)}`) + (node.far ? ' · Far seat' : '') + (node.pattern && node.pattern.count > 1 ? ` × ${node.pattern.count}` : '');
    case 'chamfer': return `Chamfer ${n(node.distance)}`;
    case 'draft': return node.hingeEdge === undefined
      ? (node.angle2 !== undefined
          ? (node.angle2 === node.angle ? `Draft ±${fmt(node.angle)}° × ${node.faces.length}` : `Draft ${fmt(node.angle)}°/${fmt(node.angle2)}° × ${node.faces.length}`)
          : `Draft ${fmt(node.angle)}° × ${node.faces.length}`)
      : `Pivot face ${fmt(node.angle)}°`;
    case 'full-round': return `Full round × ${node.faces.length}`;
    case 'face-fillet': return `Face fillet ${n(node.radius)}`;
    case 'face-thread': {
      const prefix = node.mode === 'cosmetic' ? 'Cosmetic Thread' : 'Thread';
      if (node.designation) return `${prefix} ${node.designation}`;
      const pitchLabel = node.pitch !== undefined ? n(node.pitch) : '?';
      return (node.diameter !== undefined ? `${prefix} M${n(node.diameter)}×${pitchLabel}` : `${prefix} ×${pitchLabel}`) + (node.hand === 'left' ? ' LH' : '');
    }
    case 'face-dome': return `${node.direction === 'concave' ? 'Dish' : 'Dome'} ${n(node.height)}${node.shape === 'spherical' ? ' · sph' : ''}`;
    case 'crush-rib': return `Crush rib ×${node.count ?? 3}${node.profile === 'flat' ? ' · flat' : ''}`;
    case 'face-knurl': {
      const pat = node.pattern === 'straight' ? 'straight' : node.pattern === 'diagonal-right' ? 'RBL' : node.pattern === 'diagonal-left' ? 'RBR' : 'diamond';
      return `Knurl ${pat} · ${node.count ?? 24}T`;
    }
    case 'split-face': return 'Split face';
    case 'thicken': {
      const labels = { sampled: 'Thicken', 'exact-planar': 'Exact planar Thicken', 'exact-cylinder': 'Exact cylinder Thicken' };
      return `${labels[node.mode ?? 'sampled']} ${node.name} ${n(node.thickness)}`;
    }
    case 'sheet-base': return `Sheet plate T${n(node.thickness)}`;
    case 'sheet-flange': return `Flange ${n(node.length)} · ${fmt(node.angle ?? 90)}°${node.cornerOverlap ? ` · ${node.cornerOverlap}` : ''}`;
    case 'sheet-hem': {
      const kind = node.hemType ?? 'open';
      return kind === 'rolled'
        ? `Hem · rolled R${n(node.radius ?? 2.5)} · ${fmt(node.angle ?? 250)}°`
        : kind === 'teardrop'
          ? `Hem · teardrop R${n(node.radius ?? 2)} · ${fmt(node.angle ?? 220)}°`
          : `Hem · ${kind} ${n(node.length ?? 8)}`;
    }
    case 'sheet-jog': return `Jog ${n(node.offset ?? 10)} × ${n(node.length ?? 15)}${node.angle !== undefined && node.angle !== 90 ? ` · ${fmt(node.angle)}°` : ''}`;
    case 'sheet-bend': return `Bend ${n(node.distance ?? 20)}${node.angle !== undefined && node.angle !== 90 ? ` · ${fmt(node.angle)}°` : ''}${node.flip ? ' · down' : ''}`;
    case 'sheet-path-flange': {
      const span = node.height ?? node.length;
      const deg = node.angle ?? node.angleDegrees;
      return `Path flange${span !== undefined ? ` ${n(span)}` : ''}${deg !== undefined ? ` · ${fmt(deg)}°` : ''}`;
    }
    case 'sheet-bead': return `Bead ${n(node.width)}×${n(node.depth)}${node.endCondition ? ` · ${node.endCondition}` : ''}`;
    case 'sheet-louver': return `Louver ${n(node.length)}×${n(node.width)}×${n(node.height)}${(node.count ?? 1) > 1 ? ` × ${node.count}` : ''}`;
    case 'sheet-extruded-hole': return `Extruded hole Ø${n(node.innerDiameter)}×${n(node.height)}${(node.count ?? 1) > 1 ? ` × ${node.count}` : ''}`;
    case 'sheet-bridge-lance': return `Bridge lance ${n(node.length)}×${n(node.width)}×${n(node.height)}${(node.count ?? 1) > 1 ? ` × ${node.count}` : ''}`;
    case 'sheet-knockout': return `Knock-out Ø${n(node.diameter)}${node.outerDiameter ? ` / Ø${n(node.outerDiameter)}` : ''}`;
    case 'sheet-card-guide': return `Card guide (${node.style === 'embossed' ? 'embossed' : 'lanced'}) ${n(node.length)} × ${n(node.slotWidth)} mm`;
    case 'sheet-half-shear': return `Half-shear (${node.shape === 'obround' ? 'obround' : 'round'}) Ø${n(node.diameter)} × ${n(node.depth)} mm`;
    case 'sheet-lance-tab': return `Lance tab ${n(node.length)}×${n(node.width)} mm (${node.bendAngle ?? 90}°${node.holeDiameter ? `, Ø${n(node.holeDiameter)}` : ''})`;
    case 'sheet-flat-cut': {
      if (node.shape === 'rectangle') return `Flat cut ${n(node.width ?? 12)}×${n(node.height ?? 8)} mm`;
      if (node.shape === 'slot') return `Flat cut slot ${n(node.length ?? 16)}×${n(node.width ?? 8)} mm`;
      return `Flat cut Ø${n(node.diameter ?? 10)} mm`;
    }
    case 'sheet-dimple': {
      const shape = node.shape ?? 'round';
      const span = shape === 'rectangle' ? `${n(node.size)}×${n(node.length ?? node.size)}` : shape === 'hex' ? `Hex ${n(node.size)}` : `Ø${n(node.size)}`;
      const hole = node.holeDiameter && Number(node.holeDiameter) > 0 ? ` · hole Ø${n(node.holeDiameter)}` : '';
      return `Dimple ${span} × ${n(node.depth)}${hole}`;
    }
    case 'sheet-convert': return `Convert to Sheet${node.thickness !== undefined ? ` T${n(node.thickness)}` : ''} · R${n(node.bendRadius)}`;
    case 'sheet-gusset': return `Bend Gusset ${n(node.width)}×${n(node.leg1)}${(node.count ?? 1) > 1 ? ` × ${node.count}` : ''}`;
    case 'sheet-lofted-flange': return `Lofted Flange T${n(node.thickness)} · ${node.forming === 'formed' ? 'Formed' : 'Bent'}`;
    case 'sheet-perforate': return `Perforate (${node.pattern}) ${n(node.holeSize)} @ ${n(node.pitch)}`;
    case 'tab-and-slot': return `Tab & Slot ${n(node.length)}×${n(node.height)}${node.count ? ` × ${node.count}` : node.pitch ? ` @ ${n(node.pitch)}` : ''}`;
    case 'finger-joint': return `Finger Joint${node.fingerCount ? ` × ${node.fingerCount}` : node.fingerWidth ? ` ${n(node.fingerWidth)}` : ''}`;
    case 'dogbone': return `Dogbone ${node.style === 't-bone' ? 'T-bone' : node.style === 'minimal' ? 'Minimal' : 'Classic'} Ø${n(node.bitDiameter)}`;
    case 'frame-member': return `Member ${sectionLabel(node.section, n)} · ${memberLength(node)}`;
    case 'frame': { const k = frameSegmentCount(nodes, node); return `Frame ${sectionLabel(node.section, n)} · ${k} member${k === 1 ? '' : 's'}${node.follows ? ` · on ${'part' in node.follows ? `${node.follows.part}'s sketch ${node.follows.sketch}` : 'skeleton' in node.follows ? `skeleton ${node.follows.skeleton + 1}` : `sketch ${node.follows.sketch + 1}`}` : ''}`; }
    case 'skeleton': return `Skeleton${node.name ? ` ${node.name}` : ''} · ${Array.isArray(node.points) ? node.points.length : 0} points, ${Array.isArray(node.segments) ? node.segments.length : 0} segments`;
    case 'sheet-corner-relief': return `Corner relief ${node.shape} ${n(node.size)}`;
    case 'sheet-contour': return `Sheet profile T${n(node.thickness)}${node.path.length > 2 ? ` · ${node.path.length - 2} bend${node.path.length > 3 ? 's' : ''}` : ''}`;
    case 'sew': return `Sew ${node.names.length} surfaces`;
    case 'fillet': {
      const base = node.radii
        ? `Fillet R${n(node.radii[0].radius)}→${n(node.radii[node.radii.length - 1].radius)}`
        : node.edgeRadii?.length
          ? `Fillet [${node.edgeRadii.map(r => n(r)).join(', ')}]`
          : node.radius !== undefined
            ? `Fillet R${n(node.radius)}`
            : 'Fillet';
      const contTag = node.section?.kind === 'conic'
        ? ` conic ρ${fmt(node.section.rho)}`
        : (node.section?.kind === 'g2' || node.continuity === 'g2' || node.continuity === 'curvature')
          ? ' G2'
          : '';
      const cornerTag = node.corner === 'g2' ? ' G2-corner' : '';
      return `${base}${contTag}${cornerTag}`;
    }
    case 'align': return 'Align';
    case 'place-on-face': {
      const parts = ['Place on face'];
      if (node.targetFaceName) parts.push(node.targetFaceName);
      if (node.gap) parts.push(`${node.gap > 0 ? '+' : ''}${fmt(node.gap)} mm`);
      if (node.spinDeg) parts.push(`${fmt(node.spinDeg)}°`);
      if (node.flip) parts.push('flip');
      return parts.join(' · ');
    }
    case 'union': return node.bossPattern ? 'Joined boss pattern' : 'Union';
    case 'intersect': return node.keepTool ? 'Intersect (keep tool)' : 'Intersect';
    case 'difference': {
      const base = node.keepTool ? 'Subtract (keep tool)' : 'Subtract';
      if (node.offset === undefined) return base;
      const offNum = typeof node.offset === 'number' ? node.offset : undefined;
      const offText = offNum !== undefined ? `${offNum > 0 ? '+' : ''}${fmt(offNum)} mm` : n(node.offset);
      const edgeTag = node.offsetEdges === 'round' ? ' · round' : '';
      return `${base} (${offText}${edgeTag})`;
    }
    case 'rib': {
      const faces = Object.entries(node.sigs ?? {});
      if (faces.length !== 1) return 'Rib';
      const [name, sig] = faces[0], sign = sig?.d?.[2];
      const [x0, y0, z0] = node.min, [x1, y1, z1] = node.max;
      if (sig?.k !== 'plane' || !Number.isFinite(sig.p?.[2]) || (sign !== 1 && sign !== -1)
        || typeof x0 !== 'number' || typeof y0 !== 'number' || typeof z0 !== 'number'
        || typeof x1 !== 'number' || typeof y1 !== 'number' || typeof z1 !== 'number') return 'Rib';
      const height = sign === 1 ? z1 - sig.p[2] : sig.p[2] - z0;
      return `Rib · ${sign === 1 ? 'Top' : 'Bottom'} ${name} · ${fmt(x1 - x0)} × ${fmt(y1 - y0)} × ${fmt(height)} mm`;
    }
    case 'rectangular-relief': return node.mode === 'emboss' ? 'Rectangular emboss' : 'Rectangular engrave';
    case 'mounting-boss': return `Mounting boss Ø${n(node.outerDiameter)} × ${n(node.height)}${node.ribCount ? ` · ${node.ribCount} ribs` : ''}`;
    case 'lip-groove': return `${node.mode === 'groove' ? 'Groove' : 'Lip'} ${n(node.lipHeight)} × ${n(node.lipThickness)} (${node.side ?? 'inner'})`;
    case 'snap-fit': return `Snap-fit ${n(node.beamLength)} × ${n(node.width)} · ${n(node.hookUndercut)}`;
    case 'snap-groove': {
      const style = node.style ?? 'pocket';
      return `Snap groove (${style}) ${n(node.width)} × ${n(node.height)} mm`;
    }
    case 'keyhole-slot': {
      const style = node.style === 'stepped' ? 'stepped' : 'through';
      return `Keyhole (${style}) Ø${n(node.headDiameter)} / ${n(node.neckWidth)} × ${n(node.slotLength)} mm`;
    }
    case 'captive-nut-slot': {
      const entry = node.entry === 'side' ? 'side' : 'drop-in';
      return `Captive nut (${entry}) AF ${n(node.acrossFlats)} × ${n(node.nutDepth)} mm`;
    }
    case 'panel-cutout': {
      const style = node.style === 'd-flat' ? 'D-flat' : node.style === 'keyed' ? 'keyed' : 'Double-D';
      return `Panel cutout (${style}) Ø${n(node.diameter)} mm`;
    }
    case 'cable-grommet': {
      const style = node.style === 'slot' ? 'slot' : node.style === 'twin' ? 'twin' : 'round';
      return `Cable grommet (${style}) Ø${n(node.boreDiameter)} mm`;
    }
    case 'vent': return `Vent (${node.pattern}) ${n(node.slotWidth)} mm`;
    case 'web': return `Web (${node.pattern}) ${n(node.ribThickness)} × ${n(node.height)} mm`;
    case 'plastic-rest': {
      const m = node.mode ?? 'raised';
      const s = node.shape ?? 'rectangle';
      const dims = s === 'circle' ? `Ø${n(node.width)}` : `${n(node.width)} × ${n(node.length ?? node.width)}`;
      return `Rest (${m}) ${dims} × ${n(node.height)} mm`;
    }
    case 'living-hinge': {
      const p = node.pattern ?? 'staggered';
      return `Living hinge (${p}) ${n(node.hingeLength)} × ${n(node.hingeWidth)} mm`;
    }
    case 'cell-grid': return `Cell grid (${node.mode} ${node.cellShape})`;
    case 'translate': return 'Move';
    case 'rotate': return `Rotate ${node.angle}°`;
    case 'mirror': {
      const verb = node.keep === false ? 'Reflect' : 'Mirror';
      if (typeof node.plane === 'string') return `${verb} ${node.plane.toUpperCase()}`;
      if (node.planeFace) return `${verb} ${node.planeFace}`;
      if (node.planeRef !== undefined) return `${verb} plane #${node.planeRef + 1}`;
      if (node.plane && typeof node.plane === 'object' && Array.isArray(node.plane.normal)) return `${verb} ${planeText(node.plane.normal)}`;
      return verb;
    }
    case 'scale': return (node.scaleX !== undefined || node.scaleY !== undefined || node.scaleZ !== undefined)
      ? `Scale ${node.scaleX ?? node.factor} × ${node.scaleY ?? node.factor} × ${node.scaleZ ?? node.factor}`
      : `Scale ×${node.factor}`;
    case 'linear-pattern': return `Pattern ×${node.count}`;
    case 'linear-span-pattern': return `Pattern ×${node.count} · span ${n(node.span)}`;
    case 'linear-feature-pattern': return `Cut pattern ×${node.count}`;
    case 'circular-feature-pattern': return `Circular pattern ×${node.count}`;
    case 'fill-feature-pattern': return `Fill cut pattern ${node.count} × ${node.count2}`;
    case 'curve-feature-pattern': return `Path cut pattern ×${node.count}`;
    case 'curve-body-pattern': return node.spacingMode === 'count' ? `Curve pattern ×${node.count ?? 1}`
      : node.spacingMode === 'spacing' ? `Curve pattern · ${node.spacing !== undefined ? n(node.spacing) : ''}`
      : `Curve pattern (${node.ratios?.length ?? 0})`;
    case 'rectangular-feature-pattern': return `Cut pattern ${node.count} × ${node.count2}`;
    case 'circular-pattern': return `Circular ×${node.count}`;
    case 'split':
      if (node.toolKind === 'sketch' || node.toolSketch !== undefined) return 'Split by sketch';
      if (node.toolKind === 'surface' || node.toolSurface !== undefined) return 'Split by surface';
      return node.normal ? `Split ${planeText(node.normal)} = ${n(node.at)}` : `Split ${node.axis.toUpperCase()}=${n(node.at)}`;
    case 'carve-views': return `Carve (${node.views.length} views)${node.softFilletRadius !== undefined ? ` · R${n(node.softFilletRadius)}` : ''}`;
    case 'separate': return 'Separate pieces';
    case 'decimate': return `Simplify mesh ${node.triangles !== undefined ? `to ${node.triangles.toLocaleString('en-US')} triangles` : node.ratio !== undefined ? `to ${+(100 * node.ratio).toPrecision(3)}%` : `within ${fmt(node.maxError ?? 0)} mm`}`;
    case 'convert-mesh-to-cad': return 'Convert mesh to B-Rep';
    case 'fit-mesh-section': return `Section curves${node.offset !== undefined ? ` @ ${n(node.offset)}` : ''}`;
    case 'shell': case 'shell-corner': return typeof node.thickness === 'number' ? `Shell ${node.thickness} mm` : `Shell ${n(node.thickness)}`;
    case 'shell-walls': return 'Shell · Per face';
    case 'import': return `Import ${node.name}`;
    case 'base-feature': return node.name ? `Base feature (${node.name})` : 'Base feature';
    case 'mesh': return `Mesh ${node.name}`;
    case 'point-cloud': return `Point cloud ${node.name}`;
    case 'subd': return `SubD ${node.name} (${node.cage.faces.length} ${node.cage.faces.every(f => f.length === 4) ? 'quads' : 'faces'})`;
    case 'library': return node.name;
    case 'rack': {
      if (!node.mesh) return `Rack m${n(node.module)} × ${node.teeth}`;
      const parent = nodes?.[node.mesh.gear];
      return parent?.kind === 'gear' ? `Rack m${n(parent.module)} × ${node.teeth}`
        : `Rack linked to feature ${node.mesh.gear + 1} × ${node.teeth}`;
    }
    case 'bearing': return `Bearing ${node.row} on step ${node.step}`;
    case 'oring-gland': return `O-ring gland (${node.gland}) for ${node.ring}`;
    case 'oring': return `O-ring in n${node.gland}`;
    case 'connector-opening': return `Connector opening for ${node.row}`;
    case 'connector-body': return `Connector body in n${node.opening}`;
    case 'gusset': return `Gusset ${fmt(node.legs[0])} × ${fmt(node.legs[1])} × ${fmt(node.thickness)} at point ${node.point} of n${node.frame}`;
    case 'end-cap': return `End cap ${node.fit === 'over' ? 'over' : 'in'} member ${node.member + 1}'s ${node.end}, ${fmt(node.thickness)} thick`;
    case 'frame-base-plate': {
      const bolts = node.boltPattern === 'none' ? 'blank' : (node.boltPattern ?? '4-bolt');
      return `Base plate ${n(node.width)} × ${n(node.length)} × ${n(node.thickness)} (${bolts})`;
    }
    case 'frame-lug': {
      const style = node.style === 'clevis' ? 'clevis' : 'lug';
      return `Mounting ${style} ${n(node.width)} × ${n(node.height)} · Ø${n(node.holeDiameter)}`;
    }
    case 'frame-clamp': {
      const style = node.style === 'p-clip' ? 'P-clip' : 'U-strap';
      return `Tube clamp ${style} Ø${n(node.tubeDiameter)} × ${n(node.bandWidth)}`;
    }
    case 'frame-splice': {
      const bolts = 2 * (node.boltsPerSide ?? 2) * (node.boltRows ?? 2);
      return `Splice plate ${n(node.length)} × ${n(node.width)} (${bolts}×Ø${n(node.boltDiameter)})`;
    }
    case 'weld-bead': {
      const on = 'member' in node.on ? `member ${node.on.member + 1}'s ${node.on.end}`
        : 'gusset' in node.on ? `gusset n${node.on.gusset}` : `cap n${node.on.cap}`;
      return `Weld bead ${n(node.leg)} on ${on}`;
    }
    case 'key': return `Key ${node.width !== undefined ? `${fmt(node.width)} wide, ` : ''}${fmt(node.height)} high${node.length !== undefined ? `, ${fmt(node.length)} long` : ''} in keyseat ${node.keyseat}`;
    case 'keyway': return `Keyway ${n(node.width)} × ${n(node.depth)}`;
    case 'retaining-ring': return `Retaining ring ${fmt(node.thickness)} to Ø${fmt(node.outerDiameter)} in groove ${node.groove}`;
    case 'pin': return `Pin${node.diameter !== undefined ? ` Ø${fmt(node.diameter)}` : ''} in hole ${node.hole}`;
    case 'shaft': { const L = node.steps.reduce((s, x) => s + (typeof x.length === 'number' ? x.length : NaN), 0), d = node.steps.map(x => typeof x.diameter === 'number' ? x.diameter : NaN); return `Shaft ${node.steps.length} step${node.steps.length === 1 ? '' : 's'} Ø${fmt(Math.min(...d))}–Ø${fmt(Math.max(...d))} × ${fmt(L)}${node.steps.some(x => x.keyseats?.length) ? ', keyed' : ''}`; }
    case 'spring': return node.type === 'extension' ? `Extension spring d${n(node.wire)} × Ø${n(node.diameter)}, ${fmt(node.activeCoils)} coils (${node.hooks === 'crossover' ? 'crossover hooks' : 'machine loops'})`
      : node.type === 'torsion' ? `Torsion spring d${n(node.wire)} × Ø${n(node.diameter)}, ${fmt(node.activeCoils)} coils`
      : `${node.ends === 'open' ? 'Open' : node.ends === 'closed' ? 'Closed' : 'Ground'} spring d${n(node.wire)} × Ø${n(node.diameter)}, ${fmt(node.activeCoils)} coils`;
    case 'sprocket': return `Sprocket z${node.teeth} for ${node.row}, tip Ø${fmt(node.tip)}`;
    case 'pulley': return `Pulley for ${node.row}${node.teeth ? ` z${node.teeth}` : node.diameter ? ` Ø${fmt(node.diameter)}` : ''}`;
    case 'belt': return `${node.row} on features ${node.wheels[0] + 1} and ${node.wheels[1] + 1}`;
    case 'coupling': return `Coupling ${node.row}`;
    case 'cam': { const top = Math.max(...node.segments.map(g => g.to ?? 0)), osc = node.motion === 'oscillating'; return `Cam for ${osc ? 'an oscillating' : 'a'} ${node.follower === 'flat' ? 'flat-faced' : 'roller'} follower, base R${fmt(node.base)}, ${osc ? `swing ${fmt(top)}°` : `lift ${fmt(top)}`}`; }
    case 'pipe-flange': {
      const style = node.style === 'weld-neck' ? 'Weld-neck' : node.style === 'blind' ? 'Blind' : 'Slip-on';
      return `${style} flange Ø${n(node.outerDiameter)} · ${node.boltCount ?? 6}×Ø${n(node.boltHoleDiameter)}`;
    }
    case 'lobed-knob': {
      const lobes = node.lobeCount ?? 5;
      return `Star knob ${lobes}-lobe Ø${n(node.outerDiameter)}`;
    }
    case 'ratchet-wheel': {
      return `Ratchet wheel z${node.toothCount ?? 16} Ø${n(node.outerDiameter)}`;
    }
    case 'geneva-wheel': return `Geneva wheel ${node.slotCount}-slot · C${n(node.centerDistance)} · pin Ø${n(node.pinDiameter)}`;
    case 'handwheel': {
      const spokes = node.spokeCount ?? 3;
      return `Handwheel ${spokes}-spoke Ø${n(node.outerDiameter)}`;
    }
    case 'eye-bolt': {
      const label = node.style === 'nut' ? 'Eye nut' : 'Eye bolt';
      return `${label} Ø${n(node.eyeInnerDiameter)} × ${n(node.ringDiameter)}`;
    }
    case 'shaft-collar': {
      const style = node.style === 'set-screw' ? 'Set-screw' : 'Split-clamp';
      return `Shaft collar (${style}) Ø${n(node.boreDiameter)}/${n(node.outerDiameter)}`;
    }
    case 'bellcrank': return `Bellcrank ${node.armAngle ?? 90}° · ${n(node.arm1Length)}/${n(node.arm2Length)} mm`;
    case 't-slot-nut': {
      const tag = node.style === 'extrusion' ? 'Extrusion T-nut' : 'DIN 508 T-nut';
      return `${tag} ${n(node.flangeWidth)}×${n(node.length)}`;
    }
    case 'clevis-fork': return `Clevis Fork ${n(node.slotWidth)}×${n(node.slotDepth)} · Ø${n(node.pinBoreDiameter ?? 10)}`;
    case 'turnbuckle': return `${node.style === 'hex-body' ? 'Hex' : 'Open'} Turnbuckle ${n(node.bodyLength)} × Ø${n(node.boreDiameter ?? 10)}`;
    case 'jaw-coupling': return `Jaw Coupling ${node.jawCount ?? 3}J · Ø${n(node.outerDiameter)}`;
    case 'pillow-block': return `Pillow Block Ø${n(node.boreDiameter)} · H${n(node.centerHeight)}`;
    case 'frame-corner-bracket': return `Corner Bracket ${n(node.legLength)}×${n(node.legHeight)} · W${n(node.width)}`;
    case 'wing-nut': return `Wing Nut Ø${n(node.boreDiameter ?? 8)} · ${n(node.wingSpan)} mm`;
    case 'rod-end': return `Rod End Ø${n(node.boreDiameter)} · ${node.shankStyle === 'female' ? 'Female' : 'Male'}`;
    case 'worm-wheel': return `Throated worm wheel m_x${n(node.module)} z${node.teeth}`;
    case 'worm': { const w = wormOf(node, nodes); return `Worm ${node.form} m_x${w ? fmt(+w.mx.toFixed(4)) : '?'} ×${node.starts}${w ? ` Ø${fmt(+w.d1.toFixed(3))}` : ''}`; }
    case 'bolt': return `Bolt ${node.size} ${node.head ?? 'hex'} × ${n(node.length)}${node.modelled ? ' (modelled)' : ''}`;
    case 'nut': return `Nut ${node.size}${node.modelled ? ' (modelled)' : ''}`;
    case 'bevel-gear': { const t = bevelTeeth(node, nodes), spiral = bevelSpiral(node, nodes); return `${spiral ? 'Spiral bevel gear' : 'Bevel gear'} m${n(node.module)} z${t.teeth}/${t.mateTeeth}${spiral ? ' (ideal model)' : ''}`; }
    case 'internal-gear': return `${node.helixAngle ? 'Helical internal gear mn' : 'Internal gear m'}${n(node.module)} z${node.teeth}`;
    case 'gear': return `${node.helixAngle || (node.mesh && nodes && helical(nodes, node.mesh.gear)) ? 'Helical gear mn' : 'Spur gear m'}${n(node.module)} z${node.teeth}`;
    case 'thread': return node.hex?.internal ? `Nut M${fmt(node.diameter)}×${fmt(node.pitch)}` : `${node.hex ? 'Bolt' : 'Threaded rod'} M${fmt(node.diameter)}×${fmt(node.pitch)} × ${fmt(node.length ?? 0)}`;
    case 'loft': {
      const twoRuled = node.sections.length === 2 && !Object.hasOwn(node, 'guide') && !Object.hasOwn(node, 'guides')
        && node.sections.every(section => section !== null && typeof section === 'object' && !Array.isArray(section) && !Object.hasOwn(section, 'frame'));
      return `Loft ${node.sections.length} sections${node.smooth && !twoRuled ? ' · smooth' : ''}`;
    }
    case 'sweep': return `Pipe ${node.path.length === 1 ? '1 step' : `${node.path.length} steps`}`;
    case 'sweep-curve': return `Sweep along ${node.name}`;
  }
  return `Feature ${index + 1}`;
}

/**
 * Clean-room `.kicad_pcb` S-expression data extractor, text-variable expander,
 * stackup parser, and embedded 3D file decoder.
 */
import {
  parseKicadSexpr,
  sexprAt,
  sexprChild,
  sexprChildren,
  sexprNum,
  sexprTag,
  sexprText,
  sexprXY,
  sexprXYZ,
  type KicadSexprList,
} from './kicad-sexpr.js';

export type KicadBoardSide = 'F.Cu' | 'B.Cu';

export interface KicadTitleBlock {
  readonly title?: string;
  readonly date?: string;
  readonly revision?: string;
  readonly company?: string;
  readonly comments: Readonly<Record<number, string>>;
}

export interface KicadLayerDef {
  readonly id: number;
  readonly name: string;
  readonly canonicalName: string;
  readonly type: string;
  readonly userName?: string;
}

export interface KicadStackupLayer {
  readonly name: string;
  readonly canonicalName: string;
  readonly type: string;
  readonly thicknessMM: number;
  readonly material?: string;
  readonly color?: string;
  readonly dielectric?: number;
}

export interface KicadPoint2 {
  readonly x: number;
  readonly y: number;
}

export interface KicadGraphicShape {
  readonly kind: 'line' | 'rect' | 'circle' | 'arc' | 'poly' | 'curve' | 'text';
  readonly layer: string;
  readonly width: number;
  readonly fill?: boolean;
  readonly start?: KicadPoint2;
  readonly mid?: KicadPoint2;
  readonly end?: KicadPoint2;
  readonly center?: KicadPoint2;
  readonly angleDeg?: number;
  readonly pts?: readonly KicadPoint2[];
  readonly text?: string;
  readonly at?: { readonly x: number; readonly y: number; readonly angle: number };
  readonly fontSizeMM?: number;
  readonly hidden?: boolean;
  readonly tag?: string;
}

export interface KicadTrackSegment {
  readonly kind: 'segment' | 'arc';
  readonly start: KicadPoint2;
  readonly mid?: KicadPoint2;
  readonly end: KicadPoint2;
  readonly width: number;
  readonly layer: string;
  readonly netId: number;
  readonly netName?: string;
}

export interface KicadVia {
  readonly at: KicadPoint2;
  readonly size: number;
  readonly drill: number;
  readonly layers: readonly [string, string];
  readonly netId: number;
  readonly netName?: string;
}

export interface KicadKeepoutRules {
  readonly tracks: 'allowed' | 'not_allowed';
  readonly vias: 'allowed' | 'not_allowed';
  readonly pads: 'allowed' | 'not_allowed';
  readonly copperpour: 'allowed' | 'not_allowed';
  readonly footprints: 'allowed' | 'not_allowed';
  readonly maxHeightMM?: number;
}

export interface KicadZone {
  readonly name?: string;
  readonly layer: string;
  readonly layers: readonly string[];
  readonly netId: number;
  readonly netName?: string;
  readonly outline: readonly KicadPoint2[];
  readonly filledPolygons: readonly {
    readonly layer: string;
    readonly pts: readonly KicadPoint2[];
  }[];
  readonly keepout: boolean;
  readonly keepoutRules?: KicadKeepoutRules;
}

export interface KicadPad {
  readonly number: string;
  readonly type: 'thru_hole' | 'smd' | 'connect' | 'np_thru_hole';
  readonly shape: 'circle' | 'rect' | 'oval' | 'roundrect' | 'trapezoid' | 'custom';
  /** Footprint-local position before applying footprint `(at fx fy angle)`. */
  readonly localAt: { readonly x: number; readonly y: number; readonly angle: number };
  /** Absolute pad orientation in degrees as stored in `.kicad_pcb`. */
  readonly boardAngleDeg: number;
  readonly size: readonly [number, number];
  readonly roundrectRatio: number;
  readonly layers: readonly string[];
  readonly drill?: {
    readonly shape: 'circle' | 'oval';
    readonly width: number;
    readonly height: number;
    readonly offset: readonly [number, number];
  };
  readonly netId: number;
  readonly netName?: string;
  readonly customPrimitives?: readonly KicadGraphicShape[];
  readonly castellated?: boolean;
}

export interface KicadFootprintModel {
  readonly path: string;
  readonly expandedPath: string;
  readonly offsetMM: readonly [number, number, number];
  readonly scale: readonly [number, number, number];
  readonly rotateDeg: readonly [number, number, number];
  readonly hidden: boolean;
}

export interface KicadFootprint {
  readonly id: string;
  readonly libraryName: string;
  readonly side: KicadBoardSide;
  readonly at: { readonly x: number; readonly y: number; readonly angle: number };
  readonly refdes: string;
  readonly value: string;
  readonly heightMM?: number;
  readonly properties: Readonly<Record<string, string>>;
  readonly pads: readonly KicadPad[];
  readonly graphics: readonly KicadGraphicShape[];
  readonly models: readonly KicadFootprintModel[];
}

export interface KicadEmbeddedFile {
  readonly name: string;
  readonly uuid?: string;
  readonly type: string;
  readonly rawData: string;
  readonly decodedText?: string;
  readonly compression?: 'none' | 'gzip' | 'zlib' | 'zstd' | 'unknown';
  readonly rawBytes?: Uint8Array;
}

export interface KicadPcbRaw {
  readonly version: number;
  readonly generator?: string;
  readonly thicknessMM: number;
  readonly auxAxisOrigin?: KicadPoint2;
  readonly titleBlock: KicadTitleBlock;
  readonly textVariables: Readonly<Record<string, string>>;
  readonly layers: readonly KicadLayerDef[];
  readonly stackup: readonly KicadStackupLayer[];
  readonly copperLayerOrder: readonly string[];
  readonly nets: Readonly<Record<number, string>>;
  readonly graphics: readonly KicadGraphicShape[];
  readonly tracks: readonly KicadTrackSegment[];
  readonly vias: readonly KicadVia[];
  readonly zones: readonly KicadZone[];
  readonly footprints: readonly KicadFootprint[];
  readonly embeddedFiles: readonly KicadEmbeddedFile[];
}

/** Normalize KiCad 5..9 layer aliases (`F.Silkscreen` -> `F.SilkS`, `B.Silkscreen` -> `B.SilkS`). */
export function canonicalizeKicadLayerName(name: string): string {
  if (name === 'F.Silkscreen') return 'F.SilkS';
  if (name === 'B.Silkscreen') return 'B.SilkS';
  return name;
}

const MAX_KICAD_VAR_DEPTH = 8;
const MAX_KICAD_VAR_EXPANDED_LENGTH = 65_536;
const MAX_KICAD_VAR_SUBSTITUTIONS = 4_096;

/** Expand `${VAR}` expressions with active-stack cycle detection and exponential-expansion budgets (#4508). */
export function expandKicadTextVariables(
  text: string,
  variables: Readonly<Record<string, string>>,
  extras?: Readonly<Record<string, string>>,
): string {
  if (!text.includes('${')) return text;
  if (text.length > MAX_KICAD_VAR_EXPANDED_LENGTH) {
    throw new RangeError(`KiCad text variable input length (${text.length}) exceeds maximum (${MAX_KICAD_VAR_EXPANDED_LENGTH}).`);
  }
  const active = new Set<string>();
  let totalSubstitutions = 0;

  const expand = (input: string, depth: number): string => {
    if (!input.includes('${') || depth >= MAX_KICAD_VAR_DEPTH) return input;
    const re = /\$\{([A-Za-z0-9_.-]+)\}/g;
    let out = '';
    let lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(input)) !== null) {
      out += input.slice(lastIndex, match.index);
      lastIndex = match.index + match[0].length;
      const key = match[1];
      let replacement: string | undefined;
      if (extras && Object.prototype.hasOwnProperty.call(extras, key)) {
        replacement = extras[key];
      } else if (Object.prototype.hasOwnProperty.call(variables, key)) {
        replacement = variables[key];
      }
      if (replacement === undefined || active.has(key)) {
        out += match[0];
      } else {
        if (++totalSubstitutions > MAX_KICAD_VAR_SUBSTITUTIONS) {
          throw new RangeError(`KiCad text variable expansion exceeded maximum substitution budget (${MAX_KICAD_VAR_SUBSTITUTIONS}).`);
        }
        active.add(key);
        const expanded = expand(replacement, depth + 1);
        active.delete(key);
        out += expanded;
      }
      if (out.length > MAX_KICAD_VAR_EXPANDED_LENGTH) {
        throw new RangeError(`KiCad text variable expansion exceeded maximum output length (${MAX_KICAD_VAR_EXPANDED_LENGTH}).`);
      }
    }
    out += input.slice(lastIndex);
    if (out.length > MAX_KICAD_VAR_EXPANDED_LENGTH) {
      throw new RangeError(`KiCad text variable expansion exceeded maximum output length (${MAX_KICAD_VAR_EXPANDED_LENGTH}).`);
    }
    return out;
  };

  return expand(text, 0);
}

function decodeBase64Bytes(b64: string): Uint8Array | null {
  const clean = b64.replace(/\s+/g, '');
  if (!clean) return new Uint8Array(0);
  try {
    if (typeof atob === 'function') {
      const bin = atob(clean);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const lookup = new Int16Array(256).fill(-1);
    for (let i = 0; i < alphabet.length; i++) lookup[alphabet.charCodeAt(i)] = i;
    const stripped = clean.replace(/=+$/, '');
    const out = new Uint8Array(Math.floor((stripped.length * 3) / 4));
    let bi = 0, buf = 0, bits = 0;
    for (let i = 0; i < stripped.length; i++) {
      const v = lookup[stripped.charCodeAt(i) & 0xff];
      if (v < 0) return null;
      buf = (buf << 6) | v;
      bits += 6;
      if (bits >= 8) {
        bits -= 8;
        out[bi++] = (buf >> bits) & 0xff;
      }
    }
    return out;
  } catch {
    return null;
  }
}

function parsePointsList(listNode: KicadSexprList | undefined): KicadPoint2[] {
  if (!listNode) return [];
  const out: KicadPoint2[] = [];
  for (let i = 1; i < listNode.length; i++) {
    const xy = sexprXY(listNode[i]);
    if (xy) out.push({ x: xy[0], y: xy[1] });
  }
  return out;
}

function parseGraphicNode(
  node: KicadSexprList,
  vars: Readonly<Record<string, string>>,
  fpExtras?: Readonly<Record<string, string>>,
): KicadGraphicShape | null {
  const tag = sexprTag(node);
  if (!tag) return null;
  const baseTag = tag.startsWith('fp_') ? tag.slice(3) : tag.startsWith('gr_') ? tag.slice(3) : tag;
  const layer = canonicalizeKicadLayerName(sexprText(sexprChild(node, 'layer')?.[1]) ?? 'Dwgs.User');
  const strokeNode = sexprChild(node, 'stroke');
  const width =
    sexprNum(sexprChild(strokeNode, 'width')?.[1]) ??
    sexprNum(sexprChild(node, 'width')?.[1]) ??
    0.15;
  const fillAtom = sexprText(sexprChild(node, 'fill')?.[1]);
  const fill = fillAtom === 'yes' || fillAtom === 'solid';

  if (baseTag === 'line') {
    const s = sexprXY(sexprChild(node, 'start')), e = sexprXY(sexprChild(node, 'end'));
    if (!s || !e) return null;
    return { kind: 'line', layer, width, start: { x: s[0], y: s[1] }, end: { x: e[0], y: e[1] } };
  }
  if (baseTag === 'rect') {
    const s = sexprXY(sexprChild(node, 'start')), e = sexprXY(sexprChild(node, 'end'));
    if (!s || !e) return null;
    return { kind: 'rect', layer, width, fill, start: { x: s[0], y: s[1] }, end: { x: e[0], y: e[1] } };
  }
  if (baseTag === 'circle') {
    const c = sexprXY(sexprChild(node, 'center')), e = sexprXY(sexprChild(node, 'end'));
    if (!c || !e) return null;
    return { kind: 'circle', layer, width, fill, center: { x: c[0], y: c[1] }, end: { x: e[0], y: e[1] } };
  }
  if (baseTag === 'arc') {
    const s = sexprXY(sexprChild(node, 'start'));
    const m = sexprXY(sexprChild(node, 'mid'));
    const e = sexprXY(sexprChild(node, 'end'));
    const angle = sexprNum(sexprChild(node, 'angle')?.[1]);
    if (!s || !e) return null;
    if (m) {
      return { kind: 'arc', layer, width, start: { x: s[0], y: s[1] }, mid: { x: m[0], y: m[1] }, end: { x: e[0], y: e[1] } };
    }
    return {
      kind: 'arc',
      layer,
      width,
      start: { x: s[0], y: s[1] },
      end: { x: e[0], y: e[1] },
      ...(angle !== null ? { angleDeg: angle } : {}),
    };
  }
  if (baseTag === 'poly') {
    const pts = parsePointsList(sexprChild(node, 'pts'));
    if (pts.length < 3) return null;
    return { kind: 'poly', layer, width, fill, pts };
  }
  if (baseTag === 'curve' || baseTag === 'bezier') {
    const pts = parsePointsList(sexprChild(node, 'pts'));
    if (pts.length < 2) return null;
    return { kind: 'curve', layer, width, pts };
  }
  if (baseTag === 'text' || baseTag === 'text_box' || baseTag === 'property') {
    let rawText: string | null = null;
    if (baseTag === 'property') {
      const propName = sexprText(node[1]);
      rawText = sexprText(node[2]);
      if (propName !== 'Reference' && propName !== 'Value') {
        // KiCad 8/9 non-Reference/Value footprint properties rarely display on silkscreen unless unhidden
        const hideAtom = sexprText(sexprChild(node, 'hide')?.[1]) ?? (node.some(x => sexprText(x) === 'hide') ? 'yes' : null);
        if (hideAtom === 'yes') return null;
      }
    } else if (tag === 'fp_text') {
      rawText = sexprText(node[2]);
    } else {
      rawText = sexprText(node[1]);
    }
    if (rawText === null) return null;
    const hidden = sexprText(sexprChild(node, 'hide')?.[1]) === 'yes' || node.some(x => sexprText(x) === 'hide');
    const at = sexprAt(sexprChild(node, 'at'));
    if (!at) return null;
    const effects = sexprChild(node, 'effects');
    const font = sexprChild(effects, 'font');
    const fontXY = sexprXY(sexprChild(font, 'size'));
    const fontSizeMM = fontXY ? fontXY[1] : 1.0;
    const expanded = expandKicadTextVariables(rawText, vars, fpExtras);
    return { kind: 'text', layer, width, text: expanded, at, fontSizeMM, hidden };
  }
  return null;
}

function expandKicadLayerPattern(pattern: string, copperOrder: readonly string[]): string[] {
  const c = canonicalizeKicadLayerName(pattern);
  if (c === '*.Cu') return [...copperOrder];
  if (c === 'F&B.Cu') return copperOrder.filter(l => l === 'F.Cu' || l === 'B.Cu');
  if (c === '*.Mask') return ['F.Mask', 'B.Mask'];
  if (c === '*.Paste') return ['F.Paste', 'B.Paste'];
  if (c === '*.SilkS' || c === '*.Silkscreen') return ['F.SilkS', 'B.SilkS'];
  if (c === '*.CrtYd') return ['F.CrtYd', 'B.CrtYd'];
  if (c === '*.Fab') return ['F.Fab', 'B.Fab'];
  return [c];
}

function decodeEmbeddedData(rawAtoms: string): Pick<KicadEmbeddedFile, 'decodedText' | 'compression' | 'rawBytes'> {
  const trimmed = rawAtoms.trim();
  if (trimmed.startsWith('ISO-10303-21') || trimmed.startsWith('#VRML') || trimmed.startsWith('solid ')) {
    return { decodedText: rawAtoms, compression: 'none' };
  }
  const bytes = decodeBase64Bytes(trimmed);
  if (!bytes || !bytes.length) return { compression: 'unknown' };
  // Detect gzip (1f 8b), zstd (28 b5 2f fd), or zlib (78 xx)
  if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    return { compression: 'gzip', rawBytes: bytes };
  }
  if (bytes.length >= 4 && bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd) {
    return { compression: 'zstd', rawBytes: bytes };
  }
  if (bytes.length >= 2 && bytes[0] === 0x78 && (bytes[1] === 0x01 || bytes[1] === 0x9c || bytes[1] === 0xda)) {
    return { compression: 'zlib', rawBytes: bytes };
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    return { decodedText: text, compression: 'none', rawBytes: bytes };
  } catch {
    return { compression: 'unknown', rawBytes: bytes };
  }
}

/**
 * Parse raw KiCad `.kicad_pcb` S-expression text into structured ECAD records with
 * expanded `${VAR}` text variables, stackup layers, tracks, vias, zones, footprints, and embedded models.
 */
export function parseKicadPcbRaw(
  source: string,
  options: { readonly textVariables?: Readonly<Record<string, string>>; readonly fileName?: string } = {},
): KicadPcbRaw {
  const top = parseKicadSexpr(source);
  const root = top.find(node => Array.isArray(node) && sexprText(node[0]) === 'kicad_pcb') as KicadSexprList | undefined;
  if (!root) {
    throw new Error('Invalid .kicad_pcb source: expected top-level (kicad_pcb ...) list');
  }

  const version = sexprNum(sexprChild(root, 'version')?.[1]) ?? 20240108;
  const generator = sexprText(sexprChild(root, 'generator')?.[1]) ?? undefined;
  const thicknessNode = sexprChild(sexprChild(root, 'general'), 'thickness');
  let thicknessMM = 1.6;
  if (thicknessNode) {
    const parsedThickness = sexprNum(thicknessNode[1]);
    if (parsedThickness === null || !Number.isFinite(parsedThickness) || parsedThickness <= 0) {
      throw new RangeError(
        `Invalid .kicad_pcb board thickness (${String(thicknessNode[1])}): thickness must be a positive finite number in mm`,
      );
    }
    thicknessMM = parsedThickness;
  }
  const setup = sexprChild(root, 'setup');
  const auxXY = sexprXY(sexprChild(setup, 'aux_axis_origin'));
  const auxAxisOrigin = auxXY ? { x: auxXY[0], y: auxXY[1] } : undefined;

  const tbNode = sexprChild(root, 'title_block');
  const comments: Record<number, string> = {};
  for (const cNode of sexprChildren(tbNode, 'comment')) {
    const idx = sexprNum(cNode[1]);
    const val = sexprText(cNode[2]);
    if (idx !== null && val !== null) comments[idx] = val;
  }
  const titleBlock: KicadTitleBlock = {
    title: sexprText(sexprChild(tbNode, 'title')?.[1]) ?? undefined,
    date: sexprText(sexprChild(tbNode, 'date')?.[1]) ?? undefined,
    revision: sexprText(sexprChild(tbNode, 'rev')?.[1]) ?? undefined,
    company: sexprText(sexprChild(tbNode, 'company')?.[1]) ?? undefined,
    comments,
  };

  // Text variable dictionary: title_block -> board property/text_var -> caller overrides
  const textVariables: Record<string, string> = {};
  if (titleBlock.title !== undefined) textVariables.TITLE = titleBlock.title;
  if (titleBlock.date !== undefined) {
    textVariables.ISSUE_DATE = titleBlock.date;
    textVariables.DATE = titleBlock.date;
  }
  if (titleBlock.revision !== undefined) {
    textVariables.REVISION = titleBlock.revision;
    textVariables.REV = titleBlock.revision;
  }
  if (titleBlock.company !== undefined) textVariables.COMPANY = titleBlock.company;
  for (const [k, v] of Object.entries(comments)) textVariables[`COMMENT${k}`] = v;
  textVariables.THICKNESS = String(thicknessMM);
  if (options.fileName) textVariables.FILENAME = options.fileName;

  for (const prop of [...sexprChildren(root, 'property'), ...sexprChildren(root, 'text_var')]) {
    const k = sexprText(prop[1]);
    const v = sexprText(prop[2]);
    if (k && v !== null) textVariables[k] = v;
  }
  if (options.textVariables) {
    for (const [k, v] of Object.entries(options.textVariables)) textVariables[k] = v;
  }

  // Layers
  const layers: KicadLayerDef[] = [];
  const layersNode = sexprChild(root, 'layers');
  if (layersNode) {
    for (let i = 1; i < layersNode.length; i++) {
      const l = layersNode[i];
      if (!Array.isArray(l)) continue;
      const id = sexprNum(l[0]);
      const name = sexprText(l[1]);
      const type = sexprText(l[2]) ?? 'user';
      const userName = sexprText(l[3]) ?? undefined;
      if (id !== null && name) {
        layers.push({ id, name, canonicalName: canonicalizeKicadLayerName(name), type, ...(userName ? { userName } : {}) });
      }
    }
  }
  const copperLayers = layers
    .filter(l => l.canonicalName === 'F.Cu' || l.canonicalName === 'B.Cu' || /^In\d+\.Cu$/.test(l.canonicalName))
    .sort((a, b) => a.id - b.id)
    .map(l => l.canonicalName);
  const copperLayerOrder = copperLayers.length ? copperLayers : ['F.Cu', 'B.Cu'];

  // Stackup
  const stackup: KicadStackupLayer[] = [];
  const stackupNode = sexprChild(setup, 'stackup');
  if (stackupNode) {
    for (const ln of sexprChildren(stackupNode, 'layer')) {
      const name = sexprText(ln[1]);
      if (!name) continue;
      const type = sexprText(sexprChild(ln, 'type')?.[1]) ?? 'user';
      const thickness = sexprNum(sexprChild(ln, 'thickness')?.[1]) ?? 0.035;
      const material = sexprText(sexprChild(ln, 'material')?.[1]) ?? undefined;
      const color = sexprText(sexprChild(ln, 'color')?.[1]) ?? undefined;
      const dielectric = sexprNum(sexprChild(ln, 'epsilon_r')?.[1]) ?? undefined;
      stackup.push({
        name,
        canonicalName: canonicalizeKicadLayerName(name),
        type,
        thicknessMM: thickness,
        ...(material ? { material } : {}),
        ...(color ? { color } : {}),
        ...(dielectric !== undefined ? { dielectric } : {}),
      });
    }
  }

  // Nets
  const nets: Record<number, string> = {};
  for (const nn of sexprChildren(root, 'net')) {
    const id = sexprNum(nn[1]);
    const name = sexprText(nn[2]);
    if (id !== null && name !== null) nets[id] = name;
  }

  // Board-level graphics (Edge.Cuts, SilkS, CrtYd, Fab, Mask, etc.)
  const graphics: KicadGraphicShape[] = [];
  for (const tagName of ['gr_line', 'gr_rect', 'gr_circle', 'gr_arc', 'gr_poly', 'gr_curve', 'gr_bezier', 'gr_text', 'gr_text_box'] as const) {
    for (const node of sexprChildren(root, tagName)) {
      const g = parseGraphicNode(node, textVariables);
      if (g) graphics.push(g);
    }
  }

  // Copper tracks & arcs
  const tracks: KicadTrackSegment[] = [];
  for (const node of sexprChildren(root, 'segment')) {
    const s = sexprXY(sexprChild(node, 'start')), e = sexprXY(sexprChild(node, 'end'));
    const width = sexprNum(sexprChild(node, 'width')?.[1]) ?? 0.25;
    const layer = canonicalizeKicadLayerName(sexprText(sexprChild(node, 'layer')?.[1]) ?? 'F.Cu');
    const netId = sexprNum(sexprChild(node, 'net')?.[1]) ?? 0;
    if (s && e) tracks.push({ kind: 'segment', start: { x: s[0], y: s[1] }, end: { x: e[0], y: e[1] }, width, layer, netId, netName: nets[netId] });
  }
  for (const node of sexprChildren(root, 'arc')) {
    const s = sexprXY(sexprChild(node, 'start')), m = sexprXY(sexprChild(node, 'mid')), e = sexprXY(sexprChild(node, 'end'));
    const width = sexprNum(sexprChild(node, 'width')?.[1]) ?? 0.25;
    const layer = canonicalizeKicadLayerName(sexprText(sexprChild(node, 'layer')?.[1]) ?? 'F.Cu');
    const netId = sexprNum(sexprChild(node, 'net')?.[1]) ?? 0;
    if (s && e) tracks.push({ kind: 'arc', start: { x: s[0], y: s[1] }, ...(m ? { mid: { x: m[0], y: m[1] } } : {}), end: { x: e[0], y: e[1] }, width, layer, netId, netName: nets[netId] });
  }

  // Vias
  const vias: KicadVia[] = [];
  for (const node of sexprChildren(root, 'via')) {
    const at = sexprAt(sexprChild(node, 'at'));
    const size = sexprNum(sexprChild(node, 'size')?.[1]) ?? 0.8;
    const drill = sexprNum(sexprChild(node, 'drill')?.[1]) ?? 0.4;
    const layersNodeVia = sexprChild(node, 'layers');
    const l0 = canonicalizeKicadLayerName(sexprText(layersNodeVia?.[1]) ?? 'F.Cu');
    const l1 = canonicalizeKicadLayerName(sexprText(layersNodeVia?.[2]) ?? 'B.Cu');
    const netId = sexprNum(sexprChild(node, 'net')?.[1]) ?? 0;
    if (at) vias.push({ at: { x: at.x, y: at.y }, size, drill, layers: [l0, l1], netId, netName: nets[netId] });
  }

  // Zones (outer outlines + filled polygons)
  const zones: KicadZone[] = [];
  for (const node of sexprChildren(root, 'zone')) {
    const netId = sexprNum(sexprChild(node, 'net')?.[1]) ?? 0;
    const netName = sexprText(sexprChild(node, 'net_name')?.[1]) ?? nets[netId];
    const singleLayer = sexprText(sexprChild(node, 'layer')?.[1]);
    const layersAttr = sexprChild(node, 'layers');
    const zLayers: string[] = [];
    if (singleLayer) zLayers.push(canonicalizeKicadLayerName(singleLayer));
    if (layersAttr) {
      for (let i = 1; i < layersAttr.length; i++) {
        const s = sexprText(layersAttr[i]);
        if (s) zLayers.push(...expandKicadLayerPattern(s, copperLayerOrder));
      }
    }
    const layer = zLayers[0] ?? 'F.Cu';
    const outline = parsePointsList(sexprChild(sexprChild(node, 'polygon'), 'pts'));
    const filledPolygons: { layer: string; pts: KicadPoint2[] }[] = [];
    for (const fp of sexprChildren(node, 'filled_polygon')) {
      const fLayer = canonicalizeKicadLayerName(sexprText(sexprChild(fp, 'layer')?.[1]) ?? layer);
      const pts = parsePointsList(sexprChild(fp, 'pts'));
      if (pts.length >= 3) filledPolygons.push({ layer: fLayer, pts });
    }
    const keepoutNode = sexprChild(node, 'keepout');
    const keepout = !!keepoutNode;
    let keepoutRules: KicadKeepoutRules | undefined;
    if (keepoutNode) {
      const ruleOf = (tag: string): 'allowed' | 'not_allowed' =>
        sexprText(sexprChild(keepoutNode, tag)?.[1]) === 'not_allowed' ? 'not_allowed' : 'allowed';
      const maxHeightRaw = sexprNum(sexprChild(keepoutNode, 'max_height')?.[1])
        ?? sexprNum(sexprChild(node, 'max_height')?.[1]);
      keepoutRules = {
        tracks: ruleOf('tracks'),
        vias: ruleOf('vias'),
        pads: ruleOf('pads'),
        copperpour: ruleOf('copperpour'),
        footprints: ruleOf('footprints'),
        ...(maxHeightRaw !== null && Number.isFinite(maxHeightRaw) && maxHeightRaw >= 0
          ? { maxHeightMM: maxHeightRaw }
          : {}),
      };
    }
    const zoneName = sexprText(sexprChild(node, 'name')?.[1]) ?? undefined;
    zones.push({
      ...(zoneName ? { name: zoneName } : {}),
      layer,
      layers: zLayers.length ? zLayers : [layer],
      netId,
      netName,
      outline,
      filledPolygons,
      keepout,
      ...(keepoutRules ? { keepoutRules } : {}),
    });
  }

  // Footprints (`footprint` in KiCad 6+ or `module` in KiCad 5)
  const fpNodes = [...sexprChildren(root, 'footprint'), ...sexprChildren(root, 'module')];
  const footprints: KicadFootprint[] = [];
  const seenFpIds = new Map<string, number>();

  for (let fpIdx = 0; fpIdx < fpNodes.length; fpIdx++) {
    const fn = fpNodes[fpIdx];
    const libraryName = sexprText(fn[1]) ?? `Footprint_${fpIdx}`;
    const sideRaw = canonicalizeKicadLayerName(sexprText(sexprChild(fn, 'layer')?.[1]) ?? 'F.Cu');
    const side: KicadBoardSide = sideRaw === 'B.Cu' ? 'B.Cu' : 'F.Cu';
    const at = sexprAt(sexprChild(fn, 'at')) ?? { x: 0, y: 0, angle: 0 };

    const props: Record<string, string> = { FOOTPRINT: libraryName, LAYER: side };
    let refdes = '';
    let value = '';

    for (const pNode of sexprChildren(fn, 'property')) {
      const name = sexprText(pNode[1]);
      const val = sexprText(pNode[2]);
      if (!name || val === null) continue;
      if (name === 'Reference') refdes = val;
      else if (name === 'Value') value = val;
      props[name] = val;
    }
    for (const ftNode of sexprChildren(fn, 'fp_text')) {
      const kind = sexprText(ftNode[1]);
      const val = sexprText(ftNode[2]);
      if (!kind || val === null) continue;
      if (kind === 'reference' && !refdes) refdes = val;
      if (kind === 'value' && !value) value = val;
      props[kind.toUpperCase()] = val;
    }
    refdes = expandKicadTextVariables(refdes || `FP_${fpIdx + 1}`, textVariables, props);
    value = expandKicadTextVariables(value, textVariables, props);
    props.REFERENCE = refdes;
    props.VALUE = value;

    const baseId = refdes.replace(/[^A-Za-z0-9_-]/g, '_') || `FP_${fpIdx + 1}`;
    const prevCount = seenFpIds.get(baseId) ?? 0;
    seenFpIds.set(baseId, prevCount + 1);
    const id = prevCount === 0 ? baseId : `${baseId}_${prevCount + 1}`;

    const fpGraphics: KicadGraphicShape[] = [];
    for (const gTag of ['fp_line', 'fp_rect', 'fp_circle', 'fp_arc', 'fp_poly', 'fp_curve', 'fp_text', 'property'] as const) {
      for (const gNode of sexprChildren(fn, gTag)) {
        const g = parseGraphicNode(gNode, textVariables, props);
        if (g) fpGraphics.push(g);
      }
    }

    const pads: KicadPad[] = [];
    for (const pNode of sexprChildren(fn, 'pad')) {
      const pNum = sexprText(pNode[1]) ?? '';
      const pTypeRaw = sexprText(pNode[2]) ?? 'smd';
      const pShapeRaw = sexprText(pNode[3]) ?? 'rect';
      const pType: KicadPad['type'] =
        pTypeRaw === 'thru_hole' || pTypeRaw === 'np_thru_hole' || pTypeRaw === 'smd' || pTypeRaw === 'connect'
          ? pTypeRaw : 'smd';
      const pShape: KicadPad['shape'] =
        pShapeRaw === 'circle' || pShapeRaw === 'rect' || pShapeRaw === 'oval' || pShapeRaw === 'roundrect' || pShapeRaw === 'trapezoid' || pShapeRaw === 'custom'
          ? pShapeRaw : 'rect';
      const padAt = sexprAt(sexprChild(pNode, 'at')) ?? { x: 0, y: 0, angle: at.angle };
      const sizeXY = sexprXY(sexprChild(pNode, 'size')) ?? [1, 1];
      const roundrectRatio = sexprNum(sexprChild(pNode, 'roundrect_rratio')?.[1]) ?? 0.25;
      const pLayersNode = sexprChild(pNode, 'layers');
      const pLayers: string[] = [];
      if (pLayersNode) {
        for (let i = 1; i < pLayersNode.length; i++) {
          const s = sexprText(pLayersNode[i]);
          if (s) pLayers.push(...expandKicadLayerPattern(s, copperLayerOrder));
        }
      }
      const drillNode = sexprChild(pNode, 'drill');
      let drill: KicadPad['drill'];
      if (drillNode && drillNode.length >= 2) {
        const arg1 = sexprText(drillNode[1]);
        const offsetXY = sexprXY(sexprChild(drillNode, 'offset')) ?? [0, 0];
        if (arg1 === 'oval') {
          const dw = sexprNum(drillNode[2]) ?? 0;
          const dh = sexprNum(drillNode[3]) ?? dw;
          if (dw > 0 && dh > 0) drill = { shape: 'oval', width: dw, height: dh, offset: offsetXY };
        } else {
          const d = sexprNum(drillNode[1]) ?? 0;
          const d2 = sexprNum(drillNode[2]);
          if (d > 0) {
            if (d2 !== null && d2 > 0) drill = { shape: 'oval', width: d, height: d2, offset: offsetXY };
            else drill = { shape: 'circle', width: d, height: d, offset: offsetXY };
          }
        }
      }
      const netNode = sexprChild(pNode, 'net');
      const netId = sexprNum(netNode?.[1]) ?? 0;
      const netName = sexprText(netNode?.[2]) ?? nets[netId];
      const primNode = sexprChild(pNode, 'primitives');
      const customPrimitives: KicadGraphicShape[] = [];
      if (primNode) {
        for (let i = 1; i < primNode.length; i++) {
          if (Array.isArray(primNode[i])) {
            const g = parseGraphicNode(primNode[i] as KicadSexprList, textVariables, props);
            if (g) customPrimitives.push(g);
          }
        }
      }
      const propText = sexprText(sexprChild(pNode, 'property')?.[1]);
      const castellated = propText === 'castellated' || /castellat/i.test(libraryName);

      pads.push({
        number: pNum,
        type: pType,
        shape: pShape,
        localAt: { x: padAt.x, y: padAt.y, angle: padAt.angle },
        boardAngleDeg: padAt.angle,
        size: sizeXY,
        roundrectRatio,
        layers: pLayers.length ? pLayers : [side],
        ...(drill ? { drill } : {}),
        netId,
        ...(netName ? { netName } : {}),
        ...(customPrimitives.length ? { customPrimitives } : {}),
        ...(castellated ? { castellated: true } : {}),
      });
    }

    const models: KicadFootprintModel[] = [];
    for (const mNode of sexprChildren(fn, 'model')) {
      const path = sexprText(mNode[1]);
      if (!path) continue;
      const hidden = sexprText(sexprChild(mNode, 'hide')?.[1]) === 'yes' || mNode.some(x => sexprText(x) === 'hide');
      const offsetMM = sexprXYZ(sexprChild(mNode, 'offset') ?? sexprChild(mNode, 'at')) ?? [0, 0, 0];
      const scale = sexprXYZ(sexprChild(mNode, 'scale')) ?? [1, 1, 1];
      const rotateDeg = sexprXYZ(sexprChild(mNode, 'rotate')) ?? [0, 0, 0];
      models.push({
        path,
        expandedPath: expandKicadTextVariables(path, textVariables, props),
        offsetMM,
        scale,
        rotateDeg,
        hidden,
      });
    }

    let heightMM: number | undefined;
    for (const key of ['Height', 'Max_Height', 'HEIGHT', 'MAX_HEIGHT', 'height', 'max_height']) {
      const rawH = props[key];
      if (!rawH) continue;
      const m = /^\s*([+-]?\d+(?:\.\d+)?)\s*(mm)?\s*$/i.exec(rawH);
      if (!m) continue;
      const v = Number(m[1]);
      if (Number.isFinite(v) && v > 0) {
        heightMM = v;
        break;
      }
    }

    footprints.push({
      id,
      libraryName,
      side,
      at,
      refdes,
      value,
      ...(heightMM !== undefined ? { heightMM } : {}),
      properties: props,
      pads,
      graphics: fpGraphics,
      models,
    });
  }

  // Embedded files (KiCad 9)
  const embeddedFiles: KicadEmbeddedFile[] = [];
  const embRoot = sexprChild(root, 'embedded_files');
  if (embRoot) {
    for (const fNode of sexprChildren(embRoot, 'file')) {
      const name = sexprText(sexprChild(fNode, 'name')?.[1]);
      if (!name) continue;
      const uuid = sexprText(sexprChild(fNode, 'uuid')?.[1]) ?? undefined;
      const type = sexprText(sexprChild(fNode, 'type')?.[1]) ?? 'model';
      const dataNode = sexprChild(fNode, 'data');
      let rawData = '';
      if (dataNode) {
        const chunks: string[] = [];
        for (let i = 1; i < dataNode.length; i++) {
          const s = sexprText(dataNode[i]);
          if (s !== null) chunks.push(s);
        }
        rawData = chunks.join('\n');
      }
      const decoded = decodeEmbeddedData(rawData);
      embeddedFiles.push({
        name,
        ...(uuid ? { uuid } : {}),
        type,
        rawData,
        ...decoded,
      });
    }
  }

  return {
    version,
    ...(generator ? { generator } : {}),
    thicknessMM,
    ...(auxAxisOrigin ? { auxAxisOrigin } : {}),
    titleBlock,
    textVariables,
    layers,
    stackup,
    copperLayerOrder,
    nets,
    graphics,
    tracks,
    vias,
    zones,
    footprints,
    embeddedFiles,
  };
}

/** Asynchronously decompress any gzip/zlib embedded KiCad 9 files using Web `DecompressionStream`. */
export async function resolveEmbeddedFilesAsync(files: readonly KicadEmbeddedFile[]): Promise<KicadEmbeddedFile[]> {
  return Promise.all(files.map(async f => {
    if (f.decodedText !== undefined || !f.rawBytes || (f.compression !== 'gzip' && f.compression !== 'zlib')) {
      return f;
    }
    if (typeof DecompressionStream !== 'function') return f;
    try {
      const format = f.compression === 'gzip' ? 'gzip' : 'deflate';
      const stream = new Blob([Uint8Array.from(f.rawBytes)]).stream().pipeThrough(new DecompressionStream(format));
      const buf = await new Response(stream).arrayBuffer();
      const decodedText = new TextDecoder('utf-8').decode(buf);
      return { ...f, decodedText };
    } catch {
      return f;
    }
  }));
}

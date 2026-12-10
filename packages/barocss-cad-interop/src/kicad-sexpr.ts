/**
 * Clean-room KiCad S-expression tokenizer, iterative parser, and AST helpers.
 */

export type KicadSexprAtom = string | { readonly quoted: string };
export type KicadSexprNode = KicadSexprAtom | KicadSexprList;
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface KicadSexprList extends Array<KicadSexprNode> {}

/** Return the string value of an atom or quoted string, or null for lists. */
export function sexprText(node: KicadSexprNode | undefined): string | null {
  if (node === undefined) return null;
  if (typeof node === 'string') return node;
  if (!Array.isArray(node) && typeof node === 'object' && 'quoted' in node) return node.quoted;
  return null;
}

/** Return the raw atom token if unquoted, or unwrapped text if quoted. */
export function sexprTag(node: KicadSexprNode | undefined): string | null {
  return Array.isArray(node) ? sexprText(node[0]) : null;
}

/** Parse a numeric S-expression atom, or null if non-numeric. */
export function sexprNum(node: KicadSexprNode | undefined): number | null {
  const s = sexprText(node);
  if (s === null) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

/** Find first child list with matching leading tag starting at index 1. */
export function sexprChild(list: KicadSexprNode | undefined, tag: string): KicadSexprList | undefined {
  if (!Array.isArray(list)) return undefined;
  for (let i = 1; i < list.length; i++) {
    const item = list[i];
    if (Array.isArray(item) && sexprText(item[0]) === tag) return item;
  }
  return undefined;
}

/** Find all child lists with matching leading tag starting at index 1. */
export function sexprChildren(list: KicadSexprNode | undefined, tag: string): KicadSexprList[] {
  if (!Array.isArray(list)) return [];
  const out: KicadSexprList[] = [];
  for (let i = 1; i < list.length; i++) {
    const item = list[i];
    if (Array.isArray(item) && sexprText(item[0]) === tag) out.push(item);
  }
  return out;
}

/** Extract an `(xy x y)` pair from a node `(tag x y)`. */
export function sexprXY(list: KicadSexprNode | undefined): [number, number] | null {
  if (!Array.isArray(list) || list.length < 3) return null;
  const x = sexprNum(list[1]), y = sexprNum(list[2]);
  return x !== null && y !== null ? [x, y] : null;
}

/** Extract an `(xyz x y z)` triple from a node `(xyz x y z)` or `(tag (xyz x y z))` or `(tag x y z)`. */
export function sexprXYZ(node: KicadSexprNode | undefined): [number, number, number] | null {
  if (!Array.isArray(node)) return null;
  const xyz = sexprChild(node, 'xyz') ?? node;
  if (xyz.length < 4) return null;
  const x = sexprNum(xyz[1]), y = sexprNum(xyz[2]), z = sexprNum(xyz[3]);
  return x !== null && y !== null && z !== null ? [x, y, z] : null;
}

/** Extract `(at x y [angle])`. */
export function sexprAt(node: KicadSexprNode | undefined): { readonly x: number; readonly y: number; readonly angle: number } | null {
  if (!Array.isArray(node) || node.length < 3) return null;
  const x = sexprNum(node[1]), y = sexprNum(node[2]);
  if (x === null || y === null) return null;
  const angle = node.length >= 4 ? (sexprNum(node[3]) ?? 0) : 0;
  return { x, y, angle };
}

/**
 * Parse a KiCad S-expression source iteratively so arbitrarily large PCB files do not overflow the JS stack.
 * Throws a descriptive Error on unmatched delimiters or unterminated quoted literals.
 */
export function parseKicadSexpr(source: string): KicadSexprList {
  const root: KicadSexprList = [];
  const stack: KicadSexprList[] = [root];
  const n = source.length;
  let i = 0;

  while (i < n) {
    const ch = source.charCodeAt(i);
    // Whitespace (space, tab, LF, CR)
    if (ch === 32 || ch === 9 || ch === 10 || ch === 13) {
      i++;
      continue;
    }
    // S-expression comment line ';'
    if (ch === 59) {
      while (i < n && source.charCodeAt(i) !== 10) i++;
      continue;
    }
    // '('
    if (ch === 40) {
      const next: KicadSexprList = [];
      stack[stack.length - 1].push(next);
      stack.push(next);
      i++;
      continue;
    }
    // ')'
    if (ch === 41) {
      if (stack.length <= 1) throw new Error('Unexpected closing parenthesis ")" in KiCad S-expression');
      stack.pop();
      i++;
      continue;
    }
    // Quoted string '"'
    if (ch === 34) {
      i++;
      let out = '';
      let segStart = i;
      let closed = false;
      while (i < n) {
        const c = source.charCodeAt(i);
        if (c === 92) {
          if (i > segStart) out += source.slice(segStart, i);
          i++;
          if (i >= n) throw new Error('Unterminated escape in KiCad S-expression string');
          const esc = source[i];
          if (esc === 'n') out += '\n';
          else if (esc === 'r') out += '\r';
          else if (esc === 't') out += '\t';
          else out += esc;
          i++;
          segStart = i;
          continue;
        }
        if (c === 34) {
          if (i > segStart) out += source.slice(segStart, i);
          closed = true;
          i++;
          break;
        }
        i++;
      }
      if (!closed) throw new Error('Unterminated quoted string in KiCad S-expression');
      stack[stack.length - 1].push({ quoted: out });
      continue;
    }
    // Unquoted atom
    const start = i;
    while (i < n) {
      const c = source.charCodeAt(i);
      if (c === 32 || c === 9 || c === 10 || c === 13 || c === 40 || c === 41 || c === 34) break;
      i++;
    }
    stack[stack.length - 1].push(source.slice(start, i));
  }

  if (stack.length !== 1) throw new Error('Unclosed parenthesis "(" in KiCad S-expression');
  return root;
}

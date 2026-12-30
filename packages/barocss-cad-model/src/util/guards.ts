// Value guards for parsed input (R4 A2: the copies gathered).

/** A plain object: not null, not an array or ArrayBufferView. */
export const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v) && !ArrayBuffer.isView(v);
/** A finite number. */
export const isFiniteNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Two finite numbers. */
export const isXY = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && isFiniteNum(v[0]) && isFiniteNum(v[1]);
/** Three finite numbers. */
export const isVec3 = (v: unknown): v is [number, number, number] => Array.isArray(v) && v.length === 3 && v.every(isFiniteNum);
/** A non-null, non-array plain object record. */
export const isPlainRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
/** Escape XML/SVG attribute and text special characters. */
export const escXml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

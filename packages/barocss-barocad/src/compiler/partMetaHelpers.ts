function unquoteMetaString(raw: string): { readonly value: string; readonly isQuoted: boolean } {
  const t = raw.trim();
  const isQuoted =
    (t.startsWith('"') && t.endsWith('"') && t.length >= 2) ||
    (t.startsWith("'") && t.endsWith("'") && t.length >= 2);
  if (isQuoted) {
    return { value: t.slice(1, -1).replace(/\\(["'\\])/g, '$1'), isQuoted: true };
  }
  return { value: t, isQuoted: false };
}

export function parseNonEmptyMetaString(raw: string | undefined, key: string): string | undefined {
  if (raw === undefined) return undefined;
  const { value, isQuoted } = unquoteMetaString(raw);
  if (!isQuoted && /\s/.test(value)) {
    const stray = value.split(/\s+/).slice(1).join(' ');
    throw new Error(`Unexpected token "${stray}" after ${key}= (quote values containing spaces, e.g. ${key}="${value}")`);
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`Invalid "${key}" value (must be a non-empty string)`);
  }
  return trimmed;
}

export function parsePartManufacturingMeta(kv: Readonly<Record<string, string>>): {
  process?: string;
  finishSpec?: string;
  tol?: string;
} {
  const process = Object.hasOwn(kv, 'process') ? parseNonEmptyMetaString(kv.process, 'process') : undefined;
  const finishSpec = Object.hasOwn(kv, 'finish_spec') ? parseNonEmptyMetaString(kv.finish_spec, 'finish_spec') : undefined;
  const tol = Object.hasOwn(kv, 'tol') ? parseNonEmptyMetaString(kv.tol, 'tol') : undefined;
  return {
    ...(process !== undefined ? { process } : {}),
    ...(finishSpec !== undefined ? { finishSpec } : {}),
    ...(tol !== undefined ? { tol } : {}),
  };
}

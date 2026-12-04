export const PRESET_NAME_LIMIT = 48;
export function presetName(value: string): string | null {
  const name = value.trim();
  if (!name || name.length > PRESET_NAME_LIMIT) return null;
  for (const character of name) {
    const code = character.charCodeAt(0);
    if (code < 32 || code === 127) return null;
  }
  return name;
}

export const samePresetName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

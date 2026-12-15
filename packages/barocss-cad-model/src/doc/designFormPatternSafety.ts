export const MAX_DESIGN_FORM_TEXT_LENGTH = 4096;
const MAX_PATTERN_LENGTH = 256;
const MAX_PATTERN_GROUP_DEPTH = 6;
const MAX_PATTERN_BRACE_REPEAT = 64;
const MAX_PATTERN_UNBOUNDED_QUANTIFIERS = 6;
const MAX_PATTERN_DOT_WILDCARDS = 1;

/**
 * Internal static linear-time safety validator for untrusted `.bcad` Design Form `text.pattern` regexes (#4010).
 * Rejects catastrophic/polynomial-backtracking constructs: nested quantifiers (`(a+)+`, `(a*)*`, `(a?){30}`, `(a{1,5})+`),
 * alternation under repetition (`(a|aa)+`), lookarounds (`(?=`, `(?!`, `(?<=`, `(?<!`),
 * backreferences (`\1`..`\9`, `\k<...>`), excessive brace bounds (`> 64`), and excessive unbounded wildcards (`.*.*`).
 */
export function isSafeDesignFormPattern(pattern: string): boolean {
  if (typeof pattern !== 'string' || pattern.length > MAX_PATTERN_LENGTH || pattern.includes('\0')) {
    return false;
  }
  try {
    new RegExp(pattern);
  } catch {
    return false;
  }

  interface GroupFrame {
    hasQuantifier: boolean;
    hasAlternation: boolean;
  }

  const stack: GroupFrame[] = [];
  let inCharClass = false;
  let lastAtomKind: 'none' | 'char' | 'dot' | 'group' | 'quantifier' = 'none';
  let lastClosedGroup: GroupFrame | null = null;
  let unboundedQuantifiers = 0;
  let unboundedDotWildcards = 0;

  const markGroupQuantified = () => {
    for (const frame of stack) frame.hasQuantifier = true;
  };

  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];

    if (inCharClass) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === ']') {
        inCharClass = false;
        lastAtomKind = 'char';
        lastClosedGroup = null;
      }
      continue;
    }

    if (ch === '\\') {
      const next = pattern[i + 1];
      if (next === undefined) return false;
      // Numeric backreferences \1..\9 and named backreferences \k<...>
      if ((next >= '1' && next <= '9') || next === 'k') return false;
      i++;
      lastAtomKind = 'char';
      lastClosedGroup = null;
      continue;
    }

    if (ch === '[') {
      inCharClass = true;
      lastAtomKind = 'none';
      lastClosedGroup = null;
      continue;
    }

    if (ch === '(') {
      if (stack.length >= MAX_PATTERN_GROUP_DEPTH) return false;
      if (pattern[i + 1] === '?') {
        const c2 = pattern[i + 2];
        // Reject lookaheads (?=, (?! and lookbehinds (?<=, (?<!
        if (c2 === '=' || c2 === '!') return false;
        if (c2 === '<' && (pattern[i + 3] === '=' || pattern[i + 3] === '!')) return false;
        if (c2 === ':') {
          i += 2;
        } else if (c2 === '<') {
          // Named capturing group (?<name>...)
          const endName = pattern.indexOf('>', i + 3);
          if (endName < 0) return false;
          i = endName;
        } else {
          // Reject unknown/experimental group flags
          return false;
        }
      }
      stack.push({ hasQuantifier: false, hasAlternation: false });
      lastAtomKind = 'none';
      lastClosedGroup = null;
      continue;
    }

    if (ch === ')') {
      const frame = stack.pop();
      if (!frame) return false;
      if (frame.hasQuantifier) markGroupQuantified();
      lastAtomKind = 'group';
      lastClosedGroup = frame;
      continue;
    }

    if (ch === '|') {
      if (stack.length > 0) stack[stack.length - 1].hasAlternation = true;
      lastAtomKind = 'none';
      lastClosedGroup = null;
      continue;
    }

    if (ch === '*' || ch === '+' || ch === '?' || ch === '{') {
      let isRepeating = false;
      let isUnbounded = false;

      if (ch === '*' || ch === '+') {
        isRepeating = true;
        isUnbounded = true;
      } else if (ch === '?') {
        // Optional modifier (0 or 1); lazy modifier after quantifier is allowed once
        if (lastAtomKind === 'quantifier') {
          lastAtomKind = 'none';
          lastClosedGroup = null;
          continue;
        }
        isRepeating = false;
      } else {
        // Brace quantifier {m}, {m,}, {m,n}
        const close = pattern.indexOf('}', i + 1);
        if (close > i + 1) {
          const body = pattern.slice(i + 1, close);
          const m = /^(\d+)(?:,(\d*))?$/.exec(body);
          if (m) {
            const minRep = Number(m[1]);
            const hasComma = body.includes(',');
            const maxRep = m[2] !== undefined && m[2] !== '' ? Number(m[2]) : null;
            if (!Number.isFinite(minRep) || minRep > MAX_PATTERN_BRACE_REPEAT) return false;
            if (maxRep !== null && (!Number.isFinite(maxRep) || maxRep > MAX_PATTERN_BRACE_REPEAT || maxRep < minRep)) return false;
            isRepeating = hasComma ? (maxRep === null || maxRep > 1) : minRep > 1;
            isUnbounded = hasComma && maxRep === null;
            i = close;
          } else {
            // Literal '{'
            lastAtomKind = 'char';
            lastClosedGroup = null;
            continue;
          }
        } else {
          lastAtomKind = 'char';
          lastClosedGroup = null;
          continue;
        }
      }

      if (lastAtomKind === 'quantifier') return false;
      if (isUnbounded) {
        unboundedQuantifiers++;
        if (unboundedQuantifiers > MAX_PATTERN_UNBOUNDED_QUANTIFIERS) return false;
        if (lastAtomKind === 'dot') {
          unboundedDotWildcards++;
          if (unboundedDotWildcards > MAX_PATTERN_DOT_WILDCARDS) return false;
        }
      }
      if (isRepeating) {
        if (lastAtomKind === 'group' && lastClosedGroup) {
          if (lastClosedGroup.hasQuantifier || lastClosedGroup.hasAlternation) {
            return false;
          }
        }
      }
      markGroupQuantified();
      lastAtomKind = 'quantifier';
      lastClosedGroup = null;
      continue;
    }

    if (ch === '^' || ch === '$') {
      lastAtomKind = 'none';
      lastClosedGroup = null;
      continue;
    }

    lastAtomKind = ch === '.' ? 'dot' : 'char';
    lastClosedGroup = null;
  }

  return !inCharClass && stack.length === 0;
}

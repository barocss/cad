/**
 * Single-frontend AST partitioner for BaroCAD DSL (`parseWithRecovery` -> `Program` AST ->
 * `PartitionedBarocadSource`).
 *
 * Replaces the legacy line-by-line state machine and keyword regexes in `assemblyAndRepeat.ts`
 * with a clean tree walk over recursive-descent `Statement` nodes, attaching `SourceLine.ast`
 * so downstream passes reuse the already-parsed AST without re-lexing.
 */
import type { Program, Statement } from '../parser/ast.js';
import { parseWithRecovery } from '../parser/parse.js';
import { parseColonHeader, parseCommandHead } from './astDispatch.js';
import { assertSubcommandSpecKeys } from './commandSpec.js';
import {
  collectPlacedPartNames,
  diagnoseStatementIdentifierError,
  parseColor,
  parseIdent,
  parseKvArgs,
  parseRepeatHeader,
  type NestedRepeatBlock,
} from './parseHelpers.js';
import { parsePartManufacturingMeta } from './partMetaHelpers.js';
import { parsePlaceLine } from './placeTransforms.js';
import type {
  PartTemplate,
  PlacementEntry,
  ScopedMateLine,
  SourceLine,
  StudyBlock,
  SubassemblyTemplate,
  TourBlock,
} from './types.js';
import { parseVersionHeaderLine } from './versionAndParamOrder.js';

export const MAX_REPEAT_NESTING_DEPTH = 6;

export interface PartitionedBarocadSource {
  readonly specVersion?: string;
  readonly partTemplates: Map<string, PartTemplate>;
  readonly partOrder: PartTemplate[];
  readonly subassemblyTemplates: Map<string, SubassemblyTemplate>;
  readonly subassemblyOrder: SubassemblyTemplate[];
  readonly placementEntries: PlacementEntry[];
  readonly rawMateLines: ScopedMateLine[];
  readonly studyBlocks: StudyBlock[];
  readonly tourBlocks: TourBlock[];
  readonly renderLines: SourceLine[];
  readonly topLevelLines: SourceLine[];
}

function toSourceLine(stmt: Statement): SourceLine {
  return stmt.parseError === undefined
    ? { lineNo: stmt.line, indent: stmt.indent, text: stmt.rawLine, ast: stmt }
    : { lineNo: stmt.line, indent: stmt.indent, text: stmt.rawLine };
}

function flattenStatements(stmts: readonly Statement[] | undefined, out: SourceLine[]): void {
  if (!stmts) return;
  for (const stmt of stmts) {
    out.push(toSourceLine(stmt));
    if (stmt.body && stmt.body.length > 0) {
      flattenStatements(stmt.body, out);
    }
  }
}

function hasWhitespaceAfterCommand(stmt: Statement): boolean {
  const len = stmt.command.length;
  return stmt.rawLine.length > len && (stmt.rawLine[len] === ' ' || stmt.rawLine[len] === '\t');
}

function partitionRepeatBodyAst(
  body: readonly Statement[] | undefined,
  depth: number,
  parentBlock: NestedRepeatBlock,
  allRepeatBlocks: NestedRepeatBlock[],
  errors: string[],
  subassemblyName?: string,
): void {
  if (!body || body.length === 0) return;
  let skipRejectedIndent: number | null = null;
  for (const child of body) {
    if (skipRejectedIndent !== null) {
      if (child.indent > skipRejectedIndent) continue;
      skipRejectedIndent = null;
    }
    const lowerCmd = child.command.toLowerCase();
    if (lowerCmd === 'repeat') {
      if (depth >= MAX_REPEAT_NESTING_DEPTH) {
        errors.push(`Line ${child.line}: repeat nesting depth exceeds maximum limit of ${MAX_REPEAT_NESTING_DEPTH}`);
        if (!child.body) skipRejectedIndent = child.indent;
        continue;
      }
      try {
        const hdr = parseRepeatHeader(child.rawLine, child.line);
        const nested: NestedRepeatBlock = { ...hdr, places: [], children: [] };
        parentBlock.children!.push(nested);
        allRepeatBlocks.push(nested);
        partitionRepeatBodyAst(child.body, depth + 1, nested, allRepeatBlocks, errors, subassemblyName);
      } catch (err) {
        errors.push(`Line ${child.line}: ${err instanceof Error ? err.message : String(err)}`);
        if (!child.body) skipRejectedIndent = child.indent;
      }
      continue;
    }

    try {
      const pl = parsePlaceLine(child.line, child.rawLine);
      if (pl) {
        if (pl.pattern) throw new Error('place pattern= cannot be nested inside a repeat block');
        parentBlock.places.push(pl);
        parentBlock.children!.push({ kind: 'place', ...pl });
      } else {
        const ctx = subassemblyName ? ` in subassembly "${subassemblyName}"` : '';
        errors.push(
          `Line ${child.line}: Unrecognized statement "${child.rawLine}" inside repeat block${ctx} (expected place or repeat)`,
        );
      }
    } catch (err) {
      errors.push(`Line ${child.line}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

function partitionSubassemblyBodyAst(
  sub: SubassemblyTemplate,
  body: readonly Statement[] | undefined,
  allRepeatBlocks: NestedRepeatBlock[],
  errors: string[],
): void {
  if (!body || body.length === 0) return;
  let skipRejectedIndent: number | null = null;
  for (const child of body) {
    if (skipRejectedIndent !== null) {
      if (child.indent > skipRejectedIndent) continue;
      skipRejectedIndent = null;
    }
    const lowerCmd = child.command.toLowerCase();
    if (lowerCmd === 'repeat') {
      try {
        const hdr = parseRepeatHeader(child.rawLine, child.line);
        const block: NestedRepeatBlock = { ...hdr, places: [], children: [] };
        sub.entries.push(block);
        allRepeatBlocks.push(block);
        partitionRepeatBodyAst(child.body, 1, block, allRepeatBlocks, errors, sub.name);
      } catch (err) {
        errors.push(`Line ${child.line}: ${err instanceof Error ? err.message : String(err)}`);
        if (!child.body) skipRejectedIndent = child.indent;
      }
      continue;
    }

    try {
      const subPl = parsePlaceLine(child.line, child.rawLine);
      if (subPl) {
        sub.entries.push({ kind: 'place', ...subPl });
        continue;
      }
      if (lowerCmd === 'mate' && hasWhitespaceAfterCommand(child)) {
        sub.mates.push(toSourceLine(child));
        continue;
      }
      if (lowerCmd === 'anchor') {
        sub.anchors.push(toSourceLine(child));
        continue;
      }
      errors.push(
        `Line ${child.line}: Unrecognized statement "${child.rawLine}" inside subassembly "${sub.name}" (expected place, repeat, mate, or anchor)`,
      );
    } catch (err) {
      errors.push(`Line ${child.line}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

/**
 * Partitions a parsed `Program` AST into top-level statements, render/study/tour blocks,
 * parts, subassemblies, repeats, mates, and placements.
 */
export function partitionProgramAst(
  program: Program,
  errors: string[],
): PartitionedBarocadSource {
  const partTemplates = new Map<string, PartTemplate>();
  const partOrder: PartTemplate[] = [];
  const subassemblyTemplates = new Map<string, SubassemblyTemplate>();
  const subassemblyOrder: SubassemblyTemplate[] = [];
  const placementEntries: PlacementEntry[] = [];
  const rawMateLines: ScopedMateLine[] = [];
  const studyBlocks: StudyBlock[] = [];
  const tourBlocks: TourBlock[] = [];
  const renderLines: SourceLine[] = [];
  const topLevelLines: SourceLine[] = [];
  const allRepeatBlocks: NestedRepeatBlock[] = [];
  let specVersion: string | undefined;
  let seenRenderBlock = false;
  let skipRejectedIndent: number | null = null;

  for (const stmt of program.statements) {
    if (skipRejectedIndent !== null) {
      if (stmt.indent > skipRejectedIndent) continue;
      skipRejectedIndent = null;
    }

    const lineNo = stmt.line;
    const text = stmt.rawLine;
    const lowerCmd = stmt.command.toLowerCase();

    try {
      if (lowerCmd === 'version') {
        if (stmt.indent !== 0) {
          errors.push(`Line ${lineNo}: version header must be declared at top-level (indent 0)`);
        } else {
          specVersion = parseVersionHeaderLine(text, specVersion);
        }
        continue;
      }

      if (lowerCmd === 'render' && stmt.hasBlockColon && stmt.args.length === 0 && stmt.parseError === undefined) {
        if (seenRenderBlock) {
          errors.push(`Line ${lineNo}: Duplicate render: block (only one render: block is allowed per script)`);
          continue;
        }
        seenRenderBlock = true;
        flattenStatements(stmt.body, renderLines);
        continue;
      }

      if (lowerCmd === 'study') {
        const studyHdr = parseColonHeader(text, 'study', false);
        if (!studyHdr || !studyHdr.name) {
          const idErr = diagnoseStatementIdentifierError(text);
          errors.push(`Line ${lineNo}: ${idErr ?? `Invalid study header "${text}" (expected study <name>:)`}`);
          if (!stmt.body) skipRejectedIndent = stmt.indent;
          continue;
        }
        const study: StudyBlock = { name: studyHdr.name, lineNo, bodyLines: [] };
        flattenStatements(stmt.body, study.bodyLines);
        studyBlocks.push(study);
        continue;
      }

      if (lowerCmd === 'tour') {
        const tourHdr = parseColonHeader(text, 'tour', true);
        if (!tourHdr) {
          const idErr = diagnoseStatementIdentifierError(text);
          errors.push(`Line ${lineNo}: ${idErr ?? `Invalid tour header "${text}" (expected tour: or tour <name>:)`}`);
          if (!stmt.body) skipRejectedIndent = stmt.indent;
          continue;
        }
        const tour: TourBlock = { name: tourHdr.name ?? 'default', lineNo, bodyLines: [] };
        flattenStatements(stmt.body, tour.bodyLines);
        tourBlocks.push(tour);
        continue;
      }

      if (lowerCmd === 'mate' && hasWhitespaceAfterCommand(stmt)) {
        rawMateLines.push({
          lineNo,
          text,
          ...(stmt.parseError === undefined ? { ast: stmt } : {}),
        });
        continue;
      }

      if (lowerCmd === 'repeat') {
        try {
          const hdr = parseRepeatHeader(text, lineNo);
          const block: NestedRepeatBlock = { ...hdr, places: [], children: [] };
          placementEntries.push(block);
          allRepeatBlocks.push(block);
          partitionRepeatBodyAst(stmt.body, 1, block, allRepeatBlocks, errors);
        } catch (err) {
          errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
          if (!stmt.body) skipRejectedIndent = stmt.indent;
        }
        continue;
      }

      if (lowerCmd === 'subassembly') {
        const subHead = parseCommandHead(text);
        if (subHead.verb !== 'subassembly' || subHead.id === undefined || !text.endsWith(':')) {
          const idErr = diagnoseStatementIdentifierError(text);
          errors.push(`Line ${lineNo}: ${idErr ?? `Invalid subassembly header "${text}" (expected subassembly <name> ...:)`}`);
          if (!stmt.body) skipRejectedIndent = stmt.indent;
          continue;
        }
        const name = subHead.id;
        const restRaw = subHead.afterId ?? '';
        if (partTemplates.has(name) || subassemblyTemplates.has(name)) {
          const existingKind = partTemplates.has(name) ? 'part' : 'subassembly';
          errors.push(`Line ${lineNo}: Duplicate template name "${name}" (already declared as a ${existingKind})`);
          if (!stmt.body) skipRejectedIndent = stmt.indent;
          continue;
        }
        const kv = parseKvArgs(restRaw.replace(/:\s*$/, ''));
        assertSubcommandSpecKeys(kv, 'template:subassembly', 'subassembly');
        const sub: SubassemblyTemplate = {
          name,
          lineNo,
          color: parseColor(kv.color),
          materialName: parseIdent(kv.material),
          atRaw: kv.at,
          rotRaw: kv.rot,
          entries: [],
          mates: [],
          anchors: [],
        };
        subassemblyTemplates.set(name, sub);
        subassemblyOrder.push(sub);
        partitionSubassemblyBodyAst(sub, stmt.body, allRepeatBlocks, errors);
        continue;
      }

      if (lowerCmd === 'part') {
        const partHead = parseCommandHead(text);
        if (partHead.verb !== 'part' || partHead.id === undefined || !text.endsWith(':')) {
          const idErr = diagnoseStatementIdentifierError(text);
          errors.push(`Line ${lineNo}: ${idErr ?? `Invalid part header "${text}" (expected part <name> ...:)`}`);
          if (!stmt.body) skipRejectedIndent = stmt.indent;
          continue;
        }
        const name = partHead.id;
        const restRaw = partHead.afterId ?? '';
        if (partTemplates.has(name) || subassemblyTemplates.has(name)) {
          const existingKind = partTemplates.has(name) ? 'part' : 'subassembly';
          errors.push(`Line ${lineNo}: Duplicate template name "${name}" (already declared as a ${existingKind})`);
          if (!stmt.body) skipRejectedIndent = stmt.indent;
          continue;
        }
        const kv = parseKvArgs(restRaw.replace(/:\s*$/, ''));
        assertSubcommandSpecKeys(kv, 'template:part', 'part');
        const part: PartTemplate = {
          name,
          lineNo,
          color: parseColor(kv.color),
          materialName: parseIdent(kv.material),
          atRaw: kv.at,
          rotRaw: kv.rot,
          ...parsePartManufacturingMeta(kv),
          bodyLines: [],
        };
        flattenStatements(stmt.body, part.bodyLines);
        partTemplates.set(name, part);
        partOrder.push(part);
        continue;
      }

      const topPl = parsePlaceLine(lineNo, text);
      if (topPl) {
        placementEntries.push({ kind: 'place', ...topPl });
        continue;
      }

      topLevelLines.push(toSourceLine(stmt));
      if (stmt.body && stmt.body.length > 0) {
        flattenStatements(stmt.body, topLevelLines);
      }
    } catch (err) {
      errors.push(`Line ${lineNo}: ${err instanceof Error ? err.message : String(err)}`);
      if (!stmt.body && text.endsWith(':')) skipRejectedIndent = stmt.indent;
    }
  }

  for (const rb of allRepeatBlocks) {
    if (collectPlacedPartNames([rb]).length === 0) {
      errors.push(`Line ${rb.lineNo}: repeat block requires at least one indented place statement`);
    }
  }

  return {
    ...(specVersion ? { specVersion } : {}),
    partTemplates,
    partOrder,
    subassemblyTemplates,
    subassemblyOrder,
    placementEntries,
    rawMateLines,
    studyBlocks,
    tourBlocks,
    renderLines,
    topLevelLines,
  };
}

/**
 * Parses `source` through the single recursive-descent AST frontend (`parseWithRecovery`)
 * and partitions the resulting `Program` AST into compiler sections.
 */
export function partitionBarocadSourceLines(
  source: string,
  errors: string[],
): PartitionedBarocadSource {
  const { program, errors: parseErrors } = parseWithRecovery(source, { collectStatementErrors: false });
  for (const err of parseErrors) errors.push(err);
  if (program.statements.length === 0 && parseErrors.length > 0) {
    return {
      partTemplates: new Map(),
      partOrder: [],
      subassemblyTemplates: new Map(),
      subassemblyOrder: [],
      placementEntries: [],
      rawMateLines: [],
      studyBlocks: [],
      tourBlocks: [],
      renderLines: [],
      topLevelLines: [],
    };
  }
  return partitionProgramAst(program, errors);
}

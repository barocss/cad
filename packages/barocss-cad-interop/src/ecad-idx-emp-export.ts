import type { BoardOutlineSpec, EcoProposal } from './ecad-mcad-codesign.js';

export interface IdfComponentSpec {
  readonly refDes: string;
  readonly packageName: string;
  readonly partNumber: string;
  readonly widthMm: number;
  readonly lengthMm: number;
  readonly heightMm: number;
  readonly xMm: number;
  readonly yMm: number;
  readonly rotationDeg?: number;
  readonly side?: 'TOP' | 'BOTTOM';
}

export interface IdxEnvelopeOptions {
  readonly creatorSystem?: string;
  readonly timestampIso?: string;
  readonly description?: string;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function assertPositiveFinite(value: number, name: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive finite number`);
  }
}

/**
 * Exports an IDF 3.0 library (`.emp`) string defining electrical component footprints
 * and extrusion heights for mechanical enclosure interference checks.
 */
export function exportIdfEmpLibrary(
  components: readonly IdfComponentSpec[],
  libraryName: string = 'BAROCSS_LIB',
): string {
  const seen = new Set<string>();
  const lines: string[] = [
    '.HEADER',
    `LIBRARY_FILE 3.0 "${libraryName.trim() || 'BAROCSS_LIB'}" 2026/01/01.00:00:00 1`,
    '.END_HEADER',
  ];

  for (const c of components) {
    assertPositiveFinite(c.widthMm, `${c.refDes}.widthMm`);
    assertPositiveFinite(c.lengthMm, `${c.refDes}.lengthMm`);
    assertPositiveFinite(c.heightMm, `${c.refDes}.heightMm`);
    const key = `${c.packageName}\0${c.partNumber}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const hw = c.widthMm / 2;
    const hl = c.lengthMm / 2;
    lines.push(
      '.ELECTRICAL',
      `${c.packageName} "${c.partNumber}" MM ${c.heightMm.toFixed(3)}`,
      `0 ${(-hw).toFixed(3)} ${(-hl).toFixed(3)} 0.000`,
      `0 ${hw.toFixed(3)} ${(-hl).toFixed(3)} 0.000`,
      `0 ${hw.toFixed(3)} ${hl.toFixed(3)} 0.000`,
      `0 ${(-hw).toFixed(3)} ${hl.toFixed(3)} 0.000`,
      `0 ${(-hw).toFixed(3)} ${(-hl).toFixed(3)} 0.000`,
      '.END_ELECTRICAL',
    );
  }

  return lines.join('\n');
}

/**
 * Exports a lightweight ProSTEP EDMD / IDX v3.0 XML envelope representing a board
 * outline baseline and incremental ECO proposals (`accept`/`reject`/`pending`).
 */
export function exportIdxEdmdEnvelope(
  board: BoardOutlineSpec,
  proposals: readonly EcoProposal[] = [],
  options: IdxEnvelopeOptions = {},
): string {
  const creator = options.creatorSystem?.trim() || 'BaroCSS CAD';
  const timestamp = options.timestampIso?.trim() || '2026-01-01T00:00:00Z';
  const desc = options.description?.trim() || 'ECAD-MCAD Co-Design Baseline';
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<EDMDDataSet xmlns="http://www.prostep.org/EDMD/3.0">',
    '  <Header>',
    `    <CreatorSystem>${escapeXml(creator)}</CreatorSystem>`,
    `    <GlobalUnitLength>UNIT_MILLIMETER</GlobalUnitLength>`,
    `    <CreationDateTime>${escapeXml(timestamp)}</CreationDateTime>`,
    `    <Description>${escapeXml(desc)}</Description>`,
    '  </Header>',
    `  <Body boardName="${escapeXml(board.name)}" thicknessMM="${board.thicknessMM.toFixed(3)}">`,
    `    <OutlinePointCount>${board.outline.length}</OutlinePointCount>`,
    `    <MountingHoleCount>${board.holes?.length ?? 0}</MountingHoleCount>`,
    `    <KeepoutCount>${board.keepouts?.length ?? 0}</KeepoutCount>`,
    '  </Body>',
    '  <ProcessInstruction>',
  ];

  for (const p of proposals) {
    lines.push(
      `    <Proposal id="${escapeXml(p.id)}" revision="${p.revision}" boardName="${escapeXml(p.board.name)}">`,
    );
    for (const [targetId, decision] of Object.entries(p.decisions)) {
      lines.push(
        `      <Decision target="${escapeXml(targetId)}" status="${escapeXml(decision)}" />`,
      );
    }
    lines.push('    </Proposal>');
  }

  lines.push('  </ProcessInstruction>', '</EDMDDataSet>');
  return lines.join('\n');
}

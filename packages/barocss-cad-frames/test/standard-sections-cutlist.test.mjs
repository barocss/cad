import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBrep, evaluateCadPart, outputOf } from '@barocss/cad';
import {
  AISC_HSS_RECT_SECTIONS,
  AISC_HSS_ROUND_SECTIONS,
  AISC_W_SECTIONS,
  EN_CHS_SECTIONS,
  EN_HEA_SECTIONS,
  EN_IPE_SECTIONS,
  EN_RHS_SECTIONS,
  EN_SHS_SECTIONS,
  STANDARD_SECTION_TABLES,
  cutList,
  cutListToReport,
  cutPiece,
  exportCutListCsv,
  exportCutListJson,
  frameSection,
  listStandardSectionCodes,
  lookupSection,
  lookupStandardSection,
  registerCadFramesOperations,
  sectionTableProblem,
} from '../src/index.ts';

registerCadFramesOperations();

test('all frozen ISO/EN (IPE/HEA/SHS/RHS/CHS) and AISC (W/HSS) section tables pass validation and build valid profiles', () => {
  const catalogs = [
    EN_IPE_SECTIONS,
    EN_HEA_SECTIONS,
    EN_SHS_SECTIONS,
    EN_RHS_SECTIONS,
    EN_CHS_SECTIONS,
    AISC_W_SECTIONS,
    AISC_HSS_RECT_SECTIONS,
    AISC_HSS_ROUND_SECTIONS,
  ];
  assert.equal(Object.isFrozen(STANDARD_SECTION_TABLES), true);
  assert.equal(Object.keys(STANDARD_SECTION_TABLES).length, catalogs.length);

  let totalProfiles = 0;
  for (const table of catalogs) {
    assert.equal(Object.isFrozen(table), true, `${table.id} must be frozen`);
    assert.equal(Object.isFrozen(table.rows), true, `${table.id}.rows must be frozen`);
    assert.equal(sectionTableProblem(table), null, `${table.id} failed validation`);
    for (const row of table.rows) {
      assert.equal(Object.isFrozen(row), true, `${table.id} ${row.size} must be frozen`);
      const hit = lookupSection(table, row.size);
      assert.ok('spec' in hit, `${table.id} missing ${row.size}`);
      const sec = frameSection(hit.spec);
      assert.ok(sec.area > 0, `${row.size} must have positive area`);
      totalProfiles += 1;
    }
  }
  assert.ok(totalProfiles >= 50, `expected >= 50 standard profiles, got ${totalProfiles}`);
  assert.equal(listStandardSectionCodes().length, totalProfiles);

  // Case- and whitespace-insensitive lookups
  const ipe = lookupStandardSection('ipe120');
  assert.ok(ipe && ipe.row.size === 'IPE120' && ipe.table.id === 'en-ipe');
  const hea = lookupStandardSection('HEA 160');
  assert.ok(hea && hea.row.size === 'HEA160' && hea.table.id === 'en-hea');
  const shs = lookupStandardSection('shs 50x50x4');
  assert.ok(shs && shs.row.size === 'SHS 50x50x4' && shs.table.id === 'en-shs');
  const chs = lookupStandardSection('CHS48.3x3.2');
  assert.ok(chs && chs.row.size === 'CHS 48.3x3.2' && chs.table.id === 'en-chs');
  const w8 = lookupStandardSection('w8x18');
  assert.ok(w8 && w8.row.size === 'W8x18' && w8.table.id === 'aisc-w');
  const hss = lookupStandardSection('HSS4x2x1/4');
  assert.ok(hss && hss.row.size === 'HSS4x2x1/4' && hss.table.id === 'aisc-hss-rect');
  assert.equal(lookupStandardSection('NO_SUCH_PROFILE'), null);
});

test('structural frame built from EN_SHS & EN_IPE exports deterministic Cut-List CSV and JSON with miter angles and BOM totals', () => {
  // Rectangular portal frame in XZ plane (width 800 mm, height 600 mm) with 45° mitered SHS 50x50x4 corners
  // plus an IPE120 mid-span crossbeam!
  const doc = {
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      {
        id: 'portal_frame',
        kind: 'frame',
        section: { kind: 'table', table: EN_SHS_SECTIONS, size: 'SHS 50x50x4' },
        points: [
          [0, 0, 0],
          [800, 0, 0],
          [800, 0, 600],
          [0, 0, 600],
        ],
        segments: [
          [0, 1],
          [1, 2],
          [2, 3],
          [3, 0],
        ],
        corners: { default: 'mitre' },
      },
      {
        id: 'cross_beam',
        kind: 'frame-member',
        section: { kind: 'table', table: EN_IPE_SECTIONS, size: 'IPE120' },
        start: [25, 0, 300],
        end: [775, 0, 300],
      },
    ],
  };

  const snap = evaluateCadPart(doc);
  const memberIds = ['portal_frame/0', 'portal_frame/1', 'portal_frame/2', 'portal_frame/3', 'cross_beam'];
  const pieces = memberIds.map(id => {
    const out = outputOf(snap, id);
    assert.equal(checkBrep(out.brep, { strict: true }).valid, true, `${id} must be strict valid B-rep`);
    return cutPiece(out);
  });

  const list = cutList(pieces, { density: 7.85, material: 'S355J2 Structural Steel' });
  const report = cutListToReport(list);

  assert.equal(report.format, 'barocss-frame-cutlist');
  assert.equal(report.version, 1);
  assert.equal(report.totals.totalMembers, 5);
  assert.equal(report.totals.uniqueProfiles, 2);
  assert.equal(report.members.length, 5);
  assert.equal(report.bom.length, 3); // 2 rails (800mm) + 2 posts (600mm) + 1 IPE120 beam (750mm)
  assert.ok(report.totals.totalMassKg > 15 && report.totals.totalMassKg < 40);

  // Check 45° miter/bevel cut angles on XZ portal members
  const rail = report.members.find(m => m.memberId === 'portal_frame/0');
  assert.ok(rail);
  assert.equal(rail.startCutKind, 'mitre');
  assert.equal(rail.endCutKind, 'mitre');
  assert.equal(Math.max(rail.startMiterDeg ?? 0, rail.startBevelDeg ?? 0), 45);
  assert.equal(Math.max(rail.endMiterDeg ?? 0, rail.endBevelDeg ?? 0), 45);
  assert.equal(rail.cutLengthMm, 800);

  // Check deterministic JSON & CSV (per-member and grouped)
  const jsonA = exportCutListJson(list);
  const jsonB = exportCutListJson(list);
  assert.equal(jsonA, jsonB);
  const parsed = JSON.parse(jsonA);
  assert.equal(parsed.totals.totalMembers, 5);

  const csvPerMember = exportCutListCsv(list, { mode: 'per-member' });
  const csvGrouped = exportCutListCsv(list, { mode: 'grouped' });
  assert.equal(csvPerMember, exportCutListCsv(list));
  const perMemberLines = csvPerMember.trim().split('\n');
  assert.equal(perMemberLines.length, 7); // header + 5 members + TOTAL
  assert.match(perMemberLines[0], /^item,member_id,profile_code,quantity,material,cut_length_mm,long_point_mm,start_cut,start_miter_deg,start_bevel_deg,end_cut,end_miter_deg,end_bevel_deg,unit_mass_kg,total_mass_kg$/);
  assert.match(perMemberLines[perMemberLines.length - 1], /^TOTAL,,2 profile\(s\),5,S355J2 Structural Steel,/);

  const groupedLines = csvGrouped.trim().split('\n');
  assert.equal(groupedLines.length, 5); // header + 3 BOM groups + TOTAL
  assert.match(csvGrouped, /portal_frame\/0;portal_frame\/2/);
  assert.match(csvGrouped, /portal_frame\/1;portal_frame\/3/);
});

test('#3968 listStandardSectionCodes and lookupStandardSection safely handle unknown, empty, prototype-key, and non-string inputs', () => {
  for (const badCatalog of ['nonexistent', 'toString', 'constructor', '__proto__', 'valueOf', '', 123, null]) {
    assert.deepEqual(listStandardSectionCodes(badCatalog), [], `expected [] for catalog ${String(badCatalog)}`);
  }
  assert.equal(listStandardSectionCodes('en-ipe').length, EN_IPE_SECTIONS.rows.length);

  for (const badCode of [null, undefined, 123, {}, [], '', '   ']) {
    assert.equal(lookupStandardSection(badCode), null, `expected null for code ${String(badCode)}`);
  }
});

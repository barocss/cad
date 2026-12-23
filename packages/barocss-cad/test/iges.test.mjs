import test from 'node:test'
import assert from 'node:assert/strict'
import {
  BarocssError,
  brepMassProperties,
  checkBrep,
  evaluateCadPart,
  exportIGES,
  extrudeProfileWithHoles,
  finishBrepEdges,
  importGeneralIGESAsBrep,
  importIGES,
  IGESImportError,
  transformBrep,
  validateIGESImport,
} from '../dist/index.js'

const curve = {
  kind: 'curve', id: 'circle', degree: 2, knots: [0, 0, 0, 1, 1, 1],
  controlPoints: [[10, 0, 0], [10, 10, 0], [0, 10, 0]], weights: [1, Math.SQRT1_2, 1],
}
const surface = {
  kind: 'surface', id: 'patch', degreeU: 1, degreeV: 1,
  knotsU: [2, 2, 5, 5], knotsV: [7, 7, 11, 11],
  controlPoints: [[[1, 2, 3], [4, 5, 6]], [[7, 8, 9], [10, 11, 12]]],
  weights: [[1, 2], [3, 4]],
}
const model = { name: 'exchange', version: 0, lengthUnit: 'mm', objects: [curve, surface] }
const rows = iges => iges.trimEnd().split('\n')
const sections = iges => {
  const result = { S: [], G: [], D: [], P: [], T: [] }
  for (const row of rows(iges)) result[row[72]].push(row)
  return result
}
const parameterValues = (iges, pointer) => sections(iges).P
  .filter(row => Number(row.slice(64, 72)) === pointer)
  .map(row => row.slice(0, 64)).join('').replace(/\s/g, '').replace(/;$/, '').split(',').map(Number)

test('IGES is deterministic ASCII with complete fixed-width records and correct pointer/count fields', () => {
  const first = exportIGES(model, ['circle', 'patch'])
  assert.deepEqual(first, exportIGES(model, ['circle', 'patch']))
  assert.match(first.iges, /^[\x20-\x7e\n]+$/)
  for (const row of rows(first.iges)) assert.equal(row.length, 80)
  const grouped = sections(first.iges)
  for (const [section, list] of Object.entries(grouped)) {
    assert.equal(first.report.records[section], list.length)
    list.forEach((row, index) => assert.equal(Number(row.slice(73)), index + 1))
  }
  for (let index = 0; index < first.report.objects.length; index++) {
    const entry = first.report.objects[index]
    const row = grouped.D[index * 2]
    const next = grouped.D[index * 2 + 1]
    assert.equal(Number(row.slice(0, 8)), entry.entity)
    assert.equal(Number(row.slice(8, 16)), entry.parameterPointer)
    assert.equal(Number(next.slice(24, 32)), entry.parameterRecords)
    const owned = grouped.P.filter(row => Number(row.slice(64, 72)) === entry.directoryPointer)
    assert.equal(owned.length, entry.parameterRecords)
    assert.equal(Number(owned[0].slice(73)), entry.parameterPointer)
  }
  const terminate = grouped.T[0]
  for (let index = 0; index < 4; index++) {
    const section = ['S', 'G', 'D', 'P'][index]
    assert.equal(terminate[index * 8], section)
    assert.equal(Number(terminate.slice(index * 8 + 1, index * 8 + 8)), grouped[section].length)
  }
  assert.equal(first.report.lengthUnit, 'mm')
  assert.equal(first.report.modelScale, 1)
  assert.equal(first.report.geometryLoss, 'none')
  assert.equal(first.report.nativeSourceIncluded, false)
  assert.equal(first.report.solid, false)
  assert.equal(first.report.geometryLossScope, 'selected-raw-curves-and-untrimmed-surfaces')
  assert.deepEqual(first.report.unsupported, ['trimmed-faces', 'topology', 'solid-models'])
})

test('126 parameters retain rational weights, all coordinates, knots and domain', () => {
  const { iges, report } = exportIGES(model, ['circle'])
  const values = parameterValues(iges, 1)
  assert.deepEqual(values.slice(0, 7), [126, 2, 2, 0, 0, 0, 0])
  assert.deepEqual(values.slice(7, 13), curve.knots)
  assert.deepEqual(values.slice(13, 16), curve.weights)
  assert.deepEqual(values.slice(16, 25), curve.controlPoints.flat())
  assert.deepEqual(values.slice(25), [0, 1, 0, 0, 0])
  assert.deepEqual(report.objects[0].domainU, [0, 1])
})

test('128 serializes U fastest for asymmetric weights and poles, then U/V domain pairs', () => {
  const { iges, report } = exportIGES(model, ['patch'])
  const values = parameterValues(iges, 1)
  assert.deepEqual(values.slice(0, 10), [128, 1, 1, 1, 1, 0, 0, 0, 0, 0])
  assert.deepEqual(values.slice(10, 18), [...surface.knotsU, ...surface.knotsV])
  assert.deepEqual(values.slice(18, 22), [1, 3, 2, 4])
  assert.deepEqual(values.slice(22, 34), [1, 2, 3, 7, 8, 9, 4, 5, 6, 10, 11, 12])
  assert.deepEqual(values.slice(34), [2, 5, 7, 11])
  assert.deepEqual(report.objects[0].domainU, [2, 5])
  assert.deepEqual(report.objects[0].domainV, [7, 11])
})

test('selection is explicit, ordered, and full IDs remain in the report', () => {
  const long = { ...curve, id: 'curve_identifier_more_than_eight' }
  const exported = exportIGES({ ...model, objects: [long, surface] }, ['patch', long.id])
  assert.deepEqual(exported.report.objects.map(entry => entry.id), ['patch', long.id])
  assert.equal(exported.report.objects[1].directoryLabel, 'curve_id')
  assert.equal(exported.report.objects[1].directoryPointer, 3)
  assert.throws(() => exportIGES(model, []), /Select/)
  assert.throws(() => exportIGES(model, ['circle', 'circle']), /Select/)
  assert.throws(() => exportIGES(model, ['absent']), /Unknown/)
  assert.throws(() => exportIGES({ ...model, objects: [curve, curve] }, ['circle']), /Duplicate/)
})

test('rejects unsupported units/entities and invalid native geometry instead of approximating', () => {
  assert.throws(() => exportIGES({ ...model, lengthUnit: 'inch' }, ['circle']), /millimetre/)
  assert.throws(() => exportIGES({ ...model, version: 1 }, ['circle']), /version 0/)
  assert.throws(() => exportIGES({ ...model, objects: [{ ...curve, kind: 'solid' }] }, ['circle']), /Unsupported/)
  assert.throws(() => exportIGES({ ...model, objects: [{ ...curve, weights: [1, -1, 1] }] }, ['circle']))
  assert.throws(() => exportIGES({ ...model, objects: [{ ...curve, controlPoints: [[Infinity, 0, 0]] }] }, ['circle']))
  assert.throws(() => exportIGES({ ...model, name: '한글' }, ['circle']), /ASCII/)
})

test('global section contains exact Hollerith lengths and unit/scale fields', () => {
  const { iges } = exportIGES({ ...model, name: 'a,b;name' }, ['circle'])
  const globals = sections(iges).G.map(row => row.slice(0, 72)).join('')
  assert.match(globals, /1H,,1H;,/)
  assert.match(globals, /1\.0,2,2HMM,/)
  assert.match(globals, /15H20000101\.000000/)
  // Delimiters in a name are Hollerith content, not extra global parameters.
  assert.match(globals, /12Ha,b;name\.igs/)
})

test('importIGES + validateIGESImport preserve Curve126/Surface128 coefficients, report label truncation and refuse unsupported entities', () => {
  const longCurve = { ...curve, id: 'guide_curve_long_a' }
  const longSurface = { ...surface, id: 'guide_curve_long_b' }
  const exported = exportIGES({ ...model, objects: [longCurve, longSurface] }, [longCurve.id, longSurface.id])
  assert.equal(exported.report.geometryLossScope, 'selected-raw-curves-and-untrimmed-surfaces')
  assert.deepEqual(exported.report.unsupported, ['trimmed-faces', 'topology', 'solid-models'])
  // Both writer IDs share the same 8-char prefix and truncate to 'guide_cu'.
  assert.deepEqual(exported.report.objects.map(o => o.directoryLabel), ['guide_cu', 'guide_cu'])

  const imported = importIGES(exported.iges, {
    sourceId: 'iges_roundtrip',
    modelName: 'iges_roundtrip',
    idPrefix: 'rt',
    maximumEntities: 16,
    maximumRecords: 8192,
  })
  const validated = validateIGESImport(imported)
  assert.equal(validated.entityCount, 2)
  assert.equal(validated.curveCount, 1)
  assert.equal(validated.surfaceCount, 1)
  assert.equal(validated.duplicateDirectoryLabelCount, 1)
  assert.equal(validated.losses.originalFullNativeIdsRecovered, false)
  assert.equal(validated.losses.directoryLabelsMayBeTruncated, true)
  assert.equal(validated.losses.originalFeaturesHistoryRecovered, false)
  assert.equal(validated.quality.trimmedTopology, false)
  assert.equal(validated.quality.topologyCertified, false)
  assert.equal(validated.quality.solid, false)
  assert.equal(imported.model.objects[0].kind, 'curve')
  assert.deepEqual(imported.model.objects[0].controlPoints, curve.controlPoints)
  assert.deepEqual(imported.model.objects[0].weights, curve.weights)
  assert.deepEqual(imported.model.objects[0].knots, curve.knots)
  assert.equal(imported.model.objects[1].kind, 'surface')
  assert.deepEqual(imported.model.objects[1].controlPoints, surface.controlPoints)
  assert.deepEqual(imported.model.objects[1].weights, surface.weights)
  assert.deepEqual(imported.model.objects[1].knotsU, surface.knotsU)
  assert.deepEqual(imported.model.objects[1].knotsV, surface.knotsV)

  // Tampering with the owned import result fails strict validateIGESImport reconstruction.
  const tampered = structuredClone(imported)
  tampered.model.objects[0].controlPoints[0][0] += 1
  assert.throws(() => validateIGESImport(tampered), err => err instanceof IGESImportError && err.code === 'OWNED')

  // Entity 144 (trimmed parametric surface) and non-zero transform matrix pointer are explicitly refused.
  const trimmedRows = exported.iges.split('\n')
  const firstDirIdx = trimmedRows.findIndex(row => row[72] === 'D')
  trimmedRows[firstDirIdx] = '     144' + trimmedRows[firstDirIdx].slice(8)
  trimmedRows[firstDirIdx + 1] = '     144' + trimmedRows[firstDirIdx + 1].slice(8)
  assert.throws(() => importIGES(trimmedRows.join('\n'), {
    sourceId: 'bad_trim', modelName: 'bad_trim', idPrefix: 'bt', maximumEntities: 16, maximumRecords: 8192,
  }), err => err instanceof IGESImportError && err.code === 'UNSUPPORTED')
})

test('#5105: exportIGES directly exports Brep and readonly Brep[] with round-trip via importGeneralIGESAsBrep across box, cylinder, holed block, and filleted solid', () => {
  const assertRoundTrip = (label, brep, expectedVol, relTol = 1e-3, options = undefined) => {
    const { iges, report } = exportIGES(brep, options)
    assert.equal(report.format, 'IGES 5.3 ASCII')
    assert.equal(report.lengthUnit, 'mm')
    assert.equal(report.solid, true)
    assert.equal(report.geometryLossScope, 'trimmed-brep-faces')
    assert.deepEqual(report.unsupported, [])
    for (const row of rows(iges)) assert.equal(row.length, 80, `${label}: 80-col IGES record`)
    const rt = importGeneralIGESAsBrep(iges, { idPrefix: `rt_${label}` })
    const chk = checkBrep(rt.brep, { strict: true })
    assert.equal(chk.valid, true, `${label}: strict checkBrep failed: ${chk.issues.slice(0, 3).join('; ')}`)
    const vol = brepMassProperties(rt.brep, 1).volume
    const relErr = Math.abs(vol - expectedVol) / Math.max(1, Math.abs(expectedVol))
    assert.ok(relErr <= relTol, `${label}: volume ${vol} vs expected ${expectedVol} (relErr=${relErr})`)
    return { iges, report, rt }
  }

  // 1) Box (30 x 24 x 18)
  const box = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [30, 24] },
      { id: 'e0', kind: 'extrude', sketch: 's0', height: 18 },
    ],
  }).outputs[0].brep
  const boxRt = assertRoundTrip('box', box, 30 * 24 * 18, 1e-5, { name: 'box_30_24_18' })
  assert.equal(boxRt.report.model, 'box_30_24_18')
  assert.equal(boxRt.rt.brep.faces.length, 6)

  // 2) Cylinder (R=12, H=25)
  const cyl = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'circle', center: [0, 0], radius: 12 },
      { id: 'e0', kind: 'extrude', sketch: 's0', height: 25 },
    ],
  }).outputs[0].brep
  assertRoundTrip('cylinder', cyl, Math.PI * 12 * 12 * 25, 1e-3)

  // 3) Holed block (extrudeProfileWithHoles)
  const holed = extrudeProfileWithHoles({
    id: 'holed_block',
    outer: [
      { kind: 'line', start: [-20, -15], end: [20, -15] },
      { kind: 'line', start: [20, -15], end: [20, 15] },
      { kind: 'line', start: [20, 15], end: [-20, 15] },
      { kind: 'line', start: [-20, 15], end: [-20, -15] },
    ],
    holes: [[{ kind: 'arc', start: [6, 0], center: [0, 0], direction: 'ccw' }]],
    height: 12,
  })
  const expectedHoledVol = (40 * 30 - Math.PI * 36) * 12
  const holedRt = assertRoundTrip('holed', holed, expectedHoledVol, 1e-3)
  assert.ok(holedRt.rt.brep.loops.some(l => l.kind === 'inner'), 'holed block must preserve inner hole loops')

  // 4) Filleted solid (finishBrepEdges)
  const baseBox = evaluateCadPart({
    format: 'barocss-cad-part',
    version: 1,
    units: 'mm',
    parameters: {},
    features: [
      { id: 's0', kind: 'sketch', profile: 'rectangle', min: [0, 0], max: [24, 20] },
      { id: 'e0', kind: 'extrude', sketch: 's0', height: 16 },
    ],
  }).outputs[0].brep
  const topEdgeNames = baseBox.edges
    .filter(e => {
      const v0 = baseBox.vertices.find(v => v.id === e.vertices[0])
      const v1 = baseBox.vertices.find(v => v.id === e.vertices[1])
      return v0 && v1 && Math.abs(v0.point[2] - 16) < 1e-6 && Math.abs(v1.point[2] - 16) < 1e-6
    })
    .map(e => e.name ?? e.id)
  const filleted = finishBrepEdges(baseBox, [topEdgeNames[0]], 3, 'fillet', 'f0')
  const filletedVol = brepMassProperties(filleted, 1).volume
  assertRoundTrip('filleted', filleted, filletedVol, 1e-3)

  // 5) Multi-body readonly Brep[]
  const shiftedCyl = transformBrep(cyl, {
    matrix: [1, 0, 0, 0, 1, 0, 0, 0, 1],
    offset: [60, 0, 0],
  })
  const multiVol = 30 * 24 * 18 + Math.PI * 12 * 12 * 25
  const multiRt = assertRoundTrip('multi', [box, shiftedCyl], multiVol, 1e-3, { name: 'multi_solid' })
  assert.equal(multiRt.rt.brep.shells.length, 2)

  // 6) Input guards for Brep mode
  assert.throws(() => exportIGES([]), err => err instanceof BarocssError && err.code === 'INPUT')
  assert.throws(() => exportIGES(box, ['not-options']), err => err instanceof BarocssError && err.code === 'INPUT')
})

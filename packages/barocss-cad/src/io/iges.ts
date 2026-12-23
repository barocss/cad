import { kernelRefusal } from '../core/barocss-error.js'
import { validateCurve, validateSurface } from '../core/math.js'
import type { Brep } from '../brep/brep-core.js'
import type { Curve, Model, Point, Surface } from '../types.js'

export interface IGESBrepExportOptions {
  /** Model / file name stored in the IGES Global section (printable ASCII, <= 252 chars). */
  readonly name?: string
}

export interface IGESObjectReport {
  id: string
  entity: 126 | 128 | 144
  directoryPointer: number
  parameterPointer: number
  parameterRecords: number
  domainU: [number, number]
  domainV?: [number, number]
  directoryLabel: string
}

export interface IGESExportReport {
  format: 'IGES 5.3 ASCII'
  model: string
  lengthUnit: 'mm'
  modelScale: 1
  geometryLoss: 'none'
  // IGES carries geometry only. Keep the native source and this full-ID map separately.
  nativeSourceIncluded: false
  solid: boolean
  objects: IGESObjectReport[]
  records: { S: number; G: number; D: number; P: number; T: number }
  timestampPolicy: 'fixed-20000101.000000'
  geometryLossScope: 'selected-raw-curves-and-untrimmed-surfaces' | 'trimmed-brep-faces'
  unsupported: readonly string[]
}

function integer(value: number, width: number): string {
  const text = String(value)
  if (!Number.isSafeInteger(value) || value < 0 || text.length > width) {
    throw new RangeError('IGES integer field overflow')
  }
  return text.padStart(width, ' ')
}

function real(value: number): string {
  if (!Number.isFinite(value)) throw new RangeError('IGES requires finite numbers')
  // The shortest round-trip decimal preserves each binary64 input. No rounding policy.
  const text = String(Object.is(value, -0) ? 0 : value).replace('e', 'E')
  return /[.E]/.test(text) ? text : `${text}.0`
}

function hollerith(value: string): string {
  if (!/^[\x20-\x7e]*$/.test(value) || value.length > 256) {
    throw new RangeError('IGES metadata must be printable ASCII, at most 256 characters')
  }
  return `${value.length}H${value}`
}

function record(body: string, section: string, sequence: number): string {
  if (body.length > 72) throw new RangeError('IGES record overflow')
  return body.padEnd(72, ' ') + section + integer(sequence, 7)
}

// Pack complete parameters when possible. Long Hollerith text continues at the next
// record without intervening padding, as required by its declared character count.
function pack(parameters: string[], width: number): string[] {
  const lines: string[] = []
  let current = ''
  for (let index = 0; index < parameters.length; index++) {
    let token = parameters[index] + (index === parameters.length - 1 ? ';' : ',')
    if (current && current.length + token.length > width) {
      lines.push(current.padEnd(width, ' '))
      current = ''
    }
    while (token.length > width) {
      lines.push(token.slice(0, width))
      token = token.slice(width)
    }
    current += token
  }
  if (current) lines.push(current.padEnd(width, ' '))
  return lines
}

function curveParameters(curve: Curve): string[] {
  const polynomial = curve.weights.every(weight => weight === curve.weights[0]) ? 1 : 0
  // General (nonplanar flag), open, nonperiodic curve. No plane restriction is added.
  const fields = [126, curve.controlPoints.length - 1, curve.degree, 0, 0, polynomial, 0]
  const data = [...curve.knots, ...curve.weights, ...curve.controlPoints.flat(),
    curve.knots[curve.degree], curve.knots[curve.controlPoints.length], 0, 0, 0]
  return [...fields.map(String), ...data.map(real)]
}

function surfaceParameters(surface: Surface): string[] {
  const nu = surface.controlPoints.length
  const nv = surface.controlPoints[0].length
  const weights: number[] = []
  const coordinates: number[] = []
  // Native grid is [u][v]. IGES 128 varies U fastest, for weights AND XYZ poles.
  for (let v = 0; v < nv; v++) {
    for (let u = 0; u < nu; u++) {
      weights.push(surface.weights[u][v])
      coordinates.push(...surface.controlPoints[u][v])
    }
  }
  const polynomial = weights.every(weight => weight === weights[0]) ? 1 : 0
  const fields = [128, nu - 1, nv - 1, surface.degreeU, surface.degreeV,
    0, 0, polynomial, 0, 0]
  const data = [...surface.knotsU, ...surface.knotsV, ...weights, ...coordinates,
    surface.knotsU[surface.degreeU], surface.knotsU[nu],
    surface.knotsV[surface.degreeV], surface.knotsV[nv]]
  return [...fields.map(String), ...data.map(real)]
}

function reverseCurve(curve: Curve): Curve {
  const k0 = curve.knots[0]
  const k1 = curve.knots[curve.knots.length - 1]
  const revKnots: number[] = new Array(curve.knots.length)
  for (let i = 0; i < curve.knots.length; i++) {
    revKnots[i] = k0 + k1 - curve.knots[curve.knots.length - 1 - i]
  }
  const revPts: Point[] = new Array(curve.controlPoints.length)
  const revW: number[] = new Array(curve.weights.length)
  for (let i = 0; i < curve.controlPoints.length; i++) {
    const src = curve.controlPoints[curve.controlPoints.length - 1 - i]
    revPts[i] = [src[0], src[1], src[2]]
    revW[i] = curve.weights[curve.weights.length - 1 - i]
  }
  return {
    kind: 'curve',
    id: curve.id,
    degree: curve.degree,
    knots: revKnots,
    controlPoints: revPts,
    weights: revW,
  }
}

function isBrepLike(value: unknown): value is Brep {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const b = value as Record<string, unknown>
  return (
    Array.isArray(b.bodies)
    && Array.isArray(b.shells)
    && Array.isArray(b.faces)
    && Array.isArray(b.loops)
    && Array.isArray(b.coedges)
    && Array.isArray(b.edges)
    && Array.isArray(b.vertices)
  )
}

function sanitizeAsciiLabel(raw: string): string {
  const cleaned = raw.replace(/[^\x20-\x7e]/g, '_').slice(0, 8)
  return cleaned || 'ENTITY'
}

function sanitizeModelName(raw: string | undefined): string {
  const cleaned = (raw ?? 'part').replace(/[^\x20-\x7e]/g, '_').slice(0, 240).trim()
  return cleaned || 'part'
}

function exportBrepIGES(
  breps: readonly Brep[],
  options?: IGESBrepExportOptions,
): { iges: string; report: IGESExportReport } {
  if (options !== undefined && (typeof options !== 'object' || options === null || Array.isArray(options))) {
    throw kernelRefusal('iges', 'INPUT', 'IGES B-rep export options must be an object')
  }
  if (breps.length === 0) {
    throw kernelRefusal('iges', 'INPUT', 'IGES B-rep export requires at least one B-rep')
  }
  for (let i = 0; i < breps.length; i++) {
    if (!isBrepLike(breps[i])) {
      throw kernelRefusal('iges', 'INPUT', `IGES B-rep export: invalid B-rep at index ${i}`)
    }
    if (breps[i].faces.length === 0) {
      throw kernelRefusal('iges', 'INPUT', `IGES B-rep export: B-rep at index ${i} has no faces`)
    }
  }
  const modelName = options?.name !== undefined ? options.name : sanitizeModelName(breps[0].source?.id)
  hollerith(modelName)
  hollerith(`${modelName}.igs`)

  const directories: string[] = []
  const parameters: string[] = []
  const objects: IGESObjectReport[] = []
  const usedFaceLabels = new Set<string>()
  let maximumCoordinate = 0

  const uniqueFaceLabel = (raw: string): string => {
    const base = sanitizeAsciiLabel(raw)
    if (!usedFaceLabels.has(base)) {
      usedFaceLabels.add(base)
      return base
    }
    for (let n = 1; n < 100000; n++) {
      const suffix = `_${n}`
      const candidate = `${base.slice(0, Math.max(0, 8 - suffix.length))}${suffix}`
      if (!usedFaceLabels.has(candidate)) {
        usedFaceLabels.add(candidate)
        return candidate
      }
    }
    return base
  }

  const trackPoints = (pts: readonly Point[]) => {
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i]
      const m = Math.max(Math.abs(p[0]), Math.abs(p[1]), Math.abs(p[2]))
      if (m > maximumCoordinate) maximumCoordinate = m
    }
  }

  const emitEntity = (
    type: number,
    params: string[],
    labelRaw: string,
    subordinate: '00' | '01',
  ): { pointerD: number; pointerP: number; parameterRecords: number; directoryLabel: string } => {
    const pointerD = directories.length + 1
    const pointerP = parameters.length + 1
    const chunks = pack(params, 64)
    const directoryLabel = sanitizeAsciiLabel(labelRaw)
    const status = `00${subordinate}0000`
    const first = [type, pointerP, 0, 0, 0, 0, 0, 0].map(n => integer(n, 8)).join('') + status
    const second = [type, 0, 0, chunks.length, 0].map(n => integer(n, 8)).join('')
      + ' '.repeat(16) + directoryLabel.padEnd(8, ' ') + integer(0, 8)
    directories.push(record(first, 'D', pointerD), record(second, 'D', pointerD + 1))
    for (const chunk of chunks) {
      parameters.push(record(chunk + integer(pointerD, 8), 'P', parameters.length + 1))
    }
    return { pointerD, pointerP, parameterRecords: chunks.length, directoryLabel }
  }

  for (let bi = 0; bi < breps.length; bi++) {
    const brep = breps[bi]
    const loopById = new Map(brep.loops.map(l => [l.id, l]))
    const coedgeById = new Map(brep.coedges.map(c => [c.id, c]))
    const edgeById = new Map(brep.edges.map(e => [e.id, e]))

    for (const face of brep.faces) {
      if (face.surface.kind !== 'surface') {
        throw kernelRefusal('iges', 'CAPABILITY', `IGES B-rep export does not support faceted mesh face ${face.name ?? face.id}`)
      }
      const surf = face.surface
      validateSurface(surf)
      for (const row of surf.controlPoints) trackPoints(row)

      const faceId = face.name ?? face.id
      const surfEnt = emitEntity(128, surfaceParameters(surf), faceId, '01')

      const emitLoopCos = (loopId: string): number | null => {
        const loop = loopById.get(loopId)
        if (!loop || loop.coedges.length === 0) return null
        const curveDes: number[] = []
        for (const coId of loop.coedges) {
          const co = coedgeById.get(coId)
          if (!co) continue
          const edge = edgeById.get(co.edge)
          if (!edge) continue
          const oriented = co.sense === 'reversed' ? reverseCurve(edge.curve) : edge.curve
          validateCurve(oriented)
          trackPoints(oriented.controlPoints)
          const crvEnt = emitEntity(126, curveParameters(oriented), edge.name ?? edge.id, '01')
          curveDes.push(crvEnt.pointerD)
        }
        if (curveDes.length === 0) return null
        const cptr = curveDes.length === 1
          ? curveDes[0]
          : emitEntity(102, ['102', String(curveDes.length), ...curveDes.map(String)], loop.id, '01').pointerD
        // Type 142: Curve on Parametric Surface (CRTN=0, SPTR=surf, BPTR=0, CPTR=3D loop, PREF=2 [3D preferred])
        const cosEnt = emitEntity(142, ['142', '0', String(surfEnt.pointerD), '0', String(cptr), '2'], loop.id, '01')
        return cosEnt.pointerD
      }

      let outerCosDe: number | null = null
      const innerCosDes: number[] = []
      for (const lid of face.loops) {
        const lp = loopById.get(lid)
        if (!lp) continue
        const cosDe = emitLoopCos(lid)
        if (cosDe === null) continue
        if (lp.kind === 'outer' && outerCosDe === null) outerCosDe = cosDe
        else innerCosDes.push(cosDe)
      }

      const trimParams = outerCosDe !== null
        ? ['144', String(surfEnt.pointerD), '1', String(innerCosDes.length), String(outerCosDe), ...innerCosDes.map(String)]
        : ['144', String(surfEnt.pointerD), '0', String(innerCosDes.length), '0', ...innerCosDes.map(String)]
      const trimEnt = emitEntity(144, trimParams, uniqueFaceLabel(faceId), '00')

      const domainU: [number, number] = [surf.knotsU[surf.degreeU], surf.knotsU[surf.controlPoints.length]]
      const domainV: [number, number] = [surf.knotsV[surf.degreeV], surf.knotsV[surf.controlPoints[0].length]]
      objects.push({
        id: faceId,
        entity: 144,
        directoryPointer: trimEnt.pointerD,
        parameterPointer: trimEnt.pointerP,
        parameterRecords: trimEnt.parameterRecords,
        directoryLabel: trimEnt.directoryLabel,
        domainU,
        domainV,
      })
    }
  }

  const allSolid = breps.every(b => b.bodies.length > 0 && b.bodies.every(body => body.kind === 'solid'))
  const date = hollerith('20000101.000000')
  const globals = pack([
    hollerith(','), hollerith(';'), hollerith('barocss-cad'), hollerith(`${modelName}.igs`),
    hollerith('barocss'), hollerith('cad-v0'), '32', '38', '6', '308', '17',
    hollerith('independent CAD consumer'), real(1), '2', hollerith('MM'), '1', real(0),
    date, real(1e-9), real(maximumCoordinate), hollerith('barocss'), hollerith('barocss'),
    '11', '0', date, hollerith(''),
  ], 72).map((body, index) => record(body, 'G', index + 1))
  const start = [record('barocss-cad: trimmed rational B-spline B-rep geometry in MM', 'S', 1)]
  const records = { S: start.length, G: globals.length, D: directories.length, P: parameters.length, T: 1 }
  const terminate = record(['S', 'G', 'D', 'P'].map(section =>
    section + integer(records[section as 'S' | 'G' | 'D' | 'P'], 7)).join(''), 'T', 1)
  return {
    iges: [...start, ...globals, ...directories, ...parameters, terminate].join('\n') + '\n',
    report: {
      format: 'IGES 5.3 ASCII',
      model: modelName,
      lengthUnit: 'mm',
      modelScale: 1,
      geometryLoss: 'none',
      nativeSourceIncluded: false,
      solid: allSolid,
      objects,
      records,
      timestampPolicy: 'fixed-20000101.000000',
      geometryLossScope: 'trimmed-brep-faces',
      unsupported: [],
    },
  }
}

/** Export explicitly selected native IDs from a version-0 model, or export direct `Brep` / `readonly Brep[]` bodies as trimmed IGES 5.3 ASCII in millimetres. No filesystem access. */
export function exportIGES(model: Model, ids: string[]): { iges: string; report: IGESExportReport }
export function exportIGES(input: Brep | readonly Brep[], options?: IGESBrepExportOptions): { iges: string; report: IGESExportReport }
export function exportIGES(
  input: Model | Brep | readonly Brep[],
  idsOrOptions?: string[] | IGESBrepExportOptions,
): { iges: string; report: IGESExportReport } {
  if (Array.isArray(input)) {
    return exportBrepIGES(input as readonly Brep[], idsOrOptions as IGESBrepExportOptions | undefined)
  }
  if (isBrepLike(input)) {
    return exportBrepIGES([input], idsOrOptions as IGESBrepExportOptions | undefined)
  }
  const model = input as Model
  const ids = idsOrOptions as string[]
  if (!model || typeof model !== 'object' || model.version !== 0 || model.lengthUnit !== 'mm' || typeof model.name !== 'string' || !Array.isArray(model.objects)) {
    throw kernelRefusal('iges', 'INPUT', 'IGES export requires a B-rep, B-rep array, or version 0 millimetre model')
  }
  hollerith(model.name)
  if (!Array.isArray(model.objects) || model.objects.length < 1 || model.objects.length > 16) {
    throw new RangeError('Model must contain 1..16 objects')
  }
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 16 || new Set(ids).size !== ids.length) {
    throw new RangeError('Select 1..16 distinct object IDs')
  }
  const byId = new Map<string, Curve | Surface>()
  for (const object of model.objects) {
    if (!object || typeof object !== 'object') {
      throw kernelRefusal('iges', 'INPUT', 'Invalid native object')
    }
    if (typeof object.id !== 'string' || !/^[A-Za-z_][A-Za-z0-9_-]*$/.test(object.id) || object.id.length > 256) {
      throw new RangeError('Invalid native object ID')
    }
    if (byId.has(object.id)) throw new RangeError('Duplicate native object ID')
    if (object.kind === 'curve') validateCurve(object)
    else if (object.kind === 'surface') validateSurface(object)
    else throw new RangeError('Unsupported IGES entity kind')
    byId.set(object.id, object)
  }
  const selected = ids.map(id => {
    const object = byId.get(id)
    if (!object) throw new RangeError(`Unknown native object ID: ${id}`)
    return object
  })
  const directories: string[] = []
  const parameters: string[] = []
  const objects: IGESObjectReport[] = []
  const usedFaceLabels = new Set<string>()
  let maximumCoordinate = 0

  const uniqueFaceLabel = (raw: string): string => {
    const base = sanitizeAsciiLabel(raw)
    if (!usedFaceLabels.has(base)) {
      usedFaceLabels.add(base)
      return base
    }
    for (let n = 1; n < 100000; n++) {
      const suffix = `_${n}`
      const candidate = `${base.slice(0, Math.max(0, 8 - suffix.length))}${suffix}`
      if (!usedFaceLabels.has(candidate)) {
        usedFaceLabels.add(candidate)
        return candidate
      }
    }
    return base
  }
  for (const object of selected) {
    const type = object.kind === 'curve' ? 126 : 128
    const pointerD = directories.length + 1
    const pointerP = parameters.length + 1
    const chunks = pack(object.kind === 'curve' ? curveParameters(object) : surfaceParameters(object), 64)
    const label = object.id.slice(0, 8)
    const first = [type, pointerP, 0, 0, 0, 0, 0, 0].map(n => integer(n, 8)).join('') + '00000000'
    const second = [type, 0, 0, chunks.length, 0].map(n => integer(n, 8)).join('')
      + ' '.repeat(16) + label.padEnd(8, ' ') + integer(0, 8)
    directories.push(record(first, 'D', pointerD), record(second, 'D', pointerD + 1))
    for (const chunk of chunks) {
      parameters.push(record(chunk + integer(pointerD, 8), 'P', parameters.length + 1))
    }
    const points = object.kind === 'curve' ? object.controlPoints : object.controlPoints.flat()
    for (const point of points) for (const coordinate of point) {
      maximumCoordinate = Math.max(maximumCoordinate, Math.abs(coordinate))
    }
    const domainU: [number, number] = object.kind === 'curve'
      ? [object.knots[object.degree], object.knots[object.controlPoints.length]]
      : [object.knotsU[object.degreeU], object.knotsU[object.controlPoints.length]]
    objects.push({ id: object.id, entity: type, directoryPointer: pointerD,
      parameterPointer: pointerP, parameterRecords: chunks.length, directoryLabel: label, domainU,
      ...(object.kind === 'surface' ? { domainV: [object.knotsV[object.degreeV],
        object.knotsV[object.controlPoints[0].length]] as [number, number] } : {}) })
  }
  const date = hollerith('20000101.000000')
  const globals = pack([
    hollerith(','), hollerith(';'), hollerith('barocss-cad'), hollerith(`${model.name}.igs`),
    hollerith('barocss'), hollerith('cad-v0'), '32', '38', '6', '308', '17',
    hollerith('independent CAD consumer'), real(1), '2', hollerith('MM'), '1', real(0),
    date, real(1e-9), real(maximumCoordinate), hollerith('barocss'), hollerith('barocss'),
    '11', '0', date, hollerith(''),
  ], 72).map((body, index) => record(body, 'G', index + 1))
  const start = [record('barocss-cad v0: open rational B-spline geometry in MM', 'S', 1)]
  const records = { S: start.length, G: globals.length, D: directories.length, P: parameters.length, T: 1 }
  const terminate = record(['S', 'G', 'D', 'P'].map(section =>
    section + integer(records[section as 'S' | 'G' | 'D' | 'P'], 7)).join(''), 'T', 1)
  return { iges: [...start, ...globals, ...directories, ...parameters, terminate].join('\n') + '\n',
    report: { format: 'IGES 5.3 ASCII', model: model.name, lengthUnit: 'mm', modelScale: 1,
      geometryLoss: 'none', nativeSourceIncluded: false, solid: false, objects, records,
      timestampPolicy: 'fixed-20000101.000000',
      geometryLossScope: 'selected-raw-curves-and-untrimmed-surfaces',
      unsupported: ['trimmed-faces', 'topology', 'solid-models'] } }
}

// R5.3 (D222): the machine-element features of the part model — connectors, O-rings, bearings, keys, rings, pins,
// keyways, shafts, springs, drives, cams and threads — moved out of part-model.ts's operation() as they were there. The
// dispatcher calls `machineOperation` for those kinds.
import { type BearingCode, isBearingError, type BearingFitClasses, type BearingRow, bearingRowProblem, seatedBearing } from './bearing.js';
import { type Brep } from '@barocss/cad/plugin';
import { type CamCode, isCamError, type CamLaw, type CamReport, type CamSpec, discCam } from './cam.js';
import { type ConnectorCode, isConnectorError, type ConnectorRow, connectorBody, connectorOpening } from './connector.js';
import { type DriveCode, isDriveError, type DriveRow, beltBand, couplingEnvelope, pulley, sprocket } from './drive.js';
import { type FitTable } from './fits.js';
import { type GlandCode, isGlandError, type GlandRanges, type ORingRow, glandCut, oringInGland } from './oring.js';
import { type HookedSpringReport, type HookedSpringSpec, type SpringDiagnosticCode, isSpringError, type SpringReport, type SpringSpec, compressionSpring, hookedSpring, springDimensions } from './spring.js';
import { type KeyFitClasses, type KeywayReport, type ShaftPartCode, isShaftPartError, keySolid, keywayCut, pinSolid, ringSolid } from './shaft-parts.js';
import { type ShaftDiagnosticCode, isShaftError, type ShaftSpec, shaftSolid } from './shaft.js';
import { type XY } from '@barocss/cad/plugin';
import { buildLobedKnob, type KnobPocketSide } from './lobed-knob.js';
import { buildPipeFlange, type PipeFlangeStyle } from './pipe-flange.js';
import { buildRatchetWheel, type RatchetHand } from './ratchet-wheel.js';
import { buildGenevaWheel } from './geneva-wheel.js';
import { buildHandwheel } from './handwheel.js';
import { buildEyeBolt, type EyeBoltStyle } from './eye-bolt.js';
import { buildShaftCollar, type ShaftCollarStyle } from './shaft-collar.js';
import { buildBellcrank } from './bellcrank.js';
import { buildTSlotNut, type TSlotNutStyle } from './t-slot-nut.js';
import { buildClevisFork } from './clevis-fork.js';
import { buildTurnbuckle, type TurnbuckleStyle } from './turnbuckle.js';
import { buildJawCoupling } from './jaw-coupling.js';
import { buildPillowBlock } from './pillow-block.js';
import { buildWingNut } from './wing-nut.js';
import { buildRodEnd, type RodEndShankStyle } from './rod-end.js';
import { transformBrep } from '@barocss/cad/plugin';
import { composeAffine3, unwrapRigidPart } from './part-validation.js';
import type { CadPartDim, CadPartErrorCode, CadPartPoint2, CadPartPoint3, Part, Result, CadPartFeature, Tools, PartHelpers } from '@barocss/cad/plugin';

/** Shaft diagnostics as the part model's codes (the shaft's own code kept in the message). */
const SHAFT_CODES: Record<ShaftDiagnosticCode, CadPartErrorCode> = { INVALID_INPUT: 'INPUT', SHAFT_STEPS: 'INPUT', KEYSEAT_DIMENSIONS: 'GEOMETRY', GROOVE_DIMENSIONS: 'GEOMETRY', HOLE_DIMENSIONS: 'GEOMETRY' };
/** Glands' diagnostics as the part model's codes (their warnings stay in the report). */
const GLAND_CODES: Record<GlandCode, CadPartErrorCode> = { INVALID_INPUT: 'INPUT', GLAND_DIMENSIONS: 'GEOMETRY', SQUEEZE_RANGE: 'GEOMETRY', FILL_RANGE: 'GEOMETRY', STRETCH_RANGE: 'GEOMETRY' };
/** Bearings' diagnostics as the part model's codes. */
const BEARING_CODES: Record<BearingCode, CadPartErrorCode> = { INVALID_INPUT: 'INPUT', SEAT_ABUTMENT: 'GEOMETRY', SEAT_FIT: 'GEOMETRY' };
/** Shaft parts' diagnostics as the part model's codes. */
const SHAFT_PART_CODES: Record<ShaftPartCode, CadPartErrorCode> = { INVALID_INPUT: 'INPUT', KEY_FIT: 'GEOMETRY', RING_FIT: 'GEOMETRY', PIN_FIT: 'GEOMETRY' };
/** Connector refusals as the part model's codes (R12c.7; the connector's own code kept in the message). */
const CONNECTOR_CODES: Record<ConnectorCode, CadPartErrorCode> = { INVALID_INPUT: 'INPUT', CONNECTOR_PLACEMENT: 'GEOMETRY', CONNECTOR_FIT: 'GEOMETRY' };
/** Drive refusals as the part model's codes (R12c.6b; the element's own code kept in the message). */
const DRIVE_CODES: Record<DriveCode, CadPartErrorCode> = { INVALID_INPUT: 'INPUT', UNSUPPORTED_TOOTH_FORM: 'CAPABILITY', TOOTH_FORM: 'GEOMETRY', BELT_GEOMETRY: 'GEOMETRY' };
/** Cam refusals as the part model's codes (the cam's own code kept in the message). */
const CAM_CODES: Record<CamCode, CadPartErrorCode> = { INVALID_INPUT: 'INPUT', CAM_UNDERCUT: 'GEOMETRY', PROFILE_BUDGET_EXCEEDED: 'CAPABILITY' };
/** Spring diagnostics as the part model's codes (the spring's own code kept in the message). */
const SPRING_CODES: Record<SpringDiagnosticCode, CadPartErrorCode> = { INVALID_INPUT: 'INPUT', SELF_INTERSECTION: 'GEOMETRY', COILS_OVERLAP: 'GEOMETRY', PROFILE_BUDGET_EXCEEDED: 'CAPABILITY', UNSUPPORTED_SPRING_KIND: 'CAPABILITY', LEG_OVERLAP: 'GEOMETRY' };
/** A machine-element feature's evaluation (part-model.ts's operation() for these kinds). */
export function machineOperation(f: CadPartFeature & Record<string, unknown>, t: Tools, k: PartHelpers): () => Result {
  const { dim, xy, xyz, solids, ref, fail, at } = t;
  const { isRecord, brepOf } = k;
  switch (f.kind) {
    case 'connector-opening': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('SELECTION', 'an opening is cut into one body');
      if (typeof f.face !== 'string') fail('INPUT', 'face must name the face the opening is cut into');
      const spec = { row: f.row as ConnectorRow, face: f.face as string, center: xyz(f.center as CadPartPoint3, 'center'), ...(f.rotation !== undefined ? { rotation: f.rotation as number } : {}) };
      return () => {
        let made: ReturnType<typeof connectorOpening> | undefined;
        try { made = connectorOpening(brepOf(target[0], at), spec, at); }
        catch (cause) { if (isConnectorError(cause)) fail(CONNECTOR_CODES[cause.code], `[${cause.code}] ${cause.message.replace(/^connector: /, '')}`); throw cause; }
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: made!.brep }, connector: made!.report }] };
      };
    }
    case 'connector-body': {
      const g = ref(f.opening, 'opening').result, gp = g.kind === 'solid' && g.parts.length === 1 ? g.parts[0] : undefined;
      if (!gp?.connector) fail('REFERENCE', `${String(f.opening)} is not a connector's opening`);
      return () => {
        let made: ReturnType<typeof connectorBody> | undefined;
        try { made = connectorBody(brepOf(gp!, at), gp!.connector!, at); }
        catch (cause) { if (isConnectorError(cause)) fail(CONNECTOR_CODES[cause.code], `[${cause.code}] ${cause.message.replace(/^connector: /, '')}`); throw cause; }
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: made!.brep }, connectorBody: { row: gp!.connector!.row, overlap: made!.overlap } }] };
      };
    }
    case 'oring-gland': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('SELECTION', 'a gland is cut into one body');
      if (typeof f.face !== 'string') fail('INPUT', 'face must name the face the groove is cut into');
      const rg = f.ring as Record<string, unknown> | undefined, gr = f.groove as Record<string, unknown> | undefined;
      if (!isRecord(rg) || !isRecord(gr)) fail('INPUT', 'ring and groove must be objects');
      const ring: ORingRow = { id: String(rg!.id), ...(rg!.dash !== undefined ? { dash: String(rg!.dash) } : {}), insideDiameter: rg!.insideDiameter as number, crossSection: rg!.crossSection as number, ...(rg!.source !== undefined ? { source: String(rg!.source) } : {}), ...(rg!.estimate !== undefined ? { estimate: rg!.estimate as boolean } : {}) };
      const spec = { kind: f.gland as 'piston' | 'rod' | 'face', ring, face: f.face as string, grooveDiameter: dim(gr!.diameter as CadPartDim, 'groove.diameter', true), width: dim(gr!.width as CadPartDim, 'groove.width', true),
        ...(gr!.at !== undefined ? { at: dim(gr!.at as CadPartDim, 'groove.at') } : {}), ...(gr!.depth !== undefined ? { depth: dim(gr!.depth as CadPartDim, 'groove.depth', true) } : {}), ...(gr!.center !== undefined ? { center: xyz(gr!.center as CadPartPoint3, 'groove.center') } : {}),
        ...(f.seal !== undefined ? { sealDiameter: dim(f.seal as CadPartDim, 'seal', true) } : {}), ...(f.ranges !== undefined ? { ranges: f.ranges as GlandRanges } : {}), ...(f.fit !== undefined ? { fit: f.fit as { tables: readonly FitTable[]; seal?: string; groove?: string } } : {}) };
      return () => {
        let made: ReturnType<typeof glandCut> | undefined;
        try { made = glandCut(brepOf(target[0], at), spec, at); }
        catch (cause) { if (isGlandError(cause)) fail(GLAND_CODES[cause.code], `[${cause.code}] ${cause.message.replace(/^gland: /, '')}`); throw cause; }
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: made!.brep }, gland: made!.report, glandPlace: made!.place }] };
      };
    }
    case 'oring': {
      const g = ref(f.gland, 'gland').result, gp = g.kind === 'solid' && g.parts.length === 1 ? g.parts[0] : undefined;
      if (!gp?.gland || !gp.glandPlace) fail('REFERENCE', `${String(f.gland)} is not an O-ring gland`);
      return () => {
        const made = oringInGland(gp!.gland!, gp!.glandPlace!, at);
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: made.brep }, oring: { ring: gp!.gland!.ring, overlap: made.overlap, stretchedCrossSection: gp!.gland!.stretchedCrossSection } }] };
      };
    }
    case 'bearing': {
      // (R12c.4, D158: on the shaft, referenced, not consumed; in the housing, referenced too.)
      const p = bearingRowProblem(f.row); if (p) fail('INPUT', `[INVALID_INPUT] ${p}`);
      const other = ref(f.shaft, 'shaft').result, sp = other.kind === 'solid' && other.parts.length === 1 ? other.parts[0] : undefined;
      const unwrapped = sp ? unwrapRigidPart(sp, String(f.shaft), x => !!(x.shaft && x.shaftPlace), fail) : undefined;
      const shaftBase = unwrapped?.base;
      if (!sp || !shaftBase?.shaft || !shaftBase.shaftPlace) return fail('REFERENCE', `${String(f.shaft)} is not a shaft`);
      const shaftPlace = unwrapped!.moved ? composeAffine3(unwrapped!.affine, shaftBase.shaftPlace) : shaftBase.shaftPlace;
      if (!Number.isInteger(f.step) || (f.step as number) < 1) fail('INPUT', 'step must be a number from 1');
      let housing: Part | undefined;
      if (f.housing !== undefined) { const h = ref(f.housing, 'housing').result; if (h.kind !== 'solid' || h.parts.length !== 1) fail('REFERENCE', `${String(f.housing)} is not one body`); housing = (h as Extract<Result, { kind: 'solid' }>).parts[0]; }
      const fit = f.fit === undefined ? undefined : isRecord(f.fit) && Array.isArray((f.fit as Record<string, unknown>).tables) ? f.fit as unknown as BearingFitClasses : fail('INPUT', 'fit must be { tables, shaft?, housing? }');
      return () => {
        let made: ReturnType<typeof seatedBearing> | undefined;
        try { made = seatedBearing(f.row as BearingRow, { report: shaftBase.shaft!, place: shaftPlace, brep: brepOf(sp, String(f.shaft)) }, { step: f.step as number, against: f.against as 'start' | 'end', ...(housing ? { housing: brepOf(housing, String(f.housing)) } : {}), ...(fit ? { fit } : {}) }, at); }
        catch (cause) { if (isBearingError(cause)) fail(BEARING_CODES[cause.code], `[${cause.code}] ${cause.message.replace(/^bearing: /, '')}`); throw cause; }
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: made!.brep }, bearing: made!.report }] };
      };
    }
    case 'key': case 'retaining-ring': case 'pin': {
      // (R12c.3b, D157: the shaft referenced, not consumed — it stays an output of its own, as a meshing gear's.)
      const other = ref(f.shaft, 'shaft').result, sp = other.kind === 'solid' && other.parts.length === 1 ? other.parts[0] : undefined;
      const unwrapped = sp ? unwrapRigidPart(sp, String(f.shaft), x => !!(x.shaft && x.shaftPlace), fail) : undefined;
      const shaftBase = unwrapped?.base;
      if (!sp || !shaftBase?.shaft || !shaftBase.shaftPlace) return fail('REFERENCE', `${String(f.shaft)} is not a shaft`);
      const shaftPlace = unwrapped!.moved ? composeAffine3(unwrapped!.affine, shaftBase.shaftPlace) : shaftBase.shaftPlace;
      const placed = { report: shaftBase.shaft, place: shaftPlace };
      const index = (v: unknown, what: string) => { if (!Number.isInteger(v) || (v as number) < 1) fail('INPUT', `${what} must be a number from 1`); return v as number; };
      const optDim = (v: unknown, what: string) => v === undefined ? undefined : dim(v as CadPartDim, what, true);
      const partFail = (cause: unknown): never => { if (isShaftPartError(cause)) fail(SHAFT_PART_CODES[cause.code], `[${cause.code}] ${cause.message.replace(/^shaft part: /, '')}`); throw cause; };
      let hub: KeywayReport | undefined;
      if (f.kind === 'key' && f.hub !== undefined) { const h = ref(f.hub, 'hub').result, hp = h.kind === 'solid' && h.parts.length === 1 ? h.parts[0] : undefined; if (!hp?.keyway) fail('REFERENCE', `${String(f.hub)} is not a keyway`); hub = hp!.keyway; }
      const fit = f.kind === 'key' && f.fit !== undefined ? (isRecord(f.fit) && Array.isArray((f.fit as Record<string, unknown>).tables) && typeof (f.fit as Record<string, unknown>).key === 'string' ? f.fit as unknown as KeyFitClasses : fail('INPUT', 'fit must be { tables, key, seat?, hub? }')) : undefined;
      return () => {
        try {
          if (f.kind === 'key') { const made = keySolid(placed, { keyseat: index(f.keyseat, 'keyseat'), height: dim(f.height as CadPartDim, 'height', true), ...(f.width !== undefined ? { width: optDim(f.width, 'width') } : {}), ...(f.length !== undefined ? { length: optDim(f.length, 'length') } : {}), ...(f.ends !== undefined ? { ends: f.ends as 'round' | 'square' } : {}), ...(hub ? { hub } : {}), ...(fit ? { fit } : {}) }, at); return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: made.brep }, key: made.report }] }; }
          if (f.kind === 'retaining-ring') { const row = f.row as Record<string, unknown> | undefined; const made = ringSolid(placed, { groove: index(f.groove, 'groove'), thickness: dim(f.thickness as CadPartDim, 'thickness', true), outerDiameter: dim(f.outerDiameter as CadPartDim, 'outerDiameter', true), ...(row ? { row: { ...(row.shaftDiameter !== undefined ? { shaftDiameter: row.shaftDiameter as number } : {}), ...(row.grooveDiameter !== undefined ? { grooveDiameter: row.grooveDiameter as number } : {}), ...(row.grooveWidth !== undefined ? { grooveWidth: row.grooveWidth as number } : {}), ...(row.source !== undefined ? { source: row.source as string } : {}), ...(row.estimate !== undefined ? { estimate: row.estimate as boolean } : {}) } } : {}) }, at); return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: made.brep }, ring: made.report }] }; }
          const made = pinSolid(placed, { hole: index(f.hole, 'hole'), ...(f.diameter !== undefined ? { diameter: optDim(f.diameter, 'diameter') } : {}), ...(f.length !== undefined ? { length: optDim(f.length, 'length') } : {}), ...(f.fit ? { fit: true } : {}) }, at);
          return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep: made.brep }, pin: made.report }] };
        } catch (cause) { return partFail(cause); }
      };
    }
    case 'keyway': {
      const target = solids(f.target, 'target');
      if (target.length !== 1) fail('SELECTION', 'a keyway is cut into one body');
      if (typeof f.face !== 'string') fail('INPUT', 'face must name the bore');
      const b = dim(f.width as CadPartDim, 'width', true), t2 = dim(f.depth as CadPartDim, 'depth', true);
      if (f.angle !== undefined && !(typeof f.angle === 'number' && Number.isFinite(f.angle))) fail('INPUT', 'angle must be a number of degrees');
      return () => {
        let made: ReturnType<typeof keywayCut> | undefined;
        try { made = keywayCut(brepOf(target[0], at), { face: f.face as string, width: b, depth: t2, ...(f.angle !== undefined ? { angle: f.angle as number } : {}) }, at); }
        catch (cause) { if (isShaftPartError(cause)) fail(SHAFT_PART_CODES[cause.code], `[${cause.code}] ${cause.message.replace(/^shaft part: /, '')}`); throw cause; }
        const src = target[0];
        return { kind: 'solid', parts: [{
          solid: { kind: 'brep', brep: made!.brep },
          keyway: made!.report,
          ...(src.gear ? { gear: src.gear } : {}),
          ...(src.gearPlace ? { gearPlace: src.gearPlace } : {}),
          ...(src.internalGear ? { internalGear: src.internalGear } : {}),
          ...(src.internalPlace ? { internalPlace: src.internalPlace } : {}),
          ...(src.shaft ? { shaft: src.shaft } : {}),
          ...(src.shaftPlace ? { shaftPlace: src.shaftPlace } : {}),
        }] };
      };
    }
    case 'shaft': {
      if (f.generator !== undefined && f.generator !== 'shaft@0') fail('CAPABILITY', `generator ${String(f.generator)} is not known to this kernel`);
      const list = <T,>(v: unknown, what: string): T[] => { if (v === undefined) return []; if (!Array.isArray(v)) fail('INPUT', `${what} must be a list`); return v as T[]; };
      const rec = (v: unknown, what: string): Record<string, unknown> => { if (!isRecord(v)) fail('INPUT', `${what} must be an object`); return v as Record<string, unknown>; };
      const opt = (v: unknown, what: string) => v === undefined ? undefined : dim(v as CadPartDim, what);
      const deg = (v: unknown, what: string) => { if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v))) fail('INPUT', `${what} must be a number of degrees`); return v as number | undefined; };
      const steps = list<unknown>(f.steps, 'steps').map((x, k) => {
        const s = rec(x, `steps[${k}]`), at = `steps[${k}]`, u = s.undercut === undefined ? undefined : rec(s.undercut, `${at}.undercut`);
        return { diameter: dim(s.diameter as CadPartDim, `${at}.diameter`), length: dim(s.length as CadPartDim, `${at}.length`), ...(s.fillet !== undefined ? { fillet: opt(s.fillet, `${at}.fillet`) } : {}),
          ...(u ? { undercut: { width: dim(u.width as CadPartDim, `${at}.undercut.width`), depth: dim(u.depth as CadPartDim, `${at}.undercut.depth`) } } : {}),
          grooves: list<unknown>(s.grooves, `${at}.grooves`).map((g, j) => { const r = rec(g, `${at}.grooves[${j}]`); return { diameter: dim(r.diameter as CadPartDim, 'groove diameter'), width: dim(r.width as CadPartDim, 'groove width'), at: dim(r.at as CadPartDim, 'groove at') }; }),
          keyseats: list<unknown>(s.keyseats, `${at}.keyseats`).map((g, j) => { const r = rec(g, `${at}.keyseats[${j}]`); return { width: dim(r.width as CadPartDim, 'keyseat width'), depth: dim(r.depth as CadPartDim, 'keyseat depth'), length: dim(r.length as CadPartDim, 'keyseat length'), offset: dim(r.offset as CadPartDim, 'keyseat offset'),
            ...(r.ends !== undefined ? { ends: r.ends as 'square' | 'end-mill' | 'disc' } : {}), ...(r.cutterRadius !== undefined ? { cutterRadius: opt(r.cutterRadius, 'keyseat cutterRadius') } : {}), ...(r.angle !== undefined ? { angle: deg(r.angle, 'keyseat angle') } : {}) }; }) };
      });
      const ch = f.chamfers as unknown;
      if (ch !== undefined && !(Array.isArray(ch) && ch.length === 2)) fail('INPUT', 'chamfers must be [start, end]');
      const spec: ShaftSpec = { steps, ...(ch ? { chamfers: [dim((ch as CadPartDim[])[0], 'chamfers[0]'), dim((ch as CadPartDim[])[1], 'chamfers[1]')] as const } : {}),
        holes: list<unknown>(f.holes, 'holes').map((h, j) => { const r = rec(h, `holes[${j}]`); return { diameter: dim(r.diameter as CadPartDim, 'hole diameter'), at: dim(r.at as CadPartDim, 'hole at'), ...(r.angle !== undefined ? { angle: deg(r.angle, 'hole angle') } : {}) }; }) };
      const c = f.center === undefined ? [0, 0] : xy(f.center as CadPartPoint2, 'center'), z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from'), turn = (deg(f.rotation, 'rotation') ?? 0) * Math.PI / 180;
      return () => {
        let made: ReturnType<typeof shaftSolid> | undefined;
        try { made = shaftSolid(spec, { id: at }); } catch (cause) { if (isShaftError(cause)) fail(SHAFT_CODES[cause.code], `[${cause.code}] ${cause.message.replace(/^shaft: /, '')}`); throw cause; }
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0 ? transformBrep(made!.brep, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] }) : made!.brep;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, shaft: made!.report, shaftPlace: { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] } }] };
      };
    }
    case 'spring': {
      if (f.generator !== undefined && f.generator !== 'spring@0') fail('CAPABILITY', `generator ${String(f.generator)} is not known to this kernel`);
      const opt = (k: string) => f[k as keyof typeof f] === undefined ? undefined : dim(f[k as keyof typeof f] as CadPartDim, k, true);
      const num = (k: string) => { const v = f[k as keyof typeof f]; if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v))) fail('INPUT', `${k} must be a number`); return v as number | undefined; };
      if (f.shearModulusEstimate !== undefined && typeof f.shearModulusEstimate !== 'boolean') fail('INPUT', 'shearModulusEstimate must be true or false');
      const spec: SpringSpec = { wireDiameter: dim(f.wire as CadPartDim, 'wire', true), activeCoils: num('activeCoils') as number,
        ...(f.diameter !== undefined ? { meanDiameter: opt('diameter') } : {}), ...(f.outerDiameter !== undefined ? { outerDiameter: opt('outerDiameter') } : {}), ...(f.innerDiameter !== undefined ? { innerDiameter: opt('innerDiameter') } : {}),
        ...(f.pitch !== undefined ? { pitch: opt('pitch') } : {}), ...(f.freeLength !== undefined ? { freeLength: opt('freeLength') } : {}),
        ...(f.hand !== undefined ? { hand: f.hand as SpringSpec['hand'] } : {}), ...(f.ends !== undefined ? { ends: f.ends as SpringSpec['ends'] } : {}), ...(f.endCoils !== undefined ? { endCoils: num('endCoils') } : {}), ...(f.transition !== undefined ? { transition: num('transition') } : {}),
        ...(f.shearModulus !== undefined ? { shearModulus: num('shearModulus'), ...(f.shearModulusEstimate ? { shearModulusEstimate: true } : {}) } : {}), ...(f.load !== undefined ? { load: num('load') } : {}), ...(f.profileTolerance !== undefined ? { profileTolerance: num('profileTolerance') } : {}),
        ...(f.type !== undefined ? { type: f.type as SpringSpec['type'] } : {}), ...(f.body !== undefined ? { body: f.body as SpringSpec['body'] } : {}), ...(f.wireSection !== undefined ? { wire: f.wireSection as SpringSpec['wire'] } : {}) };
      const springFail = (cause: unknown): never => { if (isSpringError(cause)) fail(SPRING_CODES[cause.code], `[${cause.code}] ${cause.message.replace(/^spring: /, '')}`); throw cause; };
      const hooked = f.type === 'extension' || f.type === 'torsion';
      if (!hooked && (f.hooks !== undefined || f.bendRadius !== undefined || f.loopRadius !== undefined || f.loopAngle !== undefined || f.initialTension !== undefined || f.legLengths !== undefined || f.youngsModulus !== undefined || f.moment !== undefined)) fail('INPUT', 'hooks, bends, loops, initial tension, legs, E and a moment belong to an extension or a torsion spring (give its type)');
      if (f.youngsModulusEstimate !== undefined && typeof f.youngsModulusEstimate !== 'boolean') fail('INPUT', 'youngsModulusEstimate must be true or false');
      const legs = f.legLengths as unknown;
      if (legs !== undefined && !(Array.isArray(legs) && legs.length === 2)) fail('INPUT', 'legLengths must be [start, end]');
      const hspec: HookedSpringSpec | undefined = hooked ? { ...spec, ...(f.hooks !== undefined ? { hooks: f.hooks as HookedSpringSpec['hooks'] } : {}), ...(f.bendRadius !== undefined ? { bendRadius: opt('bendRadius') } : {}), ...(f.loopRadius !== undefined ? { loopRadius: opt('loopRadius') } : {}),
        ...(f.loopAngle !== undefined ? { loopAngle: num('loopAngle') } : {}), ...(f.initialTension !== undefined ? { initialTension: num('initialTension') } : {}),
        ...(legs !== undefined ? { legLengths: [dim((legs as CadPartDim[])[0], 'legLengths[0]', true), dim((legs as CadPartDim[])[1], 'legLengths[1]', true)] as const } : {}),
        ...(f.youngsModulus !== undefined ? { youngsModulus: num('youngsModulus'), ...(f.youngsModulusEstimate ? { youngsModulusEstimate: true } : {}) } : {}), ...(f.moment !== undefined ? { moment: num('moment') } : {}) } : undefined;
      if (!hspec) { try { springDimensions(spec); } catch (cause) { springFail(cause); } }
      const c = f.center === undefined ? [0, 0] : xy(f.center as CadPartPoint2, 'center'), z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from'), turn = (num('rotation') ?? 0) * Math.PI / 180;
      return () => {
        let made: { readonly brep: Brep; readonly report: SpringReport | HookedSpringReport } | undefined;
        try { made = hspec ? hookedSpring(hspec, { id: at }) : compressionSpring(spec, { id: at }); } catch (cause) { springFail(cause); }
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0 ? transformBrep(made!.brep, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] }) : made!.brep;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, spring: made!.report }] };
      };
    }
    case 'sprocket': case 'pulley': case 'belt': case 'coupling': {
      const gen = `${f.kind}@0`;
      if (f.generator !== undefined && f.generator !== gen) fail('CAPABILITY', `generator ${String(f.generator)} is not known to this kernel`);
      const opt = (key: string) => (f as Record<string, unknown>)[key] === undefined ? undefined : dim((f as Record<string, unknown>)[key] as CadPartDim, key);
      const int = (key: string) => { const v = (f as Record<string, unknown>)[key]; if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v))) fail('INPUT', `${key} must be a number`); return v as number | undefined; };
      const row = (f as { row?: unknown }).row as DriveRow;
      if (!row || typeof row !== 'object') fail('INPUT', 'row must be the drive row (a chain, a belt or a coupling row) inline');
      const c = f.center === undefined ? [0, 0] : xy(f.center as CadPartPoint2, 'center'), z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from'), turn = (int('rotation') ?? 0) * Math.PI / 180;
      const g = f as Record<string, unknown>, radii = g.pitchRadii as unknown;
      if (f.kind === 'belt' && !(Array.isArray(radii) && radii.length === 2)) fail('INPUT', 'pitchRadii must be [first wheel, second wheel]');
      const make = (): { brep: Brep; part: Record<string, unknown> } => {
        switch (f.kind) {
          case 'sprocket': { const m = sprocket({ chain: row as never, teeth: int('teeth') as number, tipDiameter: opt('tip') as number, width: opt('width') as number, ...(g.seat !== undefined ? { seatDiameter: opt('seat') } : {}), ...(g.toothForm !== undefined ? { toothForm: g.toothForm as 'pivot-clearance' } : {}), ...(g.bore !== undefined ? { boreDiameter: opt('bore') } : {}), ...(g.minimumRim !== undefined ? { minimumRim: opt('minimumRim') } : {}) }, { id: at }); return { brep: m.brep, part: { sprocket: m.report } }; }
          case 'pulley': { const m = pulley({ belt: row as never, ...(g.teeth !== undefined ? { teeth: int('teeth') } : {}), ...(g.diameter !== undefined ? { diameter: opt('diameter') } : {}), ...(g.grooves !== undefined ? { grooves: int('grooves') } : {}), ...(g.width !== undefined ? { width: opt('width') } : {}), ...(g.crown !== undefined ? { crown: opt('crown') } : {}), ...(g.bore !== undefined ? { boreDiameter: opt('bore') } : {}), ...(g.minimumRim !== undefined ? { minimumRim: opt('minimumRim') } : {}) }, { id: at }); return { brep: m.brep, part: { pulley: m.report } }; }
          case 'belt': {
            const r = radii as CadPartDim[];
            const tr = Array.isArray(g.tipRadii) && g.tipRadii.length === 2
              ? [dim((g.tipRadii as CadPartDim[])[0], 'tipRadii[0]', true), dim((g.tipRadii as CadPartDim[])[1], 'tipRadii[1]', true)] as const
              : undefined;
            const m = beltBand({
              row: row as never,
              pitchRadii: [dim(r[0], 'pitchRadii[0]', true), dim(r[1], 'pitchRadii[1]', true)],
              centerDistance: dim(g.centerDistance as CadPartDim, 'centerDistance', true),
              ...(g.rounding !== undefined ? { rounding: g.rounding as 'whole' | 'even' } : {}),
              ...(g.width !== undefined ? { width: opt('width') } : {}),
              ...(tr ? { tipRadii: tr } : {}),
              ...(g.grooves !== undefined ? { grooves: int('grooves') } : {}),
            }, { id: at });
            return { brep: m.brep, part: { belt: m.report } };
          }
          default: { const m = couplingEnvelope(row as never, { id: at }); return { brep: m.brep, part: { coupling: m.report } }; }
        }
      };
      return () => {
        let made: { brep: Brep; part: Record<string, unknown> } | undefined;
        try { made = make(); } catch (cause) { if (isDriveError(cause)) fail(DRIVE_CODES[cause.code], `[${cause.code}] ${cause.message.replace(/^drive: /, '')}`); throw cause; }
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0 ? transformBrep(made!.brep, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] }) : made!.brep;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, ...made!.part }] };
      };
    }
    case 'cam': {
      if (f.generator !== undefined && f.generator !== 'cam@0') fail('CAPABILITY', `generator ${String(f.generator)} is not known to this kernel`);
      const opt = (key: string) => f[key as keyof typeof f] === undefined ? undefined : dim(f[key as keyof typeof f] as CadPartDim, key);
      const num = (key: string) => { const v = f[key as keyof typeof f]; if (v !== undefined && !(typeof v === 'number' && Number.isFinite(v))) fail('INPUT', `${key} must be a number`); return v as number | undefined; };
      const segs = f.segments as unknown;
      if (!Array.isArray(segs)) fail('INPUT', 'segments must be a list of { angle, to?, law? }');
      const keys = ['angle', 'to', 'law'];
      (segs as Record<string, unknown>[]).forEach((g, i) => { if (!g || typeof g !== 'object') fail('INPUT', `segments[${i}] must be { angle, to?, law? }`); const extra = Object.keys(g).find(x => !keys.includes(x)); if (extra) fail('INPUT', `segments[${i}].${extra} is not angle, to or law`); });
      const spec: CamSpec = { baseRadius: dim(f.base as CadPartDim, 'base', true), thickness: dim(f.thickness as CadPartDim, 'thickness', true), follower: f.follower as CamSpec['follower'],
        ...(f.motion !== undefined ? { motion: f.motion as CamSpec['motion'] } : {}), ...(f.roller !== undefined ? { rollerRadius: opt('roller') } : {}), ...(f.offset !== undefined ? { offset: opt('offset') } : {}),
        ...(f.pivotDistance !== undefined ? { pivotDistance: opt('pivotDistance') } : {}), ...(f.armLength !== undefined ? { armLength: opt('armLength') } : {}), ...(f.faceOffset !== undefined ? { faceOffset: opt('faceOffset') } : {}),
        ...(f.faceWidth !== undefined ? { faceWidth: opt('faceWidth') } : {}), ...(f.bore !== undefined ? { boreDiameter: opt('bore') } : {}), ...(f.minimumRim !== undefined ? { minimumRim: opt('minimumRim') } : {}),
        ...(f.pressureAngleLimit !== undefined ? { pressureAngleLimit: num('pressureAngleLimit') } : {}), ...(f.profileTolerance !== undefined ? { profileTolerance: num('profileTolerance') } : {}),
        segments: (segs as { angle: number; to?: number; law?: CamLaw }[]).map(g => ({ angle: g.angle, ...(g.to !== undefined ? { to: g.to } : {}), ...(g.law !== undefined ? { law: g.law } : {}) })) };
      const c = f.center === undefined ? [0, 0] : xy(f.center as CadPartPoint2, 'center'), z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from'), turn = (num('rotation') ?? 0) * Math.PI / 180;
      return () => {
        let made: { readonly brep: Brep; readonly report: CamReport } | undefined;
        try { made = discCam(spec, { id: at }); } catch (cause) { if (isCamError(cause)) fail(CAM_CODES[cause.code], `[${cause.code}] ${cause.message.replace(/^cam: /, '')}`); throw cause; }
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0 ? transformBrep(made!.brep, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] }) : made!.brep;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep }, cam: made!.report }] };
      };
    }
    case 'pipe-flange': {
      const style = (f.style ?? 'slip-on') as PipeFlangeStyle;
      if (style !== 'slip-on' && style !== 'weld-neck' && style !== 'blind') {
        fail('PARAMETER', `pipe-flange style must be slip-on, weld-neck, or blind (got ${String(style)})`);
      }
      const outerDiameter = dim(f.outerDiameter as CadPartDim, 'outerDiameter', true);
      const flangeThickness = dim(f.flangeThickness as CadPartDim, 'flangeThickness', true);
      const boreDiameter = f.boreDiameter === undefined ? 35 : dim(f.boreDiameter as CadPartDim, 'boreDiameter', style !== 'blind');
      const boltCircleDiameter = dim(f.boltCircleDiameter as CadPartDim, 'boltCircleDiameter', true);
      const boltCount = f.boltCount === undefined ? 6 : Number(f.boltCount);
      if (!Number.isInteger(boltCount)) fail('PARAMETER', 'pipe-flange boltCount must be an integer');
      const boltHoleDiameter = dim(f.boltHoleDiameter as CadPartDim, 'boltHoleDiameter', true);
      const raisedFaceDiameter = f.raisedFaceDiameter === undefined ? 0 : dim(f.raisedFaceDiameter as CadPartDim, 'raisedFaceDiameter');
      const raisedFaceHeight = f.raisedFaceHeight === undefined ? 0 : dim(f.raisedFaceHeight as CadPartDim, 'raisedFaceHeight');
      const hubHeight = f.hubHeight === undefined ? 14 : dim(f.hubHeight as CadPartDim, 'hubHeight', false);
      const hubDiameter = f.hubDiameter === undefined
        ? boreDiameter + 18
        : dim(f.hubDiameter as CadPartDim, 'hubDiameter', style !== 'blind' && hubHeight > 1e-4);
      const neckDiameter = f.neckDiameter === undefined ? undefined : dim(f.neckDiameter as CadPartDim, 'neckDiameter', true);
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'pipe-flange rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildPipeFlange(
          {
            style,
            outerDiameter,
            flangeThickness,
            boreDiameter,
            boltCircleDiameter,
            boltCount,
            boltHoleDiameter,
            raisedFaceDiameter,
            raisedFaceHeight,
            hubDiameter,
            hubHeight,
            ...(neckDiameter !== undefined ? { neckDiameter } : {}),
          },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'lobed-knob': {
      const outerDiameter = dim(f.outerDiameter as CadPartDim, 'outerDiameter', true);
      const gripHeight = dim(f.gripHeight as CadPartDim, 'gripHeight', true);
      const lobeCount = f.lobeCount === undefined ? 5 : Number(f.lobeCount);
      if (!Number.isInteger(lobeCount)) fail('PARAMETER', 'lobed-knob lobeCount must be an integer');
      const scallopRadius = f.scallopRadius === undefined ? outerDiameter * 0.17 : dim(f.scallopRadius as CadPartDim, 'scallopRadius', true);
      const scallopDepth = f.scallopDepth === undefined ? outerDiameter * 0.12 : dim(f.scallopDepth as CadPartDim, 'scallopDepth', true);
      const hubDiameter = f.hubDiameter === undefined ? outerDiameter * 0.45 : dim(f.hubDiameter as CadPartDim, 'hubDiameter');
      const hubHeight = f.hubHeight === undefined ? 10 : dim(f.hubHeight as CadPartDim, 'hubHeight');
      const boreDiameter = f.boreDiameter === undefined ? 6.4 : dim(f.boreDiameter as CadPartDim, 'boreDiameter');
      const boreDepth = f.boreDepth === undefined ? 0 : dim(f.boreDepth as CadPartDim, 'boreDepth');
      const pocketSide = (f.pocketSide ?? 'top') as KnobPocketSide;
      if (pocketSide !== 'top' && pocketSide !== 'bottom' && pocketSide !== 'none') {
        fail('PARAMETER', `lobed-knob pocketSide must be top, bottom, or none (got ${String(pocketSide)})`);
      }
      const hexAcrossFlats = f.hexAcrossFlats === undefined ? 10.2 : dim(f.hexAcrossFlats as CadPartDim, 'hexAcrossFlats');
      const hexDepth = f.hexDepth === undefined ? 5.5 : dim(f.hexDepth as CadPartDim, 'hexDepth');
      const topChamfer = f.topChamfer === undefined ? 1.5 : dim(f.topChamfer as CadPartDim, 'topChamfer');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'lobed-knob rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildLobedKnob(
          {
            outerDiameter,
            gripHeight,
            lobeCount,
            scallopRadius,
            scallopDepth,
            hubDiameter,
            hubHeight,
            boreDiameter,
            boreDepth,
            pocketSide,
            hexAcrossFlats,
            hexDepth,
            topChamfer,
          },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'ratchet-wheel': {
      const outerDiameter = dim(f.outerDiameter as CadPartDim, 'outerDiameter', true);
      const toothCount = f.toothCount === undefined ? 16 : Number(f.toothCount);
      if (!Number.isInteger(toothCount)) fail('PARAMETER', 'ratchet-wheel toothCount must be an integer');
      const toothDepth = dim(f.toothDepth as CadPartDim, 'toothDepth', true);
      const thickness = dim(f.thickness as CadPartDim, 'thickness', true);
      const tipLand = f.tipLand === undefined ? 0.8 : dim(f.tipLand as CadPartDim, 'tipLand');
      const rakeAngle = f.rakeAngle === undefined ? 10 : Number(f.rakeAngle);
      if (!Number.isFinite(rakeAngle)) fail('PARAMETER', 'ratchet-wheel rakeAngle must be a finite number');
      const hand = (f.hand ?? 'ccw') as RatchetHand;
      if (hand !== 'ccw' && hand !== 'cw') fail('PARAMETER', `ratchet-wheel hand must be ccw or cw (got ${String(hand)})`);
      const hubDiameter = f.hubDiameter === undefined ? outerDiameter * 0.42 : dim(f.hubDiameter as CadPartDim, 'hubDiameter');
      const hubHeight = f.hubHeight === undefined ? 8 : dim(f.hubHeight as CadPartDim, 'hubHeight');
      const boreDiameter = f.boreDiameter === undefined ? 12 : dim(f.boreDiameter as CadPartDim, 'boreDiameter');
      const keywayWidth = f.keywayWidth === undefined ? 4 : dim(f.keywayWidth as CadPartDim, 'keywayWidth');
      const keywayDepth = f.keywayDepth === undefined ? 1.8 : dim(f.keywayDepth as CadPartDim, 'keywayDepth');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'ratchet-wheel rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildRatchetWheel(
          {
            outerDiameter,
            toothCount,
            toothDepth,
            thickness,
            tipLand,
            rakeAngle,
            hand,
            hubDiameter,
            hubHeight,
            boreDiameter,
            keywayWidth,
            keywayDepth,
          },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'geneva-wheel': {
      const slotCount = Number(f.slotCount);
      if (!Number.isInteger(slotCount)) fail('PARAMETER', 'geneva-wheel slotCount must be an integer');
      const centerDistance = dim(f.centerDistance as CadPartDim, 'centerDistance', true);
      const pinDiameter = dim(f.pinDiameter as CadPartDim, 'pinDiameter', true);
      const slotClearance = f.slotClearance === undefined ? 0.2 : dim(f.slotClearance as CadPartDim, 'slotClearance');
      const thickness = dim(f.thickness as CadPartDim, 'thickness', true);
      const lockingRadius = f.lockingRadius === undefined ? undefined : dim(f.lockingRadius as CadPartDim, 'lockingRadius');
      const hubHeight = f.hubHeight === undefined ? 0 : dim(f.hubHeight as CadPartDim, 'hubHeight');
      const hubDiameter = f.hubDiameter === undefined ? (hubHeight > 0 ? 22 : 0) : dim(f.hubDiameter as CadPartDim, 'hubDiameter', hubHeight > 0);
      const boreDiameter = f.boreDiameter === undefined ? 0 : dim(f.boreDiameter as CadPartDim, 'boreDiameter');
      const keywayWidth = f.keywayWidth === undefined ? 0 : dim(f.keywayWidth as CadPartDim, 'keywayWidth');
      const keywayDepth = f.keywayDepth === undefined ? 0 : dim(f.keywayDepth as CadPartDim, 'keywayDepth');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'geneva-wheel rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildGenevaWheel(
          {
            slotCount,
            centerDistance,
            pinDiameter,
            slotClearance,
            thickness,
            ...(lockingRadius !== undefined && lockingRadius > 0 ? { lockingRadius } : {}),
            hubDiameter,
            hubHeight,
            boreDiameter,
            keywayWidth,
            keywayDepth,
          },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'handwheel': {
      const outerDiameter = dim(f.outerDiameter as CadPartDim, 'outerDiameter', true);
      const rimDiameter = f.rimDiameter === undefined ? 14 : dim(f.rimDiameter as CadPartDim, 'rimDiameter', true);
      const spokeCount = f.spokeCount === undefined ? 3 : Number(f.spokeCount);
      if (!Number.isInteger(spokeCount)) fail('PARAMETER', 'handwheel spokeCount must be an integer');
      const hubDiameter = f.hubDiameter === undefined ? 28 : dim(f.hubDiameter as CadPartDim, 'hubDiameter', true);
      const hubHeight = f.hubHeight === undefined ? 24 : dim(f.hubHeight as CadPartDim, 'hubHeight', true);
      const spokeWidth = f.spokeWidth === undefined ? Math.min(10, Math.max(4, hubDiameter - 2)) : dim(f.spokeWidth as CadPartDim, 'spokeWidth', true);
      const spokeThickness = f.spokeThickness === undefined
        ? Math.min(8, Number((rimDiameter * 0.65).toFixed(4)), Number((hubHeight - 1.5).toFixed(4)))
        : dim(f.spokeThickness as CadPartDim, 'spokeThickness', true);
      const boreDiameter = f.boreDiameter === undefined ? 12 : dim(f.boreDiameter as CadPartDim, 'boreDiameter');
      const keywayWidth = f.keywayWidth === undefined ? 0 : dim(f.keywayWidth as CadPartDim, 'keywayWidth');
      const keywayDepth = f.keywayDepth === undefined ? 0 : dim(f.keywayDepth as CadPartDim, 'keywayDepth');
      const handleHeight = f.handleHeight === undefined ? 36 : dim(f.handleHeight as CadPartDim, 'handleHeight');
      const handleDiameter = f.handleDiameter === undefined ? 14 : dim(f.handleDiameter as CadPartDim, 'handleDiameter', handleHeight > 0);
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'handwheel rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildHandwheel(
          {
            outerDiameter,
            rimDiameter,
            spokeCount,
            spokeWidth,
            spokeThickness,
            hubDiameter,
            hubHeight,
            boreDiameter,
            keywayWidth,
            keywayDepth,
            handleHeight,
            handleDiameter,
          },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'eye-bolt': {
      const style = (f.style ?? 'bolt') as EyeBoltStyle;
      if (style !== 'bolt' && style !== 'nut') fail('PARAMETER', `eye-bolt style must be bolt or nut (got ${String(style)})`);
      const eyeInnerDiameter = dim(f.eyeInnerDiameter as CadPartDim, 'eyeInnerDiameter', true);
      const ringDiameter = dim(f.ringDiameter as CadPartDim, 'ringDiameter', true);
      const shoulderDiameter = dim(f.shoulderDiameter as CadPartDim, 'shoulderDiameter', true);
      const shoulderHeight = dim(f.shoulderHeight as CadPartDim, 'shoulderHeight', true);
      const shankDiameter = f.shankDiameter === undefined ? 12 : dim(f.shankDiameter as CadPartDim, 'shankDiameter', style === 'bolt');
      const shankLength = f.shankLength === undefined ? 22 : dim(f.shankLength as CadPartDim, 'shankLength', style === 'bolt');
      const boreDiameter = f.boreDiameter === undefined ? 10 : dim(f.boreDiameter as CadPartDim, 'boreDiameter', style === 'nut');
      const boreDepth = f.boreDepth === undefined ? Math.max(4, shoulderHeight * 0.85) : dim(f.boreDepth as CadPartDim, 'boreDepth', style === 'nut');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'eye-bolt rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildEyeBolt(
          { style, eyeInnerDiameter, ringDiameter, shoulderDiameter, shoulderHeight, shankDiameter, shankLength, boreDiameter, boreDepth },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }    case 'shaft-collar': {
      const style = (f.style ?? 'split-clamp') as ShaftCollarStyle;
      if (style !== 'set-screw' && style !== 'split-clamp') fail('PARAMETER', `shaft-collar style must be set-screw or split-clamp (got ${String(style)})`);
      const boreDiameter = dim(f.boreDiameter as CadPartDim, 'boreDiameter', true);
      const outerDiameter = dim(f.outerDiameter as CadPartDim, 'outerDiameter', true);
      const width = dim(f.width as CadPartDim, 'width', true);
      const chamfer = f.chamfer === undefined ? 1.0 : dim(f.chamfer as CadPartDim, 'chamfer');
      const screwDiameter = f.screwDiameter === undefined ? 4.5 : dim(f.screwDiameter as CadPartDim, 'screwDiameter', true);
      const screwCount = f.screwCount === undefined ? 1 : Number(f.screwCount);
      if (!Number.isInteger(screwCount)) fail('PARAMETER', 'shaft-collar screwCount must be an integer');
      const slitWidth = f.slitWidth === undefined ? 2.0 : dim(f.slitWidth as CadPartDim, 'slitWidth', style === 'split-clamp');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'shaft-collar rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildShaftCollar(
          { style, boreDiameter, outerDiameter, width, chamfer, screwDiameter, screwCount, slitWidth },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'bellcrank': {
      const armAngle = f.armAngle === undefined ? 90 : Number(f.armAngle);
      if (!Number.isFinite(armAngle)) fail('PARAMETER', 'bellcrank armAngle must be a finite number');
      const arm1Length = dim(f.arm1Length as CadPartDim, 'arm1Length', true);
      const arm2Length = dim(f.arm2Length as CadPartDim, 'arm2Length', true);
      const thickness = dim(f.thickness as CadPartDim, 'thickness', true);
      const pivotOuterDiameter = f.pivotOuterDiameter === undefined ? 24 : dim(f.pivotOuterDiameter as CadPartDim, 'pivotOuterDiameter', true);
      const pivotBoreDiameter = f.pivotBoreDiameter === undefined ? 10 : dim(f.pivotBoreDiameter as CadPartDim, 'pivotBoreDiameter');
      const endOuterDiameter = f.endOuterDiameter === undefined ? 16 : dim(f.endOuterDiameter as CadPartDim, 'endOuterDiameter', true);
      const endBoreDiameter = f.endBoreDiameter === undefined ? 6 : dim(f.endBoreDiameter as CadPartDim, 'endBoreDiameter');
      const hubHeight = f.hubHeight === undefined ? 6 : dim(f.hubHeight as CadPartDim, 'hubHeight');
      const slotLength = f.slotLength === undefined ? 0 : dim(f.slotLength as CadPartDim, 'slotLength');
      const slotWidth = f.slotWidth === undefined ? 6 : dim(f.slotWidth as CadPartDim, 'slotWidth', slotLength > 0);
      const keywayWidth = f.keywayWidth === undefined ? 0 : dim(f.keywayWidth as CadPartDim, 'keywayWidth');
      const keywayDepth = f.keywayDepth === undefined ? 0 : dim(f.keywayDepth as CadPartDim, 'keywayDepth');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'bellcrank rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildBellcrank(
          {
            armAngle,
            arm1Length,
            arm2Length,
            thickness,
            pivotOuterDiameter,
            pivotBoreDiameter,
            endOuterDiameter,
            endBoreDiameter,
            hubHeight,
            slotLength,
            slotWidth,
            keywayWidth,
            keywayDepth,
          },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 't-slot-nut': {
      const style = (f.style ?? 'din-508') as TSlotNutStyle;
      if (style !== 'din-508' && style !== 'extrusion') {
        fail('PARAMETER', `t-slot-nut style must be din-508 or extrusion (got ${String(style)})`);
      }
      const flangeWidth = dim(f.flangeWidth as CadPartDim, 'flangeWidth', true);
      const flangeThickness = dim(f.flangeThickness as CadPartDim, 'flangeThickness', true);
      const neckWidth = dim(f.neckWidth as CadPartDim, 'neckWidth', true);
      const neckHeight = dim(f.neckHeight as CadPartDim, 'neckHeight', true);
      const length = dim(f.length as CadPartDim, 'length', true);
      const boreDiameter = f.boreDiameter === undefined ? 8.5 : dim(f.boreDiameter as CadPartDim, 'boreDiameter');
      const boreDepth = f.boreDepth === undefined ? 0 : dim(f.boreDepth as CadPartDim, 'boreDepth');
      const neckBevel = f.neckBevel === undefined ? 1.2 : dim(f.neckBevel as CadPartDim, 'neckBevel');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 't-slot-nut rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildTSlotNut(
          { style, flangeWidth, flangeThickness, neckWidth, neckHeight, length, boreDiameter, boreDepth, neckBevel },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'clevis-fork': {
      const forkLength = dim(f.forkLength as CadPartDim, 'forkLength', true);
      const forkWidth = dim(f.forkWidth as CadPartDim, 'forkWidth', true);
      const forkHeight = dim(f.forkHeight as CadPartDim, 'forkHeight', true);
      const slotWidth = dim(f.slotWidth as CadPartDim, 'slotWidth', true);
      const slotDepth = dim(f.slotDepth as CadPartDim, 'slotDepth', true);
      const pinBoreDiameter = f.pinBoreDiameter === undefined ? 10 : dim(f.pinBoreDiameter as CadPartDim, 'pinBoreDiameter');
      const shankDiameter = f.shankDiameter === undefined ? 18 : dim(f.shankDiameter as CadPartDim, 'shankDiameter', true);
      const shankLength = f.shankLength === undefined ? 16 : dim(f.shankLength as CadPartDim, 'shankLength');
      const rodBoreDiameter = f.rodBoreDiameter === undefined ? 10 : dim(f.rodBoreDiameter as CadPartDim, 'rodBoreDiameter');
      const rodBoreDepth = f.rodBoreDepth === undefined ? 14 : dim(f.rodBoreDepth as CadPartDim, 'rodBoreDepth');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'clevis-fork rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildClevisFork(
          {
            forkLength,
            forkWidth,
            forkHeight,
            slotWidth,
            slotDepth,
            pinBoreDiameter,
            shankDiameter,
            shankLength,
            rodBoreDiameter,
            rodBoreDepth,
          },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'turnbuckle': {
      const style = (f.style ?? 'open-body') as TurnbuckleStyle;
      if (style !== 'open-body' && style !== 'hex-body') {
        fail('PARAMETER', `turnbuckle style must be open-body or hex-body (got ${String(style)})`);
      }
      const bodyLength = dim(f.bodyLength as CadPartDim, 'bodyLength', true);
      const bodyWidth = dim(f.bodyWidth as CadPartDim, 'bodyWidth', true);
      const bodyHeight = f.bodyHeight === undefined ? 14 : dim(f.bodyHeight as CadPartDim, 'bodyHeight', style === 'open-body');
      const windowLength = f.windowLength === undefined ? 44 : dim(f.windowLength as CadPartDim, 'windowLength', style === 'open-body');
      const windowWidth = f.windowWidth === undefined ? (style === 'hex-body' ? 6 : 14) : dim(f.windowWidth as CadPartDim, 'windowWidth');
      const bossDiameter = f.bossDiameter === undefined ? 18 : dim(f.bossDiameter as CadPartDim, 'bossDiameter', style === 'open-body');
      const bossLength = f.bossLength === undefined ? 16 : dim(f.bossLength as CadPartDim, 'bossLength');
      const boreDiameter = f.boreDiameter === undefined ? 10 : dim(f.boreDiameter as CadPartDim, 'boreDiameter');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'turnbuckle rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildTurnbuckle(
          { style, bodyLength, bodyWidth, bodyHeight, windowLength, windowWidth, bossDiameter, bossLength, boreDiameter },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'jaw-coupling': {
      const outerDiameter = dim(f.outerDiameter as CadPartDim, 'outerDiameter', true);
      const hubLength = dim(f.hubLength as CadPartDim, 'hubLength', true);
      const jawHeight = dim(f.jawHeight as CadPartDim, 'jawHeight', true);
      const jawCount = f.jawCount === undefined ? 3 : Number(f.jawCount);
      if (!Number.isInteger(jawCount)) fail('PARAMETER', 'jaw-coupling jawCount must be an integer');
      const jawInnerDiameter = f.jawInnerDiameter === undefined ? Math.round(outerDiameter * 0.55 * 10) / 10 : dim(f.jawInnerDiameter as CadPartDim, 'jawInnerDiameter', true);
      const jawFillRatio = f.jawFillRatio === undefined ? 0.44 : Number(f.jawFillRatio);
      const boreDiameter = f.boreDiameter === undefined ? 12 : dim(f.boreDiameter as CadPartDim, 'boreDiameter');
      const keywayWidth = f.keywayWidth === undefined ? 0 : dim(f.keywayWidth as CadPartDim, 'keywayWidth');
      const keywayDepth = f.keywayDepth === undefined ? 0 : dim(f.keywayDepth as CadPartDim, 'keywayDepth');
      const setScrewDiameter = f.setScrewDiameter === undefined ? 5 : dim(f.setScrewDiameter as CadPartDim, 'setScrewDiameter');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'jaw-coupling rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildJawCoupling(
          {
            outerDiameter,
            hubLength,
            jawHeight,
            jawCount,
            jawInnerDiameter,
            jawFillRatio,
            boreDiameter,
            keywayWidth,
            keywayDepth,
            setScrewDiameter,
          },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'pillow-block': {
      const boreDiameter = dim(f.boreDiameter as CadPartDim, 'boreDiameter', true);
      const housingOuterDiameter = dim(f.housingOuterDiameter as CadPartDim, 'housingOuterDiameter', true);
      const centerHeight = dim(f.centerHeight as CadPartDim, 'centerHeight', true);
      const housingWidth = dim(f.housingWidth as CadPartDim, 'housingWidth', true);
      const baseLength = dim(f.baseLength as CadPartDim, 'baseLength', true);
      const baseWidth = dim(f.baseWidth as CadPartDim, 'baseWidth', true);
      const baseThickness = dim(f.baseThickness as CadPartDim, 'baseThickness', true);
      const boltSpacing = f.boltSpacing === undefined ? 90 : dim(f.boltSpacing as CadPartDim, 'boltSpacing', true);
      const boltHoleDiameter = f.boltHoleDiameter === undefined ? 10 : dim(f.boltHoleDiameter as CadPartDim, 'boltHoleDiameter');
      const boltSlotLength = f.boltSlotLength === undefined ? 6 : dim(f.boltSlotLength as CadPartDim, 'boltSlotLength');
      const greaseBossHeight = f.greaseBossHeight === undefined ? 5 : dim(f.greaseBossHeight as CadPartDim, 'greaseBossHeight');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'pillow-block rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildPillowBlock(
          {
            boreDiameter,
            housingOuterDiameter,
            centerHeight,
            housingWidth,
            baseLength,
            baseWidth,
            baseThickness,
            boltSpacing,
            boltHoleDiameter,
            boltSlotLength,
            greaseBossHeight,
          },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'wing-nut': {
      const hubDiameter = dim(f.hubDiameter as CadPartDim, 'hubDiameter', true);
      const hubHeight = dim(f.hubHeight as CadPartDim, 'hubHeight', true);
      const boreDiameter = f.boreDiameter === undefined
        ? Math.min(8, Number(Math.max(0, Math.min(hubDiameter * 0.5, hubDiameter - 2.4)).toFixed(4)))
        : dim(f.boreDiameter as CadPartDim, 'boreDiameter');
      const boreDepth = f.boreDepth === undefined ? 0 : dim(f.boreDepth as CadPartDim, 'boreDepth');
      const flangeDiameter = f.flangeDiameter === undefined
        ? Math.min(22, Number((hubDiameter * 1.25).toFixed(4)))
        : dim(f.flangeDiameter as CadPartDim, 'flangeDiameter');
      const flangeHeight = f.flangeHeight === undefined
        ? Math.min(2.5, Number(Math.max(0, Math.min(hubHeight * 0.18, hubHeight - 2.0)).toFixed(4)))
        : dim(f.flangeHeight as CadPartDim, 'flangeHeight');
      const wingSpan = dim(f.wingSpan as CadPartDim, 'wingSpan', true);
      const wingHeight = dim(f.wingHeight as CadPartDim, 'wingHeight', true);
      const wingThickness = dim(f.wingThickness as CadPartDim, 'wingThickness', true);
      const autoMaxTipR = Math.min((wingSpan / 2 - (hubDiameter / 2) * 0.6) * 0.65, wingHeight * 0.45);
      const wingTipRadius = f.wingTipRadius === undefined
        ? Number(Math.max(1.5, Math.min(6.5, autoMaxTipR * 0.92)).toFixed(4))
        : dim(f.wingTipRadius as CadPartDim, 'wingTipRadius', true);
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'wing-nut rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildWingNut(
          {
            boreDiameter,
            boreDepth,
            hubDiameter,
            hubHeight,
            flangeDiameter,
            flangeHeight,
            wingSpan,
            wingHeight,
            wingThickness,
            wingTipRadius,
          },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
    case 'rod-end': {
      const shankStyle = (f.shankStyle ?? 'male') as RodEndShankStyle;
      const boreDiameter = dim(f.boreDiameter as CadPartDim, 'boreDiameter', true);
      const ballWidth = dim(f.ballWidth as CadPartDim, 'ballWidth', true);
      const headDiameter = dim(f.headDiameter as CadPartDim, 'headDiameter', true);
      const headThickness = dim(f.headThickness as CadPartDim, 'headThickness', true);
      const centerToEnd = dim(f.centerToEnd as CadPartDim, 'centerToEnd', true);
      const shankDiameter = dim(f.shankDiameter as CadPartDim, 'shankDiameter', true);
      const shankBoreDiameter = f.shankBoreDiameter === undefined ? 8 : dim(f.shankBoreDiameter as CadPartDim, 'shankBoreDiameter');
      const shankBoreDepth = f.shankBoreDepth === undefined ? 16 : dim(f.shankBoreDepth as CadPartDim, 'shankBoreDepth');
      const wrenchFlat = f.wrenchFlat === undefined ? (shankStyle === 'male' ? 12 : 0) : dim(f.wrenchFlat as CadPartDim, 'wrenchFlat');
      const c = f.center === undefined ? [0, 0] as XY : xy(f.center as CadPartPoint2, 'center');
      const z0 = f.from === undefined ? 0 : dim(f.from as CadPartDim, 'from');
      const rotDeg = f.rotation === undefined ? 0 : Number(f.rotation);
      if (!Number.isFinite(rotDeg)) fail('PARAMETER', 'rod-end rotation must be a finite number');
      const turn = (rotDeg * Math.PI) / 180;
      return () => {
        const raw = buildRodEnd(
          {
            shankStyle,
            boreDiameter,
            ballWidth,
            headDiameter,
            headThickness,
            centerToEnd,
            shankDiameter,
            shankBoreDiameter,
            shankBoreDepth,
            wrenchFlat,
          },
          at,
          fail,
        );
        const cs = Math.cos(turn), sn = Math.sin(turn);
        const brep = turn || c[0] || c[1] || z0
          ? transformBrep(raw, { matrix: [cs, -sn, 0, sn, cs, 0, 0, 0, 1], offset: [c[0], c[1], z0] })
          : raw;
        return { kind: 'solid', parts: [{ solid: { kind: 'brep', brep } }] };
      };
    }
  }
  throw new Error(`machineOperation: ${f.kind} is not one of its features`);
}

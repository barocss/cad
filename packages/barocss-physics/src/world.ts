import type { PhysicsModel, WorldOptions, PhysicsWorld, PhysicsState, Identity, QueryResult } from './types.js';
import { PhysicsError } from './types.js';
import type { FailureDetails } from './types.js';
import { admitModel } from './model-admission.js';
import { copyData, digest } from './identity.js';
import { recordingWorlds } from './recording-owner.js';
import type { RecordingOwner } from './recording-owner.js';
import { providerManifest } from './provider-manifest.generated.js';
import type { Body, PhysicsCcdHit, PhysicsContact, PhysicsEvent, PhysicsJointState, PhysicsPairStats,  PhysicsRayHit, Vec3 } from './internal-types.js';
import { MAX_STEPS, MAX_STEP_DISPLACEMENT_M, SOLVER_PASSES } from './limits.js';
import { error, parseCommands, copyBody, queryRecord, queryVector, queryNumber, includeSensors } from './validation.js';
import { add, cross, dot, sub, inverseInertia, advanceOrientation } from './math.js';
import { projectJoint } from './joints.js';
import { driveDynamicHingeMotor, driveHingeMotor } from './joint-motor.js';
import { admitDynamicHingeCommands, admitDynamicHingeScene } from './dynamic-hinge-joint.js';
import { detect, solve, validateResult, sphereOverlaps, rayDistance } from './collision.js';
import { boxFaceManifold } from './contact-manifold.js';
import { correctPersistentPair, solvePersistentPoint, warmStartPoint } from './persistent-box-contact.js';
import type { PointImpulse } from './persistent-box-contact.js';
import { admitCcd, sweepSphere } from './ccd.js';
import { sweepSpherePair } from './ccd-pair.js';
import { axisAlignedBox, rejectAngularBoxCommand, sweepDynamicBox } from './ccd-box.js';
import { writeBodyBounds } from './broadphase.js';
import { dormantPair, filterAllowsPair, wakeOnContact } from './scene-profile.js';
import { updateSleeping, wakeForActions } from './sleep.js';
import { admitDisjointHingeCommands, driveDisjointHingeMotors, applyDisjointHingePostContact } from './disjoint-hinge/stage.js';
import { initializeCloth, prepareCloth } from './domain/cloth.js';
import { initializeFluid, prepareFluid } from './domain/fluid.js';
import type { ClothCandidate, ClothDefinition, ClothOutput, FluidCandidate, FluidDefinition, FluidOutput } from './domain/types.js';
import { CLOTH_MAX_STEPS } from './cloth/profile.js';
import { FLUID_MAX_STEPS } from './fluid/constants.js';
import { validateRotationResult } from './rotation-validation.js';
import { prepareFreeRotation } from './rigid-free-rotation.js';
import { prepareForcedRotation } from './rigid-forced-rotation.js';
import { prepareStackStep } from './stack/prepare-step.js';
import { STATIONARY_MAX_STEPS, admitStationaryCommands } from './stack/stationary-profile.js';
import { prepareStationaryOutput } from './stack/public-output.js';
import { ContactPairAccumulator, type CompletedContactPair } from './contact-contribution.js';
import { prepareFrictionlessIsland } from './stack/frictionless-island.js';

function publicState(bodies: Body[], contacts: PhysicsContact[], events: PhysicsEvent[],
  joints: PhysicsJointState[], ccdHits: PhysicsCcdHit[], pairStats: PhysicsPairStats,
  stepIndex: number, dt: number, identity: Identity, colliderIds: Map<string, string>): PhysicsState {
  const outBodies = new Array<PhysicsState['bodies'][number]>(bodies.length);
  for (let i = 0; i < bodies.length; i++) {
    const body = bodies[i], p = body.positionM, q = body.orientation, v = body.velocityMps, w = body.angularVelocityRadps;
    outBodies[i] = {
      id: body.id, kind: body.kind,
      positionM: [p[0], p[1], p[2]],
      orientationXYZW: [q[0], q[1], q[2], q[3]],
      velocityMps: [v[0], v[1], v[2]],
      angularVelocityRadps: [w[0], w[1], w[2]],
      sleeping: body.sleeping ?? false,
    };
  }
  const outContacts = new Array<PhysicsState['contacts'][number]>(contacts.length);
  for (let i = 0; i < contacts.length; i++) {
    const c = contacts[i], n = c.normalAtoB, pt = c.pointM, t = c.tangentImpulseNs;
    outContacts[i] = {
      colliderAId: colliderIds.get(c.aId)!, colliderBId: colliderIds.get(c.bId)!,
      bodyAId: c.aId, bodyBId: c.bId,
      normalAtoB: [n[0], n[1], n[2]], pointM: [pt[0], pt[1], pt[2]],
      penetrationM: c.penetrationM, normalImpulseNs: c.impulseNs,
      tangentImpulseOnBNs: [t[0], t[1], t[2]],
    };
  }
  const outEvents = new Array<PhysicsState['events'][number]>(events.length);
  for (let i = 0; i < events.length; i++) {
    const ev = events[i];
    outEvents[i] = { colliderAId: colliderIds.get(ev.aId)!, colliderBId: colliderIds.get(ev.bId)!, kind: ev.kind, phase: ev.phase };
  }
  const outJoints = new Array<PhysicsState['joints'][number]>(joints.length);
  for (let i = 0; i < joints.length; i++) {
    const j = joints[i], l = j.linearImpulseNs, a = j.angularImpulseNms;
    outJoints[i] = {
      id: j.id, bodyAId: j.aId, bodyBId: j.bId,
      linearImpulseOnBNs: [l[0], l[1], l[2]], angularImpulseOnBNms: [a[0], a[1], a[2]],
      angleRad: j.angleRad ?? null, motorImpulseNms: j.motorImpulseNms ?? null,
    };
  }
  const outCcd = new Array<PhysicsState['ccdHits'][number]>(ccdHits.length);
  for (let i = 0; i < ccdHits.length; i++) {
    const h = ccdHits[i], n = h.normalFixtureToBody;
    outCcd[i] = { bodyId: h.bodyId, colliderId: colliderIds.get(h.fixtureId)!, toiFraction: h.toiFraction, normalFixtureToBody: [n[0], n[1], n[2]] };
  }
  return {
    identity: { ...identity }, stepIndex, timeSeconds: stepIndex * dt,
    bodies: outBodies, contacts: outContacts, events: outEvents, joints: outJoints, ccdHits: outCcd,
    cloths: [], fluids: [], pairStats: { eligiblePairs: pairStats.eligiblePairs, candidatePairs: pairStats.candidatePairs, aabbTests: pairStats.aabbTests },
  };
}

type DomainRuntime =
  | { readonly kind: 'cloth'; readonly definition: ClothDefinition; readonly accepted: ClothCandidate }
  | { readonly kind: 'fluid'; readonly definition: FluidDefinition; readonly accepted: FluidCandidate };

/** Copies all externally visible data before the shared World commit. */
function publicDomainState(runtime: DomainRuntime, model: PhysicsModel, identity: Identity,
  stepIndex: number, dt: number, prepared?: ClothOutput | FluidOutput): PhysicsState {
  const bodies = model.bodies.map((body): PhysicsState['bodies'][number] => ({
    id: body.id, kind: body.kind, positionM: [...body.initial.positionM],
    orientationXYZW: [...body.initial.orientationXYZW], velocityMps: [0, 0, 0],
    angularVelocityRadps: [0, 0, 0], sleeping: false,
  }));
  const state: PhysicsState = {
    identity: { ...identity }, stepIndex, timeSeconds: stepIndex * dt, bodies,
    joints: [], contacts: [], events: [], ccdHits: [], cloths: [], fluids: [],
    pairStats: { eligiblePairs: 0, candidatePairs: 0, aabbTests: 0 },
  };
  if (runtime.kind === 'cloth') {
    const output: ClothOutput = prepared as ClothOutput | undefined ?? {
      id: runtime.definition.cloth.id, positionsM: runtime.accepted.positions.slice(),
      velocitiesMps: runtime.accepted.velocities.slice(), diagnostics: { ...runtime.accepted.diagnostics },
    };
    return { ...state, cloths: [output] };
  }
  const output: FluidOutput = prepared as FluidOutput | undefined ?? {
    id: runtime.definition.fluid.id, positionsM: runtime.accepted.positions.slice(),
    velocitiesMps: runtime.accepted.velocities.slice(), diagnostics: { ...runtime.accepted.diagnostics },
  };
  return { ...state, fluids: [output] };
}

export function createPhysicsWorld(model: PhysicsModel, options: WorldOptions): PhysicsWorld {
  const admitted = admitModel(model, options);
  const islandMode = admitted.options.profile === 'rigid-persistent-box-v1' &&
    admitted.joints.length === 0 && admitted.bodies.some(body => body.kind === 'dynamic') &&
    admitted.bodies.every(body => (body.kind === 'dynamic' || body.kind === 'static') &&
      body.shape.kind === 'box' && !body.sleeping && !body.sensor && !body.ccd &&
      !body.collisionFilter && body.restitution === 0 && body.frictionStatic === 0 && body.frictionDynamic === 0);
  if (islandMode && admitted.options.broadPhase !== 'direct') {
    error('INVALID_CONFIG', 'frictionless island requires direct broadPhase');
  }
  const dt = admitted.options.fixedStepSeconds;
  const domainKind = admitted.domain?.kind ?? null;
  const domainId = admitted.domain?.data.id ?? null;
  const stationaryMode = admitted.stationary;
  const stepLimit = stationaryMode ? STATIONARY_MAX_STEPS : domainKind === 'cloth' ? CLOTH_MAX_STEPS : domainKind === 'fluid' ? FLUID_MAX_STEPS : MAX_STEPS;
  // Only this clearable holder owns runtime definitions and accepted domain buffers.
  let domainState: DomainRuntime | null = null;
  if (admitted.domain?.kind === 'cloth') {
    const initialized = initializeCloth(admitted.domain.data, admitted.domain.staticData);
    domainState = { kind: 'cloth', definition: initialized.definition, accepted: initialized.initial };
  } else if (admitted.domain?.kind === 'fluid') {
    const initialized = initializeFluid(admitted.domain.data, admitted.domain.staticData);
    domainState = { kind: 'fluid', definition: initialized.definition, accepted: initialized.initial };
  }
  const gravity = [...admitted.model.gravityMps2] as Vec3;
  const useAabb = admitted.options.broadPhase === 'aabb';
  const usePersistentBox = admitted.options.profile === 'rigid-persistent-box-v1';
  const largeMode = admitted.options.profile === 'rigid-large-v1';
  let bodies = admitted.bodies;
  let joints = admitted.joints;
  let disjointHinges = admitted.disjointHinges;
  let modelCopy: PhysicsModel | null = admitted.model;
  let optionsCopy: WorldOptions | null = admitted.options;
  const colliderIds = new Map(admitted.model.colliders.map((collider) => [collider.bodyId, collider.id]));
  const identity: Identity = { modelRevision: admitted.model.revision,
    modelDigest: digest(admitted.model), configurationDigest: digest(admitted.options),
    providerDigest: digest(providerManifest), profile: admitted.options.profile,
    frameId: admitted.model.frame.id, fixedStepSeconds: dt };
  let dynamicHinge = joints.find((joint) => joint.kind === 'hinge' &&
    bodies[joint.aIndex].kind === 'dynamic');
  if (dynamicHinge && !disjointHinges) admitDynamicHingeScene(dynamicHinge, bodies, gravity);
  let ccd = domainKind ? { kind: 'none' as const } : admitCcd(bodies, joints.length, gravity);
  if (ccd.kind === 'box-pair' && usePersistentBox) {
    error('INVALID_CONFIG', 'box CCD excludes persistent-box-v1');
  }
  const disabledPairs = new Set(joints.map((joint) =>
    [bodies[joint.aIndex].id, bodies[joint.bIndex].id].sort().join('\u0000')));
  const pairs: Array<[number, number]> = [];
  for (let a = 0; a < bodies.length; a++) for (let b = a + 1; b < bodies.length; b++) {
    if ((bodies[a].inverseMass !== 0 || bodies[b].inverseMass !== 0) &&
      (!largeMode || filterAllowsPair(bodies[a], bodies[b]))) {
      if (disabledPairs.has([bodies[a].id, bodies[b].id].sort().join('\u0000'))) continue;
      pairs.push(bodies[a].id < bodies[b].id ? [a, b] : [b, a]);
    }
  }
  pairs.sort((left, right) => bodies[left[0]].id < bodies[right[0]].id ? -1 :
    bodies[left[0]].id > bodies[right[0]].id ? 1 :
      bodies[left[1]].id < bodies[right[1]].id ? -1 : 1);
  const pairFlat = new Int32Array(pairs.length * 2);
  for (let i = 0; i < pairs.length; i++) { pairFlat[i * 2] = pairs[i][0]; pairFlat[i * 2 + 1] = pairs[i][1]; }
  const boundsFlat = useAabb ? new Float64Array(bodies.length * 6) : null;
  let contacts: PhysicsContact[] = [];
  let events: PhysicsEvent[] = [];
  let ccdHits: PhysicsCcdHit[] = [];
  let pairStats: PhysicsPairStats = { eligiblePairs: 0, candidatePairs: 0, aabbTests: 0 };
  let jointStates: PhysicsJointState[] = joints.map((joint) => ({ id: joint.id, kind: joint.kind,
    aId: bodies[joint.aIndex].id, bId: bodies[joint.bIndex].id,
    linearImpulseNs: [0, 0, 0], angularImpulseNms: [0, 0, 0],
    ...(joint.kind === 'hinge' ? { angleRad: 0 } : {}),
    ...(joint.motor ? { motorImpulseNms: 0 } : {}) }));
  let activePairs = new Map<string, Omit<PhysicsEvent, 'phase'>>();
  let persistentPoints = new Map<string, PointImpulse>();
  let sleepFrames = bodies.map(() => 0);
  let stepIndex = 0;
  let disposed = false;
  let owner: RecordingOwner | null = null;
  let advancingOwner: RecordingOwner | null = null;
  const ensureActive = () => { if (disposed) error('DISPOSED', 'world is disposed'); };
  const world: PhysicsWorld = {
    getModel() { ensureActive(); return copyData(modelCopy!); },
    getState() {
      ensureActive();
      return domainState ? publicDomainState(domainState, modelCopy!, identity, stepIndex, dt)
        : publicState(bodies, contacts, events, jointStates, ccdHits, pairStats, stepIndex, dt, identity, colliderIds);
    },
    step(commands = []) {
      ensureActive();
      if (owner !== advancingOwner) error('WORLD_OWNED', 'World has an exclusive recorder');
      if (stepIndex >= stepLimit) error('WORLD_LIMIT', 'world step limit reached');
      if (owner && (owner.recording!.frames.length >= 512 ||
        (Array.isArray(commands) && owner.commandCount + commands.length > 4096))) {
        error('WORLD_LIMIT', 'recording frame or command limit reached');
      }
      let admittedCommands: typeof commands;
      try { admittedCommands = copyData(commands); }
      catch (failure) {
        if (failure instanceof PhysicsError && failure.code === 'INVALID_CONFIG') error('INVALID_COMMAND', failure.message);
        throw failure;
      }
      if (owner && Array.isArray(admittedCommands) && owner.commandCount + admittedCommands.length > 4096) {
        error('WORLD_LIMIT', 'recording command limit reached');
      }
      const actions = parseCommands(admittedCommands, bodies);
      if (stationaryMode) {
        admitStationaryCommands(admittedCommands);
        let phase: FailureDetails['phase'] = 'prepare-output';
        try {
          const preparedFrames = owner ? owner.prepareFrames(admittedCommands, stepIndex + 1) : null;
          phase = 'candidate';
          const prepared = prepareStackStep(bodies, dt, gravity);
          phase = 'prepare-output';
          const output = prepareStationaryOutput(prepared, activePairs);
          const next = prepared.candidateBodies;
          phase = 'validation';
          validateResult(next, output.contacts);
          phase = 'prepare-output';
          const nextJoints: PhysicsJointState[] = [], nextCcdHits: PhysicsCcdHit[] = [];
          const nextPersistentPoints = new Map<string, PointImpulse>(), nextSleepFrames = next.map(() => 0);
          const state = publicState(next, output.contacts, output.events, nextJoints, nextCcdHits,
            output.pairStats, stepIndex + 1, dt, identity, colliderIds);
          const preparedRecording = owner ? owner.prepare(preparedFrames!, state) : null;
          const preparedCommandCount = owner ? owner.commandCount + admittedCommands.length : 0;
          // Stationary shared commit: all candidate/output/log work finished; assignments only.
          bodies = next;
          contacts = output.contacts;
          events = output.events;
          jointStates = nextJoints;
          ccdHits = nextCcdHits;
          pairStats = output.pairStats;
          activePairs = output.activePairs;
          persistentPoints = nextPersistentPoints;
          sleepFrames = nextSleepFrames;
          stepIndex++;
          if (owner) { owner.recording = preparedRecording!; owner.commandCount = preparedCommandCount; }
          return state;
        } catch (failure) {
          if (!(failure instanceof PhysicsError)) throw failure;
          const enriched = new PhysicsError(failure.code, failure.message, {
            operation: owner ? 'record' : 'step', phase: failure.code === 'WORLD_LIMIT' ? 'budget' : phase,
            domain: 'rigid', entityIds: [...failure.details.entityIds], accepted: { stepIndex, timeSeconds: stepIndex * dt } });
          enriched.stack = failure.stack;
          throw enriched;
        }
      }
      if (domainState) {
        if (admittedCommands.length !== 0) error('INVALID_COMMAND', 'visual domain commands are unsupported');
        const preparedFrames = owner ? owner.prepareFrames(admittedCommands, stepIndex + 1) : null;
        let nextDomain: DomainRuntime;
        let output: ClothOutput | FluidOutput;
        if (domainState.kind === 'cloth') {
          const prepared = prepareCloth(domainState.definition, domainState.accepted);
          nextDomain = { kind: 'cloth', definition: domainState.definition, accepted: prepared.candidate };
          output = prepared.output;
        } else {
          const prepared = prepareFluid(domainState.definition, domainState.accepted);
          nextDomain = { kind: 'fluid', definition: domainState.definition, accepted: prepared.candidate };
          output = prepared.output;
        }
        const state = publicDomainState(nextDomain, modelCopy!, identity, stepIndex + 1, dt, output);
        const preparedRecording = owner ? owner.prepare(preparedFrames!, state) : null;
        const preparedCommandCount = owner ? owner.commandCount + admittedCommands.length : 0;
        // Shared domain commit: all allocations/callbacks above, assignments only below.
        domainState = nextDomain;
        stepIndex++;
        if (owner) { owner.recording = preparedRecording!; owner.commandCount = preparedCommandCount; }
        return state;
      }
      if (disjointHinges) admitDisjointHingeCommands(disjointHinges, bodies, actions, admittedCommands.length);
      else if (dynamicHinge) admitDynamicHingeCommands(dynamicHinge, bodies, actions);
      if (ccd.kind === 'box-pair') rejectAngularBoxCommand(actions.get(bodies[ccd.boxIndex].id));
      let preparationPhase: FailureDetails['phase'] = 'prepare-output';
      try {
      const preparedFrames = owner ? owner.prepareFrames(admittedCommands, stepIndex + 1) : null;
      preparationPhase = 'candidate';
      let next = bodies.map(copyBody);
      const motorImpulses = joints.map(() => 0);
      const nextSleepFrames = sleepFrames.slice();
      if (largeMode) wakeForActions(next, contacts, actions, nextSleepFrames);
      const hasActions = actions.size > 0;
      for (let i = 0; i < next.length; i++) {
        const body = next[i];
        if (body.kind !== 'dynamic' || (largeMode && body.sleeping)) continue;
        const angImpulse = hasActions ? actions.get(body.id)?.angularImpulseNms : undefined;
        if (angImpulse !== undefined) {
          body.angularVelocityRadps = add(body.angularVelocityRadps, inverseInertia(body, angImpulse));
        } else {
          const w = body.angularVelocityRadps;
          w[0] += 0; w[1] += 0; w[2] += 0;
        }
      }
      if (disjointHinges) driveDisjointHingeMotors(disjointHinges, next, jointStates, motorImpulses);
      else for (let index = 0; index < joints.length; index++) {
        const joint = joints[index];
        if (!joint.motor) continue;
        motorImpulses[index] = next[joint.aIndex].kind === 'dynamic'
          ? driveDynamicHingeMotor(joint, next[joint.aIndex], next[joint.bIndex],
            jointStates[index].angleRad!)
          : driveHingeMotor(joint, next[joint.bIndex], jointStates[index].angleRad!);
      }
      for (let bodyIndex = 0; bodyIndex < next.length; bodyIndex++) {
        const body = next[bodyIndex];
        const action = hasActions ? actions.get(body.id) : undefined;
        if (body.kind === 'kinematic') {
          const target = action?.positionM ?? body.positionM;
          const dx = target[0] - body.positionM[0], dy = target[1] - body.positionM[1], dz = target[2] - body.positionM[2];
          if (Math.hypot(dx, dy, dz) > MAX_STEP_DISPLACEMENT_M ||
            Math.abs(dx / dt) > 1000 || Math.abs(dy / dt) > 1000 || Math.abs(dz / dt) > 1000) {
            error('NUMERIC_LIMIT', `${body.id} exceeded kinematic movement limit`);
          }
          body.velocityMps = [dx / dt, dy / dt, dz / dt];
          body.positionM = [target[0], target[1], target[2]];
        } else if (body.kind === 'dynamic') {
          if (largeMode && body.sleeping) continue;
          const w = body.angularVelocityRadps;
          if (!Number.isFinite(w[0]) || Math.abs(w[0]) > 1000 ||
            !Number.isFinite(w[1]) || Math.abs(w[1]) > 1000 ||
            !Number.isFinite(w[2]) || Math.abs(w[2]) > 1000 ||
            Math.hypot(w[0], w[1], w[2]) * dt > 10) {
            error('NUMERIC_LIMIT', `${body.id} exceeded angular movement limit`);
          }
          const torque = action?.torqueNm;
          const preparedRotation = (torque !== undefined ? prepareForcedRotation(body, dt, torque) : null) ??
            prepareFreeRotation(body, dt) ?? {
              orientation: advanceOrientation(body.orientation, w, dt),
              angularVelocityRadps: [w[0], w[1], w[2]] as Vec3,
            };
          validateRotationResult(preparedRotation, dt);
          body.angularVelocityRadps = preparedRotation.angularVelocityRadps;
          body.orientation = preparedRotation.orientation;
          const v = body.velocityMps, p = body.positionM, invM = body.inverseMass;
          const imp = action?.impulseNs, frc = action?.forceN;
          if (imp === undefined && frc === undefined) {
            v[0] += gravity[0] * dt;
            v[1] += gravity[1] * dt;
            v[2] += gravity[2] * dt;
          } else {
            for (let i = 0; i < 3; i++) {
              v[i] += (imp?.[i] ?? 0) * invM;
              v[i] += (gravity[i] + (frc?.[i] ?? 0) * invM) * dt;
            }
          }
          if (Math.hypot(v[0], v[1], v[2]) * dt > MAX_STEP_DISPLACEMENT_M) {
            error('NUMERIC_LIMIT', `${body.id} exceeded step displacement limit`);
          }
          p[0] += v[0] * dt;
          p[1] += v[1] * dt;
          p[2] += v[2] * dt;
        }
      }
      const hit = ccd.kind === 'static-boxes'
        ? sweepSphere(bodies[ccd.sphereIndex], next[ccd.sphereIndex], ccd.fixtures)
        : ccd.kind === 'sphere-pair'
          ? sweepSpherePair(bodies[ccd.sphereIndex], next[ccd.sphereIndex],
            bodies[ccd.otherIndex], next[ccd.otherIndex])
          : ccd.kind === 'box-pair'
            ? sweepDynamicBox(bodies[ccd.boxIndex], next[ccd.boxIndex],
              next[ccd.fixtureIndex]) : null;
      const nextCcdHits = hit ? [hit] : [];
      const nextPairStats: PhysicsPairStats = { eligiblePairs: 0, candidatePairs: 0, aabbTests: 0 };
      const found = new Map<string, PhysicsContact>();
      const contactContributions = new ContactPairAccumulator();
      const nextPersistentPoints = new Map<string, PointImpulse>();
      const persistentNormalTargets = new Map<string, number>();
      const sensed = new Map<string, Omit<PhysicsEvent, 'phase'>>();
      const nextJoints = jointStates.map((joint, index) => ({ ...joint,
        linearImpulseNs: [0, 0, 0] as Vec3, angularImpulseNms: [0, 0, 0] as Vec3,
        ...(joint.motorImpulseNms === undefined ? {} :
          { motorImpulseNms: motorImpulses[index] }) }));
      let islandContributions: readonly CompletedContactPair[] = [];
      if (islandMode) {
        const prepared = prepareFrictionlessIsland(next, pairs, { jointCount: joints.length });
        next = prepared.candidateBodies;
        preparationPhase = 'prepare-output';
        nextPairStats.eligiblePairs = prepared.pairStats.eligiblePairs;
        nextPairStats.candidatePairs = prepared.pairStats.candidatePairs;
        nextPairStats.aabbTests = prepared.pairStats.aabbTests;
        for (const contact of prepared.contacts) found.set(`${contact.aId}\u0000${contact.bId}`, contact);
        islandContributions = prepared.pairContributions;
      } else {
      if (boundsFlat !== null) {
        for (let index = 0; index < next.length; index++) writeBodyBounds(next[index], boundsFlat, index * 6);
      }
      const pairFlatLen = pairFlat.length;
      const hasJoints = joints.length > 0;
      for (let pass = 0; pass < SOLVER_PASSES; pass++) {
        if (boundsFlat !== null && pass > 0 && hasJoints) {
          for (let index = 0; index < next.length; index++) {
            if (next[index].kind !== 'static') writeBodyBounds(next[index], boundsFlat, index * 6);
          }
        }
        for (let pi = 0; pi < pairFlatLen; pi += 2) {
          const aIndex = pairFlat[pi], bIndex = pairFlat[pi + 1];
          nextPairStats.eligiblePairs++;
          const a = next[aIndex], b = next[bIndex];
          if (largeMode && pass > 0 && dormantPair(a, b)) continue;
          if (boundsFlat !== null) {
            nextPairStats.aabbTests++;
            const oa = aIndex * 6, ob = bIndex * 6;
            if (boundsFlat[oa + 3] + 1e-9 < boundsFlat[ob] || boundsFlat[ob + 3] + 1e-9 < boundsFlat[oa] ||
                boundsFlat[oa + 4] + 1e-9 < boundsFlat[ob + 1] || boundsFlat[ob + 4] + 1e-9 < boundsFlat[oa + 1] ||
                boundsFlat[oa + 5] + 1e-9 < boundsFlat[ob + 2] || boundsFlat[ob + 5] + 1e-9 < boundsFlat[oa + 2]) continue;
          }
          nextPairStats.candidatePairs++;
          const hit = detect(a, b);
          if (!hit) continue;
          if (hit.penetration > MAX_STEP_DISPLACEMENT_M) error('NUMERIC_LIMIT', 'contact penetration exceeded limit');
          const key = `${a.id}\u0000${b.id}`;
          if (a.sensor || b.sensor) {
            sensed.set(key, { aId: a.id, bId: b.id, kind: 'sensor' });
            continue;
          }
          if (largeMode) wakeOnContact(a, b, nextSleepFrames, aIndex, bIndex);
          let contact = found.get(key);
          if (!contact) {
            contact = { aId: a.id, bId: b.id, normalAtoB: [hit.normal[0], hit.normal[1], hit.normal[2]],
              pointM: [hit.pointM[0], hit.pointM[1], hit.pointM[2]],
              penetrationM: 0, impulseNs: 0, tangentImpulseNs: [0, 0, 0] };
            found.set(key, contact);
          }
          const manifold = usePersistentBox ? boxFaceManifold(a, b, hit) : null;
          if (manifold) {
            let sx = 0, sy = 0, sz = 0;
            for (let mi = 0; mi < manifold.length; mi++) {
              const pt = manifold[mi].pointM;
              sx += pt[0]; sy += pt[1]; sz += pt[2];
            }
            const ml = manifold.length;
            contact.pointM = [sx / ml, sy / ml, sz / ml];
          } else {
            contact.pointM = [hit.pointM[0], hit.pointM[1], hit.pointM[2]];
          }
          contact.penetrationM = Math.max(contact.penetrationM, hit.penetration);
          if (largeMode && dormantPair(a, b)) continue;
          if (manifold) {
            // Capture every point before this pair's first warm start. Targets
            // remain fixed through this step's passes and never enter the cache.
            const restitution = Math.min(a.restitution, b.restitution);
            for (const point of manifold) {
              const pointKey = `${key}\u0000${point.id}`;
              if (persistentNormalTargets.has(pointKey)) continue;
              let target = 0;
              if (restitution !== 0) {
                const velocityA = add(a.velocityMps,
                  cross(a.angularVelocityRadps, sub(point.pointM, a.positionM)));
                const velocityB = add(b.velocityMps,
                  cross(b.angularVelocityRadps, sub(point.pointM, b.positionM)));
                const speed = dot(hit.normal, sub(velocityB, velocityA));
                if (-speed > 0.5) target = -speed * restitution;
              }
              persistentNormalTargets.set(pointKey, target);
            }
            for (const point of manifold) {
              const pointKey = `${key}\u0000${point.id}`;
              let impulse = nextPersistentPoints.get(pointKey);
              if (!impulse) {
                const prior = persistentPoints.get(pointKey);
                impulse = prior ? { normalNs: prior.normalNs, tangentNs: [...prior.tangentNs] as Vec3 }
                  : { normalNs: 0, tangentNs: [0, 0, 0] };
                nextPersistentPoints.set(pointKey, impulse);
                if (prior) contactContributions.add(a.id, b.id,
                  warmStartPoint(a, b, point.pointM, hit.normal, impulse));
              }
            }
            for (let iteration = 0; iteration < 8; iteration++) {
              const order = iteration % 2 ? [...manifold].reverse() : manifold;
              for (const point of order) {
                const pointKey = `${key}\u0000${point.id}`;
                const impulse = nextPersistentPoints.get(pointKey)!;
                contactContributions.add(a.id, b.id,
                  solvePersistentPoint(a, b, point.pointM, hit.normal, impulse,
                    persistentNormalTargets.get(pointKey)!));
              }
            }
            correctPersistentPair(a, b, hit.normal, hit.penetration);
            contact.impulseNs = 0;
            contact.tangentImpulseNs = [0, 0, 0];
            for (const point of manifold) {
              const impulse = nextPersistentPoints.get(`${key}\u0000${point.id}`)!;
              contact.impulseNs += impulse.normalNs;
              contact.tangentImpulseNs = add(contact.tangentImpulseNs, impulse.tangentNs);
            }
          } else {
            const resolved = solve(a, b, hit);
            contactContributions.add(a.id, b.id, resolved.contribution);
            contact.impulseNs += resolved.normalImpulseNs;
            contact.tangentImpulseNs = add(contact.tangentImpulseNs, resolved.tangentImpulseNs);
          }
          if (boundsFlat !== null) {
            writeBodyBounds(a, boundsFlat, aIndex * 6);
            writeBodyBounds(b, boundsFlat, bIndex * 6);
          }
        }
        if (!disjointHinges) for (let index = 0; index < joints.length; index++) {
          const reaction = projectJoint(joints[index], next, bodies, dt);
          nextJoints[index].linearImpulseNs = add(nextJoints[index].linearImpulseNs, reaction.linearImpulseNs);
          nextJoints[index].angularImpulseNms = add(nextJoints[index].angularImpulseNms, reaction.angularImpulseNms);
          if (reaction.angleRad !== undefined) nextJoints[index].angleRad = reaction.angleRad;
        }
      }
      } // Existing pair/joint iteration belongs only to the non-island route.
      preparationPhase = 'prepare-output';
      if (disjointHinges) {
        if (found.size !== 0 || sensed.size !== 0) {
          error('NUMERIC_LIMIT', 'disjoint hinge contact profile is unsupported');
        }
        applyDisjointHingePostContact(disjointHinges, next, nextJoints, motorImpulses, stepIndex, stepIndex * dt);
      }
      const nextContacts = [...found.values()];
      if (largeMode) updateSleeping(next, nextContacts, nextSleepFrames);
      const nextActive = new Map<string, Omit<PhysicsEvent, 'phase'>>(sensed);
      for (const contact of nextContacts) {
        nextActive.set(`${contact.aId}\u0000${contact.bId}`,
          { aId: contact.aId, bId: contact.bId, kind: 'contact' });
      }
      const nextEvents: PhysicsEvent[] = (activePairs.size === 0 && nextActive.size === 0) ? []
        : [...new Set([...activePairs.keys(), ...nextActive.keys()])].sort().map((key): PhysicsEvent => {
          const current = nextActive.get(key);
          const previous = activePairs.get(key);
          return { ...(current ?? previous!), phase: current ? previous ? 'stay' : 'begin' : 'end' };
        });
      preparationPhase = 'validation';
      validateResult(next, nextContacts);
      if (ccd.kind === 'box-pair' && !axisAlignedBox(next[ccd.boxIndex])) {
        error('NUMERIC_LIMIT', 'box CCD contact rotated outside the admitted profile');
      }
      if (nextJoints.some((joint) => [...joint.linearImpulseNs, ...joint.angularImpulseNms].some((value) =>
        !Number.isFinite(value)) || (joint.angleRad !== undefined && !Number.isFinite(joint.angleRad)))) {
        error('NUMERIC_LIMIT', 'unsafe joint reaction');
      }
      for (let index = 0; index < joints.length; index++) {
        const motor = joints[index].motor;
        if (motor && Math.hypot(...nextJoints[index].angularImpulseNms) > motor.maxReactionNms) {
          error('NUMERIC_LIMIT', `${joints[index].id} exceeded motor reaction limit`);
        }
      }
      if (!islandMode) contactContributions.finish();
      else for (const pair of islandContributions) {
        if (!next.some(body => body.id === pair.aId) || !next.some(body => body.id === pair.bId) ||
          [pair.onA, pair.onB].some(side => [side.linearImpulseNs, side.angularImpulseAboutWorldOriginNms]
            .some(vector => vector.length !== 3 || vector.some(value => !Number.isFinite(value))))) {
          error('NUMERIC_LIMIT', 'unsafe completed island contribution');
        }
      }
      preparationPhase = 'prepare-output';
      const state = publicState(next, nextContacts, nextEvents, nextJoints, nextCcdHits, nextPairStats, stepIndex + 1, dt, identity, colliderIds);
      // All candidate, output and recording allocations finish before shared commit.
      const preparedRecording = owner ? owner.prepare(preparedFrames!, state) : null;
      const preparedCommandCount = owner ? owner.commandCount + admittedCommands.length : 0;
      // Shared commit: assignments only. No allocation or callback.
      bodies = next;
      contacts = nextContacts;
      events = nextEvents;
      jointStates = nextJoints;
      ccdHits = nextCcdHits;
      pairStats = nextPairStats;
      activePairs = nextActive;
      persistentPoints = nextPersistentPoints;
      sleepFrames = nextSleepFrames;
      stepIndex++;
      if (owner) { owner.recording = preparedRecording!; owner.commandCount = preparedCommandCount; }
      return state;
      } catch (failure) {
        if (!islandMode || !(failure instanceof PhysicsError)) throw failure;
        const enriched = new PhysicsError(failure.code, failure.message, {
          operation: owner ? 'record' : 'step', phase: failure.code === 'WORLD_LIMIT' ? 'budget' : preparationPhase,
          domain: 'rigid', entityIds: [...failure.details.entityIds], accepted: { stepIndex, timeSeconds: stepIndex * dt } });
        enriched.stack = failure.stack;
        throw enriched;
      }
    },
    query(input): QueryResult {
      ensureActive();
      const data = queryRecord(input, ['kind','includeSensors'], ['centerM','radiusM','originM','direction','maxDistanceM']);
      const sensors = includeSensors(data);
      if (data.kind === 'overlap-sphere') {
        const query = queryRecord(data, ['kind','centerM','radiusM','includeSensors'], []);
        const center = queryVector(query.centerM, 10000, 'centerM');
        const radius = queryNumber(query.radiusM, 0.0001, 1000, 'radiusM');
        if (domainState) error('INVALID_QUERY', 'visual domain queries are unsupported');
        return { kind: 'overlap-sphere', colliderIds: bodies.filter((body) => (sensors || !body.sensor) && sphereOverlaps(center, radius, body))
          .map((body) => body.id).sort().map((id) => colliderIds.get(id)!) };
      }
      if (data.kind !== 'raycast') error('INVALID_QUERY', 'unsupported query kind');
      const query = queryRecord(data, ['kind','originM','direction','maxDistanceM','includeSensors'], []);
      const origin = queryVector(query.originM, 10000, 'originM');
      const direction = queryVector(query.direction, 1 + 1e-9, 'direction');
      if (Math.abs(Math.hypot(...direction) - 1) > 1e-9) error('INVALID_QUERY', 'direction must be a unit 3-vector');
      const limit = queryNumber(query.maxDistanceM, 0.0001, 10000, 'maxDistanceM');
      if (domainState) error('INVALID_QUERY', 'visual domain queries are unsupported');
      let best: PhysicsRayHit | null = null;
      for (const body of bodies) {
        if (!sensors && body.sensor) continue;
        const distance = rayDistance(origin, direction, body);
        if (distance === null || distance > limit) continue;
        if (best === null || distance < best.distanceM || (distance === best.distanceM && body.id < best.bodyId)) best = { bodyId: body.id, distanceM: distance };
      }
      return { kind: 'raycast', hit: best === null ? null : { ...best, colliderId: colliderIds.get(best.bodyId)! } };
    },
    dispose() { disposed = true;
      if (owner) { owner.recording = null; owner.commandCount = 0; owner = null; }
      optionsCopy = null; domainState = null; advancingOwner = null; bodies = []; contacts = []; events = []; ccdHits = [];
      activePairs.clear(); persistentPoints.clear(); sleepFrames = []; jointStates = [];
      joints = []; dynamicHinge = undefined; disjointHinges = null; ccd = { kind: 'none' }; pairs.length = 0;
      colliderIds.clear(); modelCopy = null; },
  };
  let running = false;
  function guarded<T>(operation: FailureDetails['operation'], action: () => T): T {
    if (disposed) throw new PhysicsError('DISPOSED', 'world is disposed', {
      operation, phase: 'lifecycle', domain: 'world', entityIds: [], accepted: { stepIndex, timeSeconds: stepIndex * dt } });
    if (running) throw new PhysicsError('REENTRANT_CALL', 'World call is reentrant', {
      operation, phase: 'lifecycle', domain: 'world', entityIds: [], accepted: { stepIndex, timeSeconds: stepIndex * dt } });
    running = true;
    try { return action(); }
    catch (failure) {
      if (!(failure instanceof PhysicsError)) throw failure;
      const enriched = new PhysicsError(failure.code, failure.message, {
        operation, phase: (stationaryMode || islandMode) && ['candidate','validation','prepare-output','budget'].includes(failure.details.phase) && failure.details.accepted !== null ? failure.details.phase :
          ['DISPOSED','WORLD_OWNED','REENTRANT_CALL'].includes(failure.code) ? 'lifecycle' :
          failure.code === 'WORLD_LIMIT' ? 'budget' : failure.code === 'NUMERIC_LIMIT' ? 'validation' : 'admission',
        domain: domainKind ?? 'rigid', entityIds: domainId && failure.details.entityIds.length === 0 ? [domainId] : failure.details.entityIds,
        accepted: { stepIndex, timeSeconds: stepIndex * dt } });
      enriched.stack = failure.stack;
      throw enriched;
    } finally { running = false; }
  }
  const getModel = world.getModel;
  const getState = world.getState;
  const step = world.step;
  const query = world.query;
  const dispose = world.dispose;
  world.getModel = () => guarded('read', getModel);
  world.getState = () => guarded('read', getState);
  world.step = (commands) => guarded('step', () => step(commands));
  world.query = (input) => guarded('query', () => query(input));
  world.dispose = () => { if (!disposed) guarded('read', dispose); };
  recordingWorlds.set(world, {
    attach: (prepare) => guarded('record', () => {
      if (owner) error('WORLD_OWNED', 'World has an exclusive recorder');
      if (stepIndex !== 0) error('INVALID_SNAPSHOT', 'recording must attach at step zero');
      const prepared = prepare({ model: copyData(modelCopy!), options: copyData(optionsCopy!), state: getState() });
      owner = prepared;
      return prepared;
    }),
    detach: (current) => {
      if (!disposed) guarded('record', () => {
        if (owner === current) owner = null;
        current.recording = null; current.commandCount = 0;
      });
    },
    read: (current) => guarded('record', () => {
      if (owner !== current) error('DISPOSED', 'recorder is detached');
      return getState();
    }),
    step: (current, commands) => guarded('record', () => {
      if (owner !== current) error('DISPOSED', 'recorder is detached');
      advancingOwner = current;
      try { return step(commands); } finally { advancingOwner = null; }
    }),
  });
  return world;
}

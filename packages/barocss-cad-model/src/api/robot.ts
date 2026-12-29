// RS5 (cad-model's facade): an assembly read as a robot — its joint tree, a pose, a path checked for collisions, its
// inertia and gravity torques, and the four exports — as an immutable object over the same StudioDoc. Its verbs carry
// the v2 `assembly` actions' names (api-conventions §12): joints, set_joints, pose, sweep, inertia, gravity, urdf, mjcf;
// each reply uses the agent's core tools (./robotCore). A path is RS2's motion: poseAt plays it in time. Pose joint
// values use the facade's units (§2), in and out: degrees for a turning joint, mm for a slide.
import { BarocssError, refuse } from '@barocss/cad/api';
import type { StudioDoc } from '../doc/types';
import { refusal } from '../engine/refusal';
import type { ContinuumMechanismSpec } from '../doc/domainTypes';
import type { JointSettings } from '../robot/joints';
import {
  auditContinuumExportHonesty,
  checkContinuumInterference,
  evaluateContinuumFk,
  exportContinuumMjcf,
  solveContinuumIk,
  validateContinuumMechanism,
  type ContinuumExportAudit,
  type ContinuumFkResult,
  type ContinuumIkOptions,
  type ContinuumIkResult,
  type ContinuumIkTarget,
  type ContinuumInterferenceReport,
  type ContinuumMjcfExportResult,
  type ContinuumObstacle,
  type ContinuumPoseInput,
} from '../robot/continuum';
import { readRobot } from '../robot/settings';
import { coreValues, durationOf, refuseLoop, gravityOf, inertiaOf, jointsOf, mjcfOf, motionOf, poseAtOf, poseOf, problemsOf, sdfOf, sweepOf, treeOf, urdfOf, usdOf, viewOf, withJoints, withMotion } from './robotCore';
import { verifyForwardDynamics, type ForwardDynamicsReport, type ForwardDynamicsVerificationOptions } from '../analysis/forwardDynamics';
import {
  optimizeRobotTrajectory,
  saveOptimizedTrajectoryMotion,
  type TrajectoryOptimizationOptions,
  type TrajectoryOptimizationReport,
} from '../analysis/trajectoryOptimization';
import type { MotionLimits, MotionPath } from '../robot/motion';
import { GravityExperiment } from './experiment';
import type { GravityExperimentOptions } from './experimentInput';
import type { MjcfActuatorKind, MjcfExportOptions, MjcfJointExportControl } from '../robot/mjcf';
import type { RobotActuatorKind, UrdfExportOptions, UrdfJointExportControl } from '../robot/urdf';
import {
  analyzeParallelSingularity,
  solveParallelFk,
  solveParallelIk,
  type ParallelActuatorInput,
  type ParallelFkOptions,
  type ParallelFkResult,
  type ParallelIkOptions,
  type ParallelIkResult,
  type ParallelMechanismSpec,
  type ParallelPose,
  type ParallelSingularityMetrics,
} from '../robot/parallel';
import {
  checkParallelInterference,
  parallelWorkspaceMap,
  poseParallelDoc,
  type ParallelInterferenceOptions,
  type ParallelInterferenceResult,
  type ParallelWorkspaceOptions,
} from '../robot/parallelInterference';
import type { WorkspaceMap } from '../robot/workspace';

export type {
  MjcfActuatorKind,
  MjcfExportOptions,
  MjcfJointExportControl,
  ParallelActuatorInput,
  ParallelFkOptions,
  ParallelFkResult,
  ParallelIkOptions,
  ParallelIkResult,
  ParallelInterferenceOptions,
  ParallelInterferenceResult,
  ParallelMechanismSpec,
  ParallelPose,
  ParallelSingularityMetrics,
  ParallelWorkspaceOptions,
  RobotActuatorKind,
  UrdfExportOptions,
  UrdfJointExportControl,
};

export class Robot {
  readonly #doc: StudioDoc;
  constructor(doc: StudioDoc) { this.#doc = structuredClone(doc); }

  /** The plain document (a copy): the assembly's, robot settings and all. */
  get doc(): StudioDoc { return structuredClone(this.#doc); }

  /** `assembly.joints`: the public tree, with turning limits/velocity in degrees and degree/s, effort in N·mm; slides in mm and N. */
  joints() { return jointsOf(this.#doc); }

  /** `assembly.set_joints`: store public degree/mm limits and ratings unchanged (null removes one's) — a new robot. */
  setJoints(o: { base?: string; joints?: Record<string, Partial<JointSettings> | null> }): Robot { return new Robot(withJoints(this.#doc, o)); }

  /** `assembly.pose` (forward_kinematics): each link and frame, with joint values in degrees (or mm for a slide), in and out. */
  pose(values: Readonly<Record<string, number>> = {}) { return poseOf(this.#doc, coreValues(treeOf(this.#doc), values)); }

  /**
   * A path through waypoints (each `{ joint: value }`, degrees or mm) — a motion as RS2 keeps one: its profile
   * (trapezoid unless s-curve) and each joint's limits (deg/s, deg/s² or mm/s, mm/s²; `default` for the rest) time it.
   */
  path(waypoints: readonly Readonly<Record<string, number>>[], o: { profile?: 'trapezoid' | 's-curve'; limits?: Record<string, MotionLimits> } = {}): RobotPath {
    if (!Array.isArray(waypoints) || waypoints.length < 2) throw refuse('VALUE', 'a path goes through at least two waypoints');
    if (Array.from(waypoints).some(w => !w || typeof w !== 'object' || Array.isArray(w))) throw refuse('VALUE', 'each waypoint is a record of joint values');
    if (!o || typeof o !== 'object' || Array.isArray(o)) throw refuse('VALUE', 'path options are an object');
    return new RobotPath(this.#doc, { waypoints: waypoints.map(w => ({ ...w })), ...(o.profile ? { profile: o.profile } : {}), ...(o.limits !== undefined ? { limits: structuredClone(o.limits) } : {}) });
  }

  /** A motion saved in the robot settings, by name, as a path. */
  motion(name: string): RobotPath { return new RobotPath(this.#doc, motionOf(this.#doc, name).path); }

  /** The robot with a path saved as a motion under a name (replacing one of that name) — a new robot. */
  withMotion(name: string, path: RobotPath): Robot {
    if (!(path instanceof RobotPath)) throw refuse('VALUE', 'withMotion takes a path (robot.path(waypoints, …))');
    return new Robot(withMotion(this.#doc, name, path.motion));
  }

  /** `assembly.inertia`: each link's mass in g, centroid in mm and inertia in g·mm². */
  inertia() { return inertiaOf(this.#doc); }

  /** `assembly.gravity`: joint values in degrees/mm, g in mm/s² (default down 9806.65); replies in N·mm for turns, N for slides. */
  gravity(values: Readonly<Record<string, number>> = {}, g?: readonly [number, number, number]) { return gravityOf(this.#doc, coreValues(treeOf(this.#doc), values), g); }

  /** Bind one prescribed static holding-torque calculation to this document and explicit degree/mm/s² inputs. */
  gravityExperiment(options: GravityExperimentOptions): GravityExperiment { return new GravityExperiment(this.#doc, options); }

  /** Run deterministic rigid-body forward dynamics time integration and contact/torque verification (#4789). */
  forwardDynamics(options: ForwardDynamicsVerificationOptions = {}): ForwardDynamicsReport {
    const view = viewOf(this.#doc);
    return verifyForwardDynamics(this.#doc, view.bodies, { ...options, instanceBodies: options.instanceBodies ?? view.parts });
  }

  /** Optimize a joint-space trajectory under per-joint torque, velocity, and acceleration limits (#4791). */
  optimizeTrajectory(options: TrajectoryOptimizationOptions): TrajectoryOptimizationReport {
    const view = viewOf(this.#doc);
    return optimizeRobotTrajectory(this.#doc, view.bodies, { ...options, instanceBodies: options.instanceBodies ?? view.parts });
  }

  /** Persist an optimized trajectory profile as a named motion on this robot (returns a new immutable Robot). */
  withOptimizedMotion(name: string, report: Pick<TrajectoryOptimizationReport, 'optimizedMotion'>): Robot {
    return new Robot(saveOptimizedTrajectoryMotion(this.#doc, name, report));
  }

  /** `assembly.urdf` and `assembly.mjcf`: the robot as URDF or MJCF, checked — the tools' replies, each file's data beside it. */
  urdf(name = 'robot', options?: UrdfExportOptions) { return urdfOf(this.#doc, name, options); }
  mjcf(name = 'robot', options?: MjcfExportOptions) { return mjcfOf(this.#doc, name, options); }
  /** The robot as SDF and as USD (.usda), as the studio's Export menu writes them. */
  sdf(name = 'robot') { return sdfOf(this.#doc, name); }
  usd(name = 'robot') { return usdOf(this.#doc, name); }

  /** Declared spatial closed-loop parallel mechanism specification on this document, if any (#4912). */
  parallel(): ParallelMechanismSpec | undefined {
    return readRobot(this.#doc.robot).parallel;
  }

  /** Solve parallel inverse kinematics (target platform pose -> per-leg actuators) on this document. */
  parallelIk(pose: ParallelPose, options?: ParallelIkOptions): ParallelIkResult {
    const spec = readRobot(this.#doc.robot).parallel;
    if (!spec) throw refusal('PARALLEL_INVALID_SPEC', 'this robot has no parallel mechanism declaration');
    return solveParallelIk(spec, pose, options);
  }

  /** Solve parallel forward kinematics (per-leg actuators -> platform pose) on this document, preserving branch. */
  parallelFk(actuators: ParallelActuatorInput, options?: ParallelFkOptions): ParallelFkResult {
    const spec = readRobot(this.#doc.robot).parallel;
    if (!spec) throw refusal('PARALLEL_INVALID_SPEC', 'this robot has no parallel mechanism declaration');
    return solveParallelFk(spec, actuators, options);
  }

  /** Analyze Jacobian condition number, manipulability, and singularity proximity at a parallel platform pose. */
  parallelSingularity(pose?: ParallelPose | ParallelIkResult, options?: { singularityConditionThreshold?: number }): ParallelSingularityMetrics {
    const spec = readRobot(this.#doc.robot).parallel;
    if (!spec) throw refusal('PARALLEL_INVALID_SPEC', 'this robot has no parallel mechanism declaration');
    return analyzeParallelSingularity(spec, pose ?? spec.nominalPose, options);
  }

  /** Compute reachable platform workspace map in the exact WorkspaceMap schema. */
  parallelWorkspace(options: ParallelWorkspaceOptions): WorkspaceMap {
    const spec = readRobot(this.#doc.robot).parallel;
    if (!spec) throw refusal('PARALLEL_INVALID_SPEC', 'this robot has no parallel mechanism declaration');
    return parallelWorkspaceMap(spec, options);
  }

  /** Check leg-to-leg and leg-to-environment interference at a parallel platform pose. */
  parallelInterference(pose?: ParallelPose | ParallelIkResult, options?: ParallelInterferenceOptions): ParallelInterferenceResult {
    const spec = readRobot(this.#doc.robot).parallel;
    if (!spec) throw refusal('PARALLEL_INVALID_SPEC', 'this robot has no parallel mechanism declaration');
    return checkParallelInterference(spec, pose ?? spec.nominalPose, options);
  }

  /** Move the parallel mechanism's moving platform to a validated target pose — returns a new immutable Robot. */
  withParallelPose(pose: ParallelPose, options?: { enforceLimits?: boolean; enforceBranch?: boolean }): Robot {
    return new Robot(poseParallelDoc(this.#doc, pose, options).doc);
  }

  /** Declared tendon-driven / flexure continuum mechanism on `doc.robot.continuum`, if any (#4909). */
  continuum(): ContinuumMechanismSpec | null {
    return readRobot(this.#doc.robot).continuum ?? null;
  }

  /** Store a validated tendon-driven / flexure continuum mechanism on `doc.robot.continuum` — returns a new immutable Robot. */
  setContinuum(spec: ContinuumMechanismSpec | null): Robot {
    const nextDoc = structuredClone(this.#doc);
    const robot = readRobot(nextDoc.robot);
    if (spec === null) {
      delete robot.continuum;
      nextDoc.robot = robot;
      return new Robot(nextDoc);
    }
    const check = validateContinuumMechanism(spec);
    if (!check.ok) throw new BarocssError(check.code, check.message, 'facade');
    nextDoc.robot = { ...robot, continuum: structuredClone(spec) };
    return new Robot(nextDoc);
  }

  /** Forward kinematics for the declared continuum mechanism (tensions, displacements, or spool angles -> centerline & tip pose). */
  continuumFk(input: ContinuumPoseInput = {}): ContinuumFkResult {
    const spec = this.continuum();
    if (!spec) throw new BarocssError('CONTINUUM_INVALID_SPEC', '[CONTINUUM_INVALID_SPEC] document has no declared robot.continuum mechanism', 'facade');
    return evaluateContinuumFk(spec, input);
  }

  /** Inverse kinematics for the declared continuum mechanism (target tip pose -> feasible tendon inputs within limits). */
  continuumIk(target: ContinuumIkTarget, options?: ContinuumIkOptions): ContinuumIkResult {
    const spec = this.continuum();
    if (!spec) throw new BarocssError('CONTINUUM_INVALID_SPEC', '[CONTINUUM_INVALID_SPEC] document has no declared robot.continuum mechanism', 'facade');
    return solveContinuumIk(spec, target, options);
  }

  /** Bent-pose self- and environment-interference check returning the rigid-body SweepResult + interference report shape. */
  continuumInterference(
    input: ContinuumPoseInput = {},
    obstacles: readonly ContinuumObstacle[] = [],
  ): ContinuumInterferenceReport | Extract<ContinuumFkResult, { ok: false }> {
    const spec = this.continuum();
    if (!spec) throw new BarocssError('CONTINUUM_INVALID_SPEC', '[CONTINUUM_INVALID_SPEC] document has no declared robot.continuum mechanism', 'facade');
    const view = viewOf(this.#doc);
    const docObstacles: ContinuumObstacle[] = [
      ...view.bodies.map(body => ({ id: body.key, kind: 'body' as const, body })),
      ...obstacles,
    ];
    return checkContinuumInterference(spec, input, docObstacles);
  }

  /** Honest external simulation export audit (lists omitted sections/flexures/tendons for URDF/SDF/USD). */
  continuumExportAudit(format: 'urdf' | 'mjcf' | 'sdf' | 'usd'): ContinuumExportAudit {
    const spec = this.continuum();
    if (!spec) throw new BarocssError('CONTINUUM_INVALID_SPEC', '[CONTINUUM_INVALID_SPEC] document has no declared robot.continuum mechanism', 'facade');
    return auditContinuumExportHonesty(spec, format);
  }

  /** Export standalone continuum mechanism as MuJoCo MJCF with native `<tendon><spatial>` and `<actuator><motor>`. */
  continuumMjcf(name = 'continuum_robot'): ContinuumMjcfExportResult {
    const spec = this.continuum();
    if (!spec) throw new BarocssError('CONTINUUM_INVALID_SPEC', '[CONTINUUM_INVALID_SPEC] document has no declared robot.continuum mechanism', 'facade');
    const res = exportContinuumMjcf(spec, name);
    if ('code' in res) throw new BarocssError(res.code, res.message, 'facade');
    return res;
  }
}

/** A path through waypoints, as RS2 keeps a motion: checked for collisions segment by segment, and played in time (poseAt). */
export class RobotPath {
  readonly #doc: StudioDoc;
  readonly #motion: MotionPath;
  constructor(doc: StudioDoc, motion: MotionPath) { this.#doc = structuredClone(doc); this.#motion = structuredClone(motion); }

  /** The path as the robot settings keep it (a copy): its waypoints, profile and limits, in degrees and mm. */
  get motion(): MotionPath { return structuredClone(this.#motion); }
  get waypoints(): readonly Readonly<Record<string, number>>[] { return this.motion.waypoints; }

  /** `assembly.sweep` between each two waypoints: one reply per segment, contact joint values in degrees/mm. */
  check() {
    const tree = treeOf(this.#doc);
    refuseLoop(tree);
    const w = this.#motion.waypoints.map(v => coreValues(tree, v));
    return w.slice(1).map((to, k) => sweepOf(this.#doc, w[k], to));
  }

  /** RS2 path findings and RS6 closure refusals. Finite passive loop bounds and sweep/CCD remain unsupported. */
  problems() { return problemsOf(this.#doc, this.#motion); }
  /** Seconds over the driver profiles; looped paths must close through their preceding segment seams. */
  duration(): number { return durationOf(this.#doc, this.#motion); }
  /** Driver inputs at t (s), degrees/mm, for pose(). RS6 closes and checks the path prefix before returning them. */
  poseAt(t: number): Record<string, number> { return poseAtOf(this.#doc, this.#motion, t); }
}

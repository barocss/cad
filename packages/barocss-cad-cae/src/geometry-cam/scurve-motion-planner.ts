// Wave 16 Item 3 (#2349): CNC 7-Phase Jerk-Limited S-Curve Trajectory Generator
// and Multi-Segment Look-Ahead Corner-Blending Velocity Planner.
//
// Benchmarks Mastercam / Siemens NX / Fanuc / Biagiotti & Melchiorri (Ch. 3) CNC motion control.

export interface SCurveSegmentSpec {
  /** Total travel distance D in mm (> 0). */
  readonly distanceMM: number;
  /** Maximum commanded velocity v_max in mm/s (> 0). */
  readonly maxVelocityMMPerSec: number;
  /** Maximum acceleration a_max in mm/s^2 (> 0). */
  readonly maxAccelMMPerSec2: number;
  /** Maximum jerk j_max in mm/s^3 (> 0). */
  readonly maxJerkMMPerSec3: number;
}

export type SCurveRegime =
  | 'full-cruise'
  | 'triangular-accel-cruise'
  | 'trapezoidal-accel-no-cruise'
  | 'jerk-limited-short-stroke';

export interface SCurvePhaseInterval {
  /** 1-based phase index (1..7). */
  readonly phase: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  readonly startTimeSec: number;
  readonly endTimeSec: number;
  readonly durationSec: number;
  readonly jerkMMPerSec3: number;
  readonly startPosMM: number;
  readonly startVelMMPerSec: number;
  readonly startAccMMPerSec2: number;
}

export interface SCurveSegmentProfile {
  readonly distanceMM: number;
  readonly regime: SCurveRegime;
  readonly jerkTimeSec: number;
  readonly constAccelTimeSec: number;
  readonly cruiseTimeSec: number;
  readonly totalTimeSec: number;
  readonly peakVelocityMMPerSec: number;
  readonly peakAccelMMPerSec2: number;
  readonly maxJerkMMPerSec3: number;
  readonly phases: readonly SCurvePhaseInterval[];
}

export interface SCurveKinematicState {
  readonly timeSec: number;
  readonly positionMM: number;
  readonly velocityMMPerSec: number;
  readonly accelMMPerSec2: number;
  readonly jerkMMPerSec3: number;
  readonly phase: 1 | 2 | 3 | 4 | 5 | 6 | 7;
}

/**
 * Plans an exact rest-to-rest symmetric 7-phase jerk-limited S-curve trajectory
 * covering all four kinematic regimes (full cruise, triangular accel, no-cruise, jerk-limited).
 */
export function planSCurveSegment1D(spec: SCurveSegmentSpec): SCurveSegmentProfile {
  const D = spec.distanceMM;
  const vMax = spec.maxVelocityMMPerSec;
  const aMax = spec.maxAccelMMPerSec2;
  const jMax = spec.maxJerkMMPerSec3;

  if (
    !(Number.isFinite(D) && D > 0)
    || !(Number.isFinite(vMax) && vMax > 0)
    || !(Number.isFinite(aMax) && aMax > 0)
    || !(Number.isFinite(jMax) && jMax > 0)
  ) {
    throw new Error('SCurveSegmentSpec requires finite strictly positive distanceMM, maxVelocity, maxAccel, and maxJerk.');
  }

  let Tj: number;
  let Ta: number;
  let Tv: number;
  let regime: SCurveRegime;

  // Threshold velocity where constant-acceleration plateau vanishes: v_crit = a_max^2 / j_max
  const vCrit = (aMax * aMax) / jMax;

  if (vMax >= vCrit) {
    const tjFull = aMax / jMax;
    const taFull = vMax / aMax - tjFull;
    const dMinFullCruise = vMax * (2 * tjFull + taFull);
    const dMinMaxAccel = 2 * aMax * tjFull * tjFull; // Ta = 0, Tv = 0 at a_peak = aMax

    if (D >= dMinFullCruise - 1e-12) {
      Tj = tjFull;
      Ta = taFull;
      Tv = Math.max(0, (D - dMinFullCruise) / vMax);
      regime = 'full-cruise';
    } else if (D >= dMinMaxAccel - 1e-12) {
      Tj = tjFull;
      Ta = Math.max(0, 0.5 * (-3 * Tj + Math.sqrt(Tj * Tj + (4 * D) / aMax)));
      Tv = 0;
      regime = 'trapezoidal-accel-no-cruise';
    } else {
      Tj = Math.cbrt(D / (2 * jMax));
      Ta = 0;
      Tv = 0;
      regime = 'jerk-limited-short-stroke';
    }
  } else {
    // vMax is reached before acceleration reaches aMax (triangular accel)
    const tjTri = Math.sqrt(vMax / jMax);
    const dMinTriCruise = 2 * vMax * tjTri;
    if (D >= dMinTriCruise - 1e-12) {
      Tj = tjTri;
      Ta = 0;
      Tv = Math.max(0, (D - dMinTriCruise) / vMax);
      regime = 'triangular-accel-cruise';
    } else {
      Tj = Math.cbrt(D / (2 * jMax));
      Ta = 0;
      Tv = 0;
      regime = 'jerk-limited-short-stroke';
    }
  }

  const durations: readonly number[] = [Tj, Ta, Tj, Tv, Tj, Ta, Tj];
  const jerks: readonly number[] = [jMax, 0, -jMax, 0, -jMax, 0, jMax];

  const phases: SCurvePhaseInterval[] = [];
  let t = 0;
  let pos = 0;
  let vel = 0;
  let acc = 0;

  for (let i = 0; i < 7; i++) {
    const dt = durations[i];
    const j = jerks[i];
    phases.push({
      phase: (i + 1) as 1 | 2 | 3 | 4 | 5 | 6 | 7,
      startTimeSec: t,
      endTimeSec: t + dt,
      durationSec: dt,
      jerkMMPerSec3: j,
      startPosMM: pos,
      startVelMMPerSec: vel,
      startAccMMPerSec2: acc,
    });
    pos += vel * dt + 0.5 * acc * dt * dt + (j * dt * dt * dt) / 6;
    vel += acc * dt + 0.5 * j * dt * dt;
    acc += j * dt;
    t += dt;
  }

  const peakAccelMMPerSec2 = jMax * Tj;
  const peakVelocityMMPerSec = peakAccelMMPerSec2 * (Tj + Ta);

  return {
    distanceMM: D,
    regime,
    jerkTimeSec: Tj,
    constAccelTimeSec: Ta,
    cruiseTimeSec: Tv,
    totalTimeSec: t,
    peakVelocityMMPerSec,
    peakAccelMMPerSec2,
    maxJerkMMPerSec3: jMax,
    phases,
  };
}

/** Evaluates exact analytical position, velocity, acceleration, and jerk at time `tSec`. */
export function sampleSCurveState(
  profile: SCurveSegmentProfile,
  tSec: number,
): SCurveKinematicState {
  if (tSec <= 0) {
    return {
      timeSec: 0,
      positionMM: 0,
      velocityMMPerSec: 0,
      accelMMPerSec2: 0,
      jerkMMPerSec3: profile.phases[0].jerkMMPerSec3,
      phase: 1,
    };
  }
  if (tSec >= profile.totalTimeSec) {
    return {
      timeSec: profile.totalTimeSec,
      positionMM: profile.distanceMM,
      velocityMMPerSec: 0,
      accelMMPerSec2: 0,
      jerkMMPerSec3: 0,
      phase: 7,
    };
  }

  for (const ph of profile.phases) {
    if (tSec <= ph.endTimeSec && ph.durationSec > 0) {
      const dt = tSec - ph.startTimeSec;
      const j = ph.jerkMMPerSec3;
      return {
        timeSec: tSec,
        positionMM: ph.startPosMM + ph.startVelMMPerSec * dt + 0.5 * ph.startAccMMPerSec2 * dt * dt + (j * dt * dt * dt) / 6,
        velocityMMPerSec: ph.startVelMMPerSec + ph.startAccMMPerSec2 * dt + 0.5 * j * dt * dt,
        accelMMPerSec2: ph.startAccMMPerSec2 + j * dt,
        jerkMMPerSec3: j,
        phase: ph.phase,
      };
    }
  }
  const last = profile.phases[6];
  return {
    timeSec: profile.totalTimeSec,
    positionMM: profile.distanceMM,
    velocityMMPerSec: 0,
    accelMMPerSec2: 0,
    jerkMMPerSec3: last.jerkMMPerSec3,
    phase: 7,
  };
}

// ---------------------------------------------------------------------------
// Multi-Segment CNC Look-Ahead Corner-Blending Velocity Planner (G64)
// ---------------------------------------------------------------------------

export type MotionPoint3D = readonly [number, number, number];

export interface LookAheadFeedOptions {
  /** Commanded programming feedrate F in mm/s (> 0). */
  readonly commandedFeedMMPerSec: number;
  /** Axis resultant acceleration limit a_max in mm/s^2 (> 0). */
  readonly maxAccelMMPerSec2: number;
  /** Corner path-blending chordal tolerance delta (G64 P-word) in mm (>= 0, default: 0.05). */
  readonly cornerBlendToleranceMM?: number;
}

export interface LookAheadJunction {
  readonly index: number;
  readonly point: MotionPoint3D;
  /** Direction deflection angle alpha in degrees (0 = collinear, 90 = right-angle corner, 180 = reversal). */
  readonly deflectionAngleDeg: number;
  /** Inscribed circular corner-blend radius R in mm satisfying chordal tolerance & segment bounds. */
  readonly blendRadiusMM: number;
  /** Local centripetal corner speed cap sqrt(a_max * R) in mm/s. */
  readonly maxCornerVelocityMMPerSec: number;
  /** Final kinematically feasible junction velocity after forward/backward look-ahead pass (mm/s). */
  readonly plannedVelocityMMPerSec: number;
}

export interface LookAheadSegmentTiming {
  readonly segmentIndex: number;
  readonly lengthMM: number;
  readonly entryVelocityMMPerSec: number;
  readonly exitVelocityMMPerSec: number;
  readonly peakVelocityMMPerSec: number;
  readonly durationSec: number;
}

export interface LookAheadFeedResult {
  readonly totalPathLengthMM: number;
  readonly totalCycleTimeSec: number;
  readonly averageFeedMMPerSec: number;
  /** Average feed / commanded feed * 100 (%). */
  readonly feedEfficiencyPercent: number;
  readonly junctions: readonly LookAheadJunction[];
  readonly segments: readonly LookAheadSegmentTiming[];
}

/**
 * Plans kinematically feasible junction velocities and exact cycle time across a 3D CNC
 * polyline toolpath using centripetal corner-blending caps and a 2-pass forward/backward look-ahead.
 */
export function planLookAheadFeedProfile(
  waypoints: readonly MotionPoint3D[],
  options: LookAheadFeedOptions,
): LookAheadFeedResult {
  const n = waypoints.length;
  if (n < 2) {
    throw new Error('planLookAheadFeedProfile requires at least 2 waypoints.');
  }
  const vCmd = options.commandedFeedMMPerSec;
  const aMax = options.maxAccelMMPerSec2;
  const tol = options.cornerBlendToleranceMM ?? 0.05;
  if (!(vCmd > 0) || !(aMax > 0) || tol < 0) {
    throw new Error('LookAheadFeedOptions requires positive commandedFeed, maxAccel, and cornerBlendToleranceMM >= 0.');
  }

  const segLens: number[] = [];
  const segDirs: [number, number, number][] = [];
  let totalPathLengthMM = 0;

  for (let i = 0; i < n - 1; i++) {
    const dx = waypoints[i + 1][0] - waypoints[i][0];
    const dy = waypoints[i + 1][1] - waypoints[i][1];
    const dz = waypoints[i + 1][2] - waypoints[i][2];
    const L = Math.hypot(dx, dy, dz);
    if (!(L > 1e-12)) {
      throw new Error(`Zero-length segment detected at waypoint index ${i}.`);
    }
    segLens.push(L);
    segDirs.push([dx / L, dy / L, dz / L]);
    totalPathLengthMM += L;
  }

  const deflections = new Float64Array(n);
  const blendRadii = new Float64Array(n);
  const cornerCaps = new Float64Array(n);
  cornerCaps[0] = 0;
  cornerCaps[n - 1] = 0;

  for (let i = 1; i < n - 1; i++) {
    const u0 = segDirs[i - 1];
    const u1 = segDirs[i];
    const dot = Math.max(-1, Math.min(1, u0[0] * u1[0] + u0[1] * u1[1] + u0[2] * u1[2]));
    const alpha = Math.acos(dot); // deflection angle in [0, pi]
    deflections[i] = (alpha * 180) / Math.PI;

    if (alpha < 1e-6) {
      blendRadii[i] = Infinity;
      cornerCaps[i] = vCmd;
    } else if (alpha > Math.PI - 1e-4 || tol <= 0) {
      blendRadii[i] = 0;
      cornerCaps[i] = 0;
    } else {
      const halfAlpha = 0.5 * alpha;
      const secMinus1 = 1 / Math.cos(halfAlpha) - 1;
      const rTol = secMinus1 > 1e-12 ? tol / secMinus1 : Infinity;
      const dLimit = 0.45 * Math.min(segLens[i - 1], segLens[i]);
      const rLen = dLimit / Math.tan(halfAlpha);
      const R = Math.min(rTol, rLen);
      blendRadii[i] = R;
      cornerCaps[i] = Math.min(vCmd, Math.sqrt(aMax * R));
    }
  }

  // Pass 1: Forward acceleration limit from start (v_0 = 0)
  const vPlan = Float64Array.from(cornerCaps);
  for (let i = 0; i < n - 1; i++) {
    const vReach = Math.sqrt(vPlan[i] * vPlan[i] + 2 * aMax * segLens[i]);
    if (vPlan[i + 1] > vReach) vPlan[i + 1] = vReach;
  }
  // Pass 2: Backward deceleration limit from end (v_{n-1} = 0)
  for (let i = n - 2; i >= 0; i--) {
    const vStop = Math.sqrt(vPlan[i + 1] * vPlan[i + 1] + 2 * aMax * segLens[i]);
    if (vPlan[i] > vStop) vPlan[i] = vStop;
  }

  const segments: LookAheadSegmentTiming[] = [];
  let totalCycleTimeSec = 0;

  for (let i = 0; i < n - 1; i++) {
    const L = segLens[i];
    const v0 = vPlan[i];
    const v1 = vPlan[i + 1];

    // Distance needed to ramp from v0 -> vCmd -> v1
    const dUpFull = Math.max(0, (vCmd * vCmd - v0 * v0) / (2 * aMax));
    const dDownFull = Math.max(0, (vCmd * vCmd - v1 * v1) / (2 * aMax));

    let vPeak: number;
    let durationSec: number;
    if (dUpFull + dDownFull <= L) {
      vPeak = vCmd;
      const dCruise = L - dUpFull - dDownFull;
      durationSec = (vCmd - v0) / aMax + dCruise / vCmd + (vCmd - v1) / aMax;
    } else {
      // Triangular speed profile reaching vPeak <= vCmd
      vPeak = Math.sqrt(Math.max(v0 * v0, v1 * v1, 0.5 * (v0 * v0 + v1 * v1) + aMax * L));
      durationSec = (vPeak - v0) / aMax + (vPeak - v1) / aMax;
    }

    totalCycleTimeSec += durationSec;
    segments.push({
      segmentIndex: i,
      lengthMM: L,
      entryVelocityMMPerSec: v0,
      exitVelocityMMPerSec: v1,
      peakVelocityMMPerSec: vPeak,
      durationSec,
    });
  }

  const junctions: LookAheadJunction[] = [];
  for (let i = 0; i < n; i++) {
    junctions.push({
      index: i,
      point: waypoints[i],
      deflectionAngleDeg: deflections[i],
      blendRadiusMM: blendRadii[i],
      maxCornerVelocityMMPerSec: cornerCaps[i],
      plannedVelocityMMPerSec: vPlan[i],
    });
  }

  const averageFeedMMPerSec = totalCycleTimeSec > 1e-12 ? totalPathLengthMM / totalCycleTimeSec : 0;
  return {
    totalPathLengthMM,
    totalCycleTimeSec,
    averageFeedMMPerSec,
    feedEfficiencyPercent: (averageFeedMMPerSec / vCmd) * 100,
    junctions,
    segments,
  };
}

// Procedural analytical studio softbox IBL for `renderStyle: 'product'`.
// Evaluated directly in WGSL with roughness-widened lobe edges and dark negative-fill studio walls
// so bare metals catch crisp softbox reflections and satin painted polymers hold rich tonal gradients.

export const productStudioWGSL = /* wgsl */ `
/** True when the frame requests industrial product-photo PBR lighting (shadowActive.z bit 16). */
fn productStyle() -> bool { return ((frame.shadowActive.z >> 16u) & 1u) != 0u; }

/** Angular rectangular softbox panel evaluated on the unit sphere around orthonormal direction axes. */
fn softboxPanel(dir: vec3f, center: vec3f, right: vec3f, halfW: f32, halfH: f32, rough: f32) -> f32 {
  let facing = dot(dir, center);
  if (facing <= -0.35) { return 0.0; }
  let upAxis = cross(center, right);
  // Project onto the panel tangent plane so grazing directions widen smoothly without atan2 seams.
  let u = abs(dot(dir, right));
  let v = abs(dot(dir, upAxis));
  let angU = atan2(u, max(facing, 1e-4));
  let angV = atan2(v, max(facing, 1e-4));
  let feather = 0.09 + rough * 0.42 + rough * rough * 0.95;
  let w = 1.0 - smoothstep(halfW, halfW + feather, angU);
  let h = 1.0 - smoothstep(halfH, halfH + feather, angV);
  // Energy-conservation attenuation as the GGX lobe widens past the panel's solid angle.
  let panelArea = max(halfW * halfH, 0.02);
  let energy = panelArea / (panelArea + rough * rough * 0.65);
  return w * h * energy * smoothstep(-0.25, 0.15, facing);
}

/**
 * Orthonormal studio basis anchored to the active world up axis (+Z by default) and the camera's
 * horizontal view bearing so key/fill/rim softboxes always sculpt the visible hero silhouette.
 */
struct StudioBasis { right: vec3f, fwd: vec3f, up: vec3f }
fn studioBasis() -> StudioBasis {
  let up = normalize(frame.up.xyz);
  let camFwd = normalize(frame.forward.xyz);
  var hFwd = camFwd - up * dot(camFwd, up);
  if (dot(hFwd, hFwd) < 1e-6) {
    hFwd = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(up.x) < 0.9);
    hFwd = hFwd - up * dot(hFwd, up);
  }
  let fwd = normalize(hFwd);
  let right = normalize(cross(fwd, up));
  return StudioBasis(right, fwd, up);
}

/** Analytical studio softbox environment radiance for a reflection ray d at roughness rough. */
fn productStudioEnv(d: vec3f, rough: f32) -> vec3f {
  let b = studioBasis();
  let elev = dot(d, b.up);
  // Cyclorama dome with balanced studio negative-fill bands so metals read silky silver at all angles.
  let horizon = 1.0 - smoothstep(0.0, 0.34 + rough * 0.36, abs(elev));
  let skyCol = mix(vec3f(0.18, 0.20, 0.24), vec3f(0.40, 0.43, 0.48), smoothstep(0.08, 0.88, elev));
  let floorCol = mix(vec3f(0.16, 0.165, 0.18), vec3f(0.28, 0.295, 0.32), smoothstep(-0.75, -0.02, elev));
  var env = select(floorCol, skyCol, elev >= 0.0);
  // Controlled negative-fill studio flags around the horizon for crisp metallic bevel separation without dead black sides.
  env = mix(env, vec3f(0.10, 0.115, 0.14), horizon * 0.44);

  // 1. Overhead-left rectangular key softbox (deliberately off the camera vertical plane so front-tilted
  //    silver plates catch sculpted mid-silver gradients with bright bevel edges instead of clipping white).
  let keyDir = normalize(-b.fwd * 0.24 - b.right * 0.62 + b.up * 0.74);
  let keyRight = normalize(cross(keyDir, b.up));
  env += vec3f(1.0, 0.975, 0.94) * 1.38 * softboxPanel(d, keyDir, keyRight, 0.38, 0.26, rough);

  // 2. Left warm fill softbox (keeps amber side faces warm golden-ochre in both iso and orthographic views).
  let fillDir = normalize(-b.fwd * 0.32 - b.right * 0.88 + b.up * 0.34);
  let fillRight = normalize(cross(fillDir, b.up));
  env += vec3f(1.0, 0.935, 0.84) * 1.08 * softboxPanel(d, fillDir, fillRight, 0.36, 0.42, rough);

  // 3. Right cool rim softbox (angled off-axis so both iso and orthographic metals gleam evenly).
  let rimDir = normalize(-b.fwd * 0.22 + b.right * 0.90 + b.up * 0.37);
  let rimRight = normalize(cross(rimDir, b.up));
  env += vec3f(0.84, 0.91, 1.0) * 1.28 * softboxPanel(d, rimDir, rimRight, 0.26, 0.44, rough);

  // 4. High narrow accent strip (offset from dead-on center so flat front shins read medium satin silver).
  let stripDir = normalize(-b.fwd * 0.36 + b.right * 0.46 + b.up * 0.81);
  let stripRight = normalize(cross(stripDir, b.up));
  env += vec3f(0.95, 0.97, 1.0) * 0.62 * softboxPanel(d, stripDir, stripRight, 0.38, 0.10, rough);

  // 5. Rear-side overhead kicker strip for 360-degree top/rear metallic separation.
  let kickDir = normalize(b.fwd * 0.68 - b.right * 0.46 + b.up * 0.56);
  let kickRight = normalize(cross(kickDir, b.up));
  env += vec3f(0.94, 0.96, 1.0) * 0.78 * softboxPanel(d, kickDir, kickRight, 0.36, 0.13, rough);

  return env;
}

/** Smooth cosine-weighted diffuse studio irradiance aligned to the analytical softbox rig. */
fn productStudioIrradiance(n: vec3f) -> vec3f {
  let b = studioBasis();
  let keyDir = normalize(-b.fwd * 0.24 - b.right * 0.62 + b.up * 0.74);
  let fillDir = normalize(-b.fwd * 0.32 - b.right * 0.88 + b.up * 0.34);
  let rimDir = normalize(-b.fwd * 0.22 + b.right * 0.90 + b.up * 0.37);
  let upDot = dot(n, b.up);
  let hemi = mix(vec3f(0.28, 0.285, 0.30), vec3f(0.42, 0.44, 0.48), upDot * 0.5 + 0.5);
  let keyW = max(dot(n, keyDir), 0.0) * 0.24;
  let fillW = (dot(n, fillDir) * 0.5 + 0.5) * 0.24;
  let rimW = pow(max(dot(n, rimDir), 0.0), 1.35) * 0.24;
  return hemi + vec3f(1.0, 0.975, 0.94) * keyW + vec3f(1.0, 0.935, 0.84) * fillW + vec3f(0.84, 0.91, 1.0) * rimW;
}
`;

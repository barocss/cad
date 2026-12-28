// Procedural analytical studio softbox IBL for `renderStyle: 'product'`.
// Evaluated directly in WGSL with roughness-widened lobe edges and dark negative-fill studio walls
// so bare metals catch crisp softbox reflections and satin painted polymers hold rich tonal gradients.

export const productStudioWGSL = /* wgsl */ `
/** True when the frame requests industrial product-photo PBR lighting (shadowActive.z bit 16). */
fn productStyle() -> bool { return ((frame.shadowActive.z >> 16u) & 1u) != 0u; }
/** True when the frame requests warm-neutral industrial design softbox lighting (shadowActive.z bit 17). */
fn warmStudioStyle() -> bool { return ((frame.shadowActive.z >> 17u) & 1u) != 0u; }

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
  let warm = warmStudioStyle();
  if (warm) {
    // Warm-neutral #f4f3ef cyclorama dome with soft wrap-around diffuse fill and subtle neutral negative-fill flags.
    let horizon = 1.0 - smoothstep(0.0, 0.40 + rough * 0.42, abs(elev));
    let skyCol = mix(vec3f(0.18, 0.176, 0.168), vec3f(0.38, 0.372, 0.356), smoothstep(0.06, 0.90, elev));
    let floorCol = mix(vec3f(0.14, 0.136, 0.128), vec3f(0.26, 0.254, 0.242), smoothstep(-0.78, -0.02, elev));
    var env = mix(floorCol, skyCol, smoothstep(-0.10, 0.10, elev));
    env = mix(env, vec3f(0.085, 0.082, 0.078), horizon * 0.42);
    let softRough = rough * 1.15 + 0.04;
    let keyDir = normalize(-b.fwd * 0.28 - b.right * 0.60 + b.up * 0.75);
    let keyRight = normalize(cross(keyDir, b.up));
    env += vec3f(1.0, 0.985, 0.955) * 1.38 * softboxPanel(d, keyDir, keyRight, 0.38, 0.30, softRough);
    let fillDir = normalize(-b.fwd * 0.36 - b.right * 0.86 + b.up * 0.36);
    let fillRight = normalize(cross(fillDir, b.up));
    env += vec3f(0.995, 0.975, 0.945) * 0.78 * softboxPanel(d, fillDir, fillRight, 0.44, 0.46, softRough);
    let rimDir = normalize(-b.fwd * 0.24 + b.right * 0.88 + b.up * 0.40);
    let rimRight = normalize(cross(rimDir, b.up));
    env += vec3f(0.96, 0.955, 0.945) * 0.92 * softboxPanel(d, rimDir, rimRight, 0.34, 0.46, softRough);
    let stripDir = normalize(-b.fwd * 0.34 + b.right * 0.40 + b.up * 0.84);
    let stripRight = normalize(cross(stripDir, b.up));
    env += vec3f(1.0, 0.99, 0.968) * 0.62 * softboxPanel(d, stripDir, stripRight, 0.42, 0.14, softRough);
    let kickDir = normalize(b.fwd * 0.66 - b.right * 0.44 + b.up * 0.58);
    let kickRight = normalize(cross(kickDir, b.up));
    env += vec3f(0.985, 0.978, 0.962) * 0.56 * softboxPanel(d, kickDir, kickRight, 0.40, 0.18, softRough);
    return env;
  }
  // Cyclorama dome with deeper negative-fill studio bands so curved white holds sculpted gradients and metals gleam.
  let horizon = 1.0 - smoothstep(0.0, 0.36 + rough * 0.38, abs(elev));
  let skyCol = mix(vec3f(0.10, 0.115, 0.14), vec3f(0.27, 0.30, 0.35), smoothstep(0.08, 0.88, elev));
  let floorCol = mix(vec3f(0.09, 0.095, 0.11), vec3f(0.19, 0.20, 0.22), smoothstep(-0.75, -0.02, elev));
  var env = mix(floorCol, skyCol, smoothstep(-0.08, 0.08, elev));
  // Crisp negative-fill studio flags around the horizon separate curved white highlights and bare metallic bevels.
  env = mix(env, vec3f(0.055, 0.065, 0.08), horizon * 0.56);

  // 1. Overhead-left rectangular key softbox (tighter angle for crisp glossy specular reflections across curved forms).
  let keyDir = normalize(-b.fwd * 0.26 - b.right * 0.62 + b.up * 0.74);
  let keyRight = normalize(cross(keyDir, b.up));
  env += vec3f(1.0, 0.975, 0.94) * 1.55 * softboxPanel(d, keyDir, keyRight, 0.30, 0.22, rough);

  // 2. Left warm fill softbox (gentle warm rolloff across side curvature).
  let fillDir = normalize(-b.fwd * 0.32 - b.right * 0.88 + b.up * 0.34);
  let fillRight = normalize(cross(fillDir, b.up));
  env += vec3f(1.0, 0.93, 0.83) * 0.72 * softboxPanel(d, fillDir, fillRight, 0.34, 0.40, rough);

  // 3. Right cool rim softbox (carves cool silhouette separation on both white clearcoat and dark metals).
  let rimDir = normalize(-b.fwd * 0.22 + b.right * 0.90 + b.up * 0.37);
  let rimRight = normalize(cross(rimDir, b.up));
  env += vec3f(0.82, 0.90, 1.0) * 1.15 * softboxPanel(d, rimDir, rimRight, 0.24, 0.42, rough);

  // 4. High narrow accent strip (sharp automotive/industrial specular ribbon on curved hoods and domes).
  let stripDir = normalize(-b.fwd * 0.36 + b.right * 0.44 + b.up * 0.82);
  let stripRight = normalize(cross(stripDir, b.up));
  env += vec3f(0.95, 0.97, 1.0) * 0.78 * softboxPanel(d, stripDir, stripRight, 0.36, 0.08, rough);

  // 5. Rear-side overhead kicker strip for 360-degree top/rear metallic separation.
  let kickDir = normalize(b.fwd * 0.68 - b.right * 0.46 + b.up * 0.56);
  let kickRight = normalize(cross(kickDir, b.up));
  env += vec3f(0.94, 0.96, 1.0) * 0.66 * softboxPanel(d, kickDir, kickRight, 0.34, 0.12, rough);

  return env;
}

/** Smooth cosine-weighted diffuse studio irradiance aligned to the analytical softbox rig. */
fn productStudioIrradiance(n: vec3f) -> vec3f {
  let b = studioBasis();
  let keyDir = normalize(-b.fwd * 0.26 - b.right * 0.62 + b.up * 0.74);
  let fillDir = normalize(-b.fwd * 0.32 - b.right * 0.88 + b.up * 0.34);
  let rimDir = normalize(-b.fwd * 0.22 + b.right * 0.90 + b.up * 0.37);
  let upDot = dot(n, b.up);
  if (warmStudioStyle()) {
    let hemi = mix(vec3f(0.14, 0.136, 0.128), vec3f(0.28, 0.275, 0.264), upDot * 0.5 + 0.5);
    let keyW = max(dot(n, keyDir), 0.0) * 0.22;
    let fillW = pow(max(dot(n, fillDir) * 0.5 + 0.5, 0.0), 1.2) * 0.14;
    let rimW = pow(max(dot(n, rimDir), 0.0), 1.5) * 0.11;
    return hemi + vec3f(1.0, 0.985, 0.955) * keyW + vec3f(0.995, 0.975, 0.945) * fillW + vec3f(0.96, 0.955, 0.945) * rimW;
  }
  // Keep shadow side deep enough for bright painted white (#f2f4f8) to hold unmistakable form shading.
  let hemi = mix(vec3f(0.08, 0.085, 0.10), vec3f(0.19, 0.205, 0.235), upDot * 0.5 + 0.5);
  let keyW = max(dot(n, keyDir), 0.0) * 0.24;
  let fillW = pow(max(dot(n, fillDir) * 0.5 + 0.5, 0.0), 1.4) * 0.09;
  let rimW = pow(max(dot(n, rimDir), 0.0), 1.65) * 0.14;
  return hemi + vec3f(1.0, 0.975, 0.94) * keyW + vec3f(1.0, 0.93, 0.83) * fillW + vec3f(0.82, 0.90, 1.0) * rimW;
}
`;

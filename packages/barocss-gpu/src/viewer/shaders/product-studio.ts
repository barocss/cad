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
    // Studio-grade warm-neutral dome tuned to match path-trace studio-warm luminance without multi-bounce GI:
    // lifted cyclorama walls + front wrap keep dark satin metals (FRONT/SIDE/HERO) sculpted instead of crushed.
    let horizon = 1.0 - smoothstep(0.0, 0.36 + rough * 0.30, abs(elev));
    let skyCol = mix(vec3f(0.11, 0.107, 0.102), vec3f(0.22, 0.214, 0.205), smoothstep(0.06, 0.90, elev));
    let floorCol = mix(vec3f(0.09, 0.087, 0.081), vec3f(0.18, 0.174, 0.164), smoothstep(-0.75, -0.02, elev));
    var env = mix(floorCol, skyCol, smoothstep(-0.08, 0.08, elev));
    env = mix(env, vec3f(0.042, 0.040, 0.038), horizon * 0.56);
    // 1. Overhead-left key softbox (primary sculpted satin wrap).
    let keyDir = normalize(-b.fwd * 0.28 - b.right * 0.56 + b.up * 0.78);
    let keyRight = normalize(cross(keyDir, b.up));
    env += vec3f(1.0, 0.985, 0.96) * 4.2 * softboxPanel(d, keyDir, keyRight, 0.30, 0.21, rough);
    // 2. Overhead broad satin ribbon strip (smooth highlight sweep across barrels, collars, and +Z panels).
    let stripDir = normalize(-b.fwd * 0.16 + b.right * 0.08 + b.up * 0.98);
    let stripRight = b.right;
    env += vec3f(1.0, 0.992, 0.975) * 4.8 * softboxPanel(d, stripDir, stripRight, 0.58, 0.15, rough);
    // 3. Right warm-neutral side fill & rim softbox (keeps flat dials luminous & carves 4-quadrant turned sheen).
    let rimDir = normalize(-b.fwd * 0.22 + b.right * 0.88 + b.up * 0.38);
    let rimRight = normalize(cross(rimDir, b.up));
    env += vec3f(1.04, 0.99, 0.92) * 3.9 * softboxPanel(d, rimDir, rimRight, 0.28, 0.40, rough);
    // 4. Front-left warm fill card (gentle gradient separated from key by soft negative fill).
    let fillDir = normalize(-b.fwd * 0.38 - b.right * 0.86 + b.up * 0.32);
    let fillRight = normalize(cross(fillDir, b.up));
    env += vec3f(1.03, 0.98, 0.92) * 2.4 * softboxPanel(d, fillDir, fillRight, 0.32, 0.36, rough);
    // 5. Split off-axis rear-overhead flank kickers (illuminate +Z satin aluminum & turned butterfly while carving a negative-fill valley across +Z smooth OLED reflections, #6145).
    let kickLDir = normalize(b.fwd * 0.50 - b.right * 0.52 + b.up * 0.70);
    let kickLRight = normalize(cross(kickLDir, b.up));
    env += vec3f(0.99, 0.985, 0.97) * 4.4 * softboxPanel(d, kickLDir, kickLRight, 0.20, 0.26, rough);
    let kickRDir = normalize(b.fwd * 0.50 + b.right * 0.52 + b.up * 0.70);
    let kickRRight = normalize(cross(kickRDir, b.up));
    env += vec3f(0.99, 0.985, 0.97) * 4.4 * softboxPanel(d, kickRDir, kickRRight, 0.20, 0.26, rough);
    // 6. Front restrained studio wrap (keeps -Y front aluminum below +Z top while preserving dark butterfly valleys).
    let frontDir = normalize(-b.fwd * 0.88 - b.right * 0.22 + b.up * 0.42);
    let frontRight = normalize(cross(frontDir, b.up));
    env += vec3f(1.02, 0.99, 0.94) * 1.15 * softboxPanel(d, frontDir, frontRight, 0.28, 0.18, rough);
    // 7. Subtle warm lower tabletop bounce card illuminating downward-tilted metal reflections & turned lobes.
    let bounceDir = normalize(-b.fwd * 0.55 + b.right * 0.68 - b.up * 0.32);
    let bounceRight = normalize(cross(bounceDir, b.up));
    env += vec3f(1.04, 0.99, 0.92) * 1.35 * softboxPanel(d, bounceDir, bounceRight, 0.36, 0.22, rough);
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
    let hemi = mix(vec3f(0.13, 0.126, 0.120), vec3f(0.26, 0.254, 0.244), upDot * 0.5 + 0.5);
    let keyW = max(dot(n, keyDir), 0.0) * 0.30;
    let fillW = pow(max(dot(n, fillDir) * 0.5 + 0.5, 0.0), 1.35) * 0.15;
    let rimW = pow(max(dot(n, rimDir), 0.0), 1.5) * 0.21;
    return hemi + vec3f(1.0, 0.985, 0.96) * keyW + vec3f(0.99, 0.965, 0.93) * fillW + vec3f(0.95, 0.96, 0.97) * rimW;
  }
  // Keep shadow side deep enough for bright painted white (#f2f4f8) to hold unmistakable form shading.
  let hemi = mix(vec3f(0.08, 0.085, 0.10), vec3f(0.19, 0.205, 0.235), upDot * 0.5 + 0.5);
  let keyW = max(dot(n, keyDir), 0.0) * 0.24;
  let fillW = pow(max(dot(n, fillDir) * 0.5 + 0.5, 0.0), 1.4) * 0.09;
  let rimW = pow(max(dot(n, rimDir), 0.0), 1.65) * 0.14;
  return hemi + vec3f(1.0, 0.975, 0.94) * keyW + vec3f(1.0, 0.93, 0.83) * fillW + vec3f(0.82, 0.90, 1.0) * rimW;
}
`;

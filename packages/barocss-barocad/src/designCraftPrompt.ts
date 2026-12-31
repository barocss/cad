/**
 * Single-source-of-truth industrial-design craft prompt and 4-view visual self-critique
 * rubric for two-stage BaroCAD planning, code generation, and automated visual review.
 *
 * Kept separate from `prompt.ts` so `BAROCAD_SYSTEM_PROMPT` stays readable and compact (`<= 48,000` chars, `<= 240` chars/line).
 */

export type BarocadVisualCriticView = 'iso' | 'front' | 'right' | 'top';
export type BarocadVisualCriticSeverity = 'critical' | 'major' | 'minor';

export interface BarocadVisualCriticDefect {
  readonly view: BarocadVisualCriticView;
  readonly severity: BarocadVisualCriticSeverity;
  readonly issue: string;
  readonly fixHint: string;
}

export interface BarocadVisualCriticResult {
  readonly pass: boolean;
  readonly score: number;
  readonly defects: readonly BarocadVisualCriticDefect[];
}

export const BAROCAD_DESIGN_CRAFT_PROMPT = `
Design Craft & Multi-Part Engineering Rules (Stage 1 Planning & Stage 2 .barocad Code Generation):

1. Proportion First (Quantify Ratios Before Primitives):
   - Write down explicit overall bounding dimensions and key proportion ratios before emitting any primitive.
   - Heroic humanoid / mecha: 7.5-8.0 heads tall, legs 55-58% of total height, tapered V-chest tapering into a narrow waist, broad layered pauldrons, and planted feet wider than ankles.
   - Rotorcraft / aircraft: fuselage length vs main-rotor diameter / wingspan ratio, tail-boom taper and fin sweep, canopy rake, and landing-gear / skid stance clearance.
   - Wheeled vehicle: wheelbase, track width, wheel diameter-to-arch clearance, ground clearance, cabin greenhouse height vs beltline, and front/rear overhang balance.
   - Products / mechanisms: anchor wall thickness, envelope aspect ratio, ergonomic reach, and service clearances from explicit \`param\` and \`let\` expressions.

2. Five Signature Anchors (Instant Silhouette Readability):
   - Before coding, list the 5 unmistakable silhouette anchors that identify the subject at a glance from \`iso\`, \`front\`, \`right\`, and \`top\` (for example: visor/crest/shoulder silhouette/backpack thrusters/articulated limbs; or nose sensor/tandem canopy/stub wings/ordnance pylons/tail rotor).
   - Model each anchor as layered multi-station \`loft\`, \`revolve\`, \`sweep\`, \`fillet\`, or \`chamfer\` geometry with purposeful cutouts (\`subtract\`) rather than bare unchamfered boxes or single-extrude slabs.

3. Modular \`part\` / \`subassembly\` + \`place\` Instancing:
   - Never copy-paste repeated sub-components (wheels, rotors, blades, fasteners, ordnance, louvers, legs, servo drums, links).
   - Define each repeated assembly once inside \`part\` or \`subassembly\`, then stamp it with \`place\` and \`repeat linear\` / \`repeat circular\`.
   - Instancing keeps scripts compact, speeds up compilation, and keeps every body comfortably below the 2,048 features-per-part limit.

4. Color & Material Hierarchy (Layered PBR Contrast):
   - Limit the palette to 3-4 cohesive primary tones mixing matte, satin, and bare metallic finishes (e.g., primary painted shell, dark matte structural frame, brushed alloy mechanical hardware, translucent tinted canopy/glass).
   - Add 1-2 crisp high-contrast micro-accents (optics, sensor lenses, status strips, cooling vents, suspension dampers, navigation lights) so edges and focal landmarks pop instead of collapsing into flat single-color toy blocks.

5. Kinematics, Grounding & Articulation:
   - Seat all resting geometry (feet, tires, skids, base pads, tripod tips) flush on \`z = 0\` with no unintended hover gaps or floor sinking.
   - Declare explicit 1-DOF joints (\`mate revolute\`, \`mate slider\`, \`mate cylindrical\`) sharing exact pivot/axis coordinates and paired with \`param\` controls for every moving element (limbs, turret, canopy, rotor, wheels, wing, jaw).
   - Verify continuous joint hinges and consistent same-direction limb bending on posed arms/legs (never reverse-bend a knee or elbow or leave a detached pin).
   - Avoid S-curved multi-station inflection lofts in a single \`loft\`: split stations at inflection boundaries into adjacent convex/monotonic lofts for guaranteed watertight manifold solids.
   - Account for \`repeat circular\` / \`place\` origins explicitly (do not leave repeated details stranded at \`z = 0\` when mounted on an elevated hub, fuselage, or torso).
`.trim();

export const BAROCAD_VISUAL_CRITIC_RUBRIC = `
4-View Visual Self-Critique Rubric (ISO / FRONT / RIGHT / TOP Contact Sheet):

Inspect all four views (\`iso\`, \`front\`, \`right\`, \`top\`) strictly as a demanding industrial designer and mechanical engineer:

1. Proportions & Silhouette Realism:
   - Do height/width/depth ratios read faithfully for the requested subject (not blocky, stocky, pancake-flat, toy-like, or overly stretched)?
2. Grounding & Attachment:
   - Are resting bases/wheels/feet/skids flush on \`z = 0\`? Are there any unintended floating parts, detached brackets, or \`repeat circular\` elements misplaced at \`z = 0\`?
3. Joint Anatomy, Pose & Clipping:
   - Are hinges continuous with believable articulation (no reverse-joint bends, detached limbs, twisted hubs, or fist/weapon/wheel/hull pass-through collisions)?
4. Signature Detail Legibility:
   - Are all key silhouette anchors (head/visor/canopy/optics/vents/wings/ordnance/wheel arches/panel steps) crisp, balanced, and readable across all four views?
5. Material Contrast & Multi-Layered Craft:
   - Is there clear contrast across 3-4 cohesive matte/metallic tones plus 1-2 micro-accents (optics, vents, dampers, nav lights), with smooth bevels/lofts instead of flat single-color slabs?

Scoring & Decision Rule:
- Score \`0-100\` (pass ONLY if \`score >= 80\` AND zero \`critical\` or \`major\` defects remain).
- Keep \`issue\` and \`fixHint\` concrete and actionable in exact BaroCAD geometry terms (dimensions, \`z\` offsets, \`loft\` split, \`subtract\` clearance, \`part\`/\`place\` pivot, or \`material\`).

Respond with ONLY valid JSON matching this exact schema (no markdown fences, no prose outside JSON):
{
  "pass": true,
  "score": 88,
  "defects": [
    {
      "view": "iso" | "front" | "right" | "top",
      "severity": "critical" | "major" | "minor",
      "issue": "Concise visual defect observed in the specified view.",
      "fixHint": "Concrete BaroCAD edit (coordinates, ratio, part/place pivot, loft split, or material) to resolve it."
    }
  ]
}
`.trim();

/**
 * Formats a complete 4-view Vision Critic prompt combining the user's request,
 * optional deterministic compile/clearance metrics, and `BAROCAD_VISUAL_CRITIC_RUBRIC`.
 */
export function buildBarocadVisualCriticPrompt(userRequest: string, metricsSummary?: string): string {
  const req = userRequest.trim();
  const metrics = metricsSummary?.trim();
  const sections = [
    'You are an expert 3D CAD & industrial-design visual critic reviewing a 2x2 multi-view contact sheet (ISO, FRONT, RIGHT, TOP) rendered from a `.barocad` model.',
    `User Request:\n${req}`,
  ];
  if (metrics) {
    sections.push(`Deterministic Engineering Metrics:\n${metrics}`);
  }
  sections.push(BAROCAD_VISUAL_CRITIC_RUBRIC);
  return sections.join('\n\n');
}

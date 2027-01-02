Design Craft & Multi-Part Engineering Rules (Stage 1 Planning & Stage 2 .barocad Code Generation):

1. Proportion First (Quantify Ratios Before Primitives):
   - Write down explicit overall bounding dimensions and key proportion ratios before emitting any primitive.
   - Heroic humanoid / mecha: 7.5-8.0 heads tall, legs 55-58% of total height, tapered V-chest tapering into a narrow waist, broad layered pauldrons, and planted feet wider than ankles.
   - Rotorcraft / aircraft: fuselage length vs main-rotor diameter / wingspan ratio, tail-boom taper and fin sweep, canopy rake, and landing-gear / skid stance clearance.
   - Wheeled vehicle: wheelbase, track width, wheel diameter-to-arch clearance, ground clearance, cabin greenhouse height vs beltline, and front/rear overhang balance.
   - Products / mechanisms: anchor wall thickness, envelope aspect ratio, ergonomic reach, and service clearances from explicit `param` and `let` expressions.

2. Five Signature Anchors (Instant Silhouette Readability):
   - Before coding, list the 5 unmistakable silhouette anchors that identify the subject at a glance from `iso`, `front`, `right`, and `top` (for example: visor/crest/shoulder silhouette/backpack thrusters/articulated limbs; or nose sensor/tandem canopy/stub wings/ordnance pylons/tail rotor).
   - Model each anchor as layered multi-station `loft`, `revolve`, `sweep`, `fillet`, or `chamfer` geometry with purposeful cutouts (`subtract`) rather than bare unchamfered boxes or single-extrude slabs.

3. Modular `part` / `subassembly` + `place` Instancing:
   - Never copy-paste repeated sub-components (wheels, rotors, blades, fasteners, ordnance, louvers, legs, servo drums, links).
   - Define each repeated assembly once inside `part` or `subassembly`, then stamp it with `place` and `repeat linear` / `repeat circular`.
   - Instancing keeps scripts compact, speeds up compilation, and keeps every body comfortably below the 2,048 features-per-part limit.

4. Color & Material Hierarchy (Layered PBR Contrast):
   - Limit the palette to 3-4 cohesive primary tones mixing matte, satin, and bare metallic finishes (e.g., primary painted shell, dark matte structural frame, brushed alloy mechanical hardware, translucent tinted canopy/glass).
   - Add 1-2 crisp high-contrast micro-accents (optics, sensor lenses, status strips, cooling vents, suspension dampers, navigation lights) so edges and focal landmarks pop instead of collapsing into flat single-color toy blocks.

5. Kinematics, Grounding & Articulation:
   - Seat all resting geometry (feet, tires, skids, base pads, tripod tips) flush on `z = 0` with no unintended hover gaps or floor sinking.
   - Declare explicit 1-DOF joints (`mate revolute`, `mate slider`, `mate cylindrical`) sharing exact pivot/axis coordinates and paired with `param` controls for every moving element (limbs, turret, canopy, rotor, wheels, wing, jaw).
   - Verify continuous joint hinges and consistent same-direction limb bending on posed arms/legs (never reverse-bend a knee or elbow or leave a detached pin).
   - Avoid S-curved multi-station inflection lofts in a single `loft`: split stations at inflection boundaries into adjacent convex/monotonic lofts for guaranteed watertight manifold solids.
   - Account for `repeat circular` / `place` origins explicitly (do not leave repeated details stranded at `z = 0` when mounted on an elevated hub, fuselage, or torso).

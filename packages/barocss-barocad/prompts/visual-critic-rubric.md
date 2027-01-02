4-View Visual Self-Critique Rubric (ISO / FRONT / RIGHT / TOP Contact Sheet):

Inspect all four views (`iso`, `front`, `right`, `top`) strictly as a demanding industrial designer and mechanical engineer:

1. Proportions & Silhouette Realism:
   - Do height/width/depth ratios read faithfully for the requested subject (not blocky, stocky, pancake-flat, toy-like, or overly stretched)?
2. Grounding & Attachment:
   - Are resting bases/wheels/feet/skids flush on `z = 0`? Are there any unintended floating parts, detached brackets, or `repeat circular` elements misplaced at `z = 0`?
3. Joint Anatomy, Pose & Clipping:
   - Are hinges continuous with believable articulation (no reverse-joint bends, detached limbs, twisted hubs, or fist/weapon/wheel/hull pass-through collisions)?
4. Signature Detail Legibility:
   - Are all key silhouette anchors (head/visor/canopy/optics/vents/wings/ordnance/wheel arches/panel steps) crisp, balanced, and readable across all four views?
5. Material Contrast & Multi-Layered Craft:
   - Is there clear contrast across 3-4 cohesive matte/metallic tones plus 1-2 micro-accents (optics, vents, dampers, nav lights), with smooth bevels/lofts instead of flat single-color slabs?

Scoring & Decision Rule:
- Score `0-100` (pass ONLY if `score >= 80` AND zero `critical` or `major` defects remain).
- Keep `issue` and `fixHint` concrete and actionable in exact BaroCAD geometry terms (dimensions, `z` offsets, `loft` split, `subtract` clearance, `part`/`place` pivot, or `material`).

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

/**
 * Document-level PBR material & per-face vertex-color resolver for GLB exports (#4066).
 *
 * Resolution precedence for each evaluated `BodyResult`:
 *   1. `doc.render.appearances[body.key]` (explicit Render PBR appearance: color, metallic, roughness, opacity, twoSided, cutout)
 *   2. `doc.bodies[body.key]` (`color`, `opacity`, `ghost`, `material`, `faces`)
 *   3. Physical material library preset (`doc.render.materials[body.key]` or `doc.bodies[body.key].material`)
 *   4. `doc.render.defaultAppearance` (when `doc.render` is authored on the document)
 *   5. Fixed fallback (`DEFAULT_STUDIO_GLB_MATERIAL`: `[0.72, 0.75, 0.79, 1]`, metallic `0.2`, roughness `0.55`)
 *      whenever the document specifies NO materials, appearances, or body colors.
 */
import {
  aggregateGlbUvReports,
  analyzeGlbUvQuality,
  DEFAULT_STUDIO_GLB_MATERIAL,
  generateGlbUvAtlas,
  hexToLinearRgba,
  resolveGlbPbrMaterial,
  srgbChannelToLinear,
  type GlbPbrMaterialInput,
  type GlbPbrMaterialOutput,
  type GlbUvAtlasResult,
  type GlbUvFaceHint,
  type GlbUvReport,
  type GlbUvUnwrapInput,
} from '@barocss/cad-interop/glb';
import { materialData } from '../doc/materials';
import type { StudioDoc } from '../doc/types';
import type { BodyResult } from '../engine/evaluate';

export {
  aggregateGlbUvReports,
  analyzeGlbUvQuality,
  DEFAULT_STUDIO_GLB_MATERIAL,
  generateGlbUvAtlas,
  hexToLinearRgba,
  resolveGlbPbrMaterial,
  srgbChannelToLinear,
  type GlbPbrMaterialInput,
  type GlbPbrMaterialOutput,
  type GlbUvAtlasResult,
  type GlbUvFaceHint,
  type GlbUvReport,
  type GlbUvUnwrapInput,
};

interface MaterialPbrPreset {
  readonly color: string;
  readonly metallic: number;
  readonly roughness: number;
}

const MATERIAL_PBR_PRESETS: Readonly<Record<string, MaterialPbrPreset>> = Object.freeze({
  aluminium: { color: '#c4cad2', metallic: 0.9, roughness: 0.32 },
  aluminum: { color: '#c4cad2', metallic: 0.9, roughness: 0.32 },
  steel: { color: '#9ea5ae', metallic: 0.88, roughness: 0.36 },
  stainless: { color: '#cfd4da', metallic: 0.92, roughness: 0.28 },
  iron: { color: '#6b6f75', metallic: 0.82, roughness: 0.48 },
  copper: { color: '#c87552', metallic: 0.95, roughness: 0.28 },
  brass: { color: '#c9a653', metallic: 0.92, roughness: 0.3 },
  bronze: { color: '#9e7544', metallic: 0.88, roughness: 0.36 },
  titanium: { color: '#8f939a', metallic: 0.9, roughness: 0.34 },
  zinc: { color: '#aeb5bc', metallic: 0.85, roughness: 0.38 },
  magnesium: { color: '#bcc2c9', metallic: 0.85, roughness: 0.38 },
  abs: { color: '#d8dde3', metallic: 0.0, roughness: 0.45 },
  pla: { color: '#dde2e8', metallic: 0.0, roughness: 0.5 },
  petg: { color: '#d4dce3', metallic: 0.0, roughness: 0.38 },
  nylon: { color: '#e0ddd4', metallic: 0.0, roughness: 0.55 },
  polycarbonate: { color: '#e6ecf2', metallic: 0.0, roughness: 0.25 },
  pom: { color: '#e5e7eb', metallic: 0.0, roughness: 0.4 },
  delrin: { color: '#e5e7eb', metallic: 0.0, roughness: 0.4 },
  polypropylene: { color: '#dce0e5', metallic: 0.0, roughness: 0.52 },
  tpu: { color: '#454a52', metallic: 0.0, roughness: 0.65 },
  rubber: { color: '#33363b', metallic: 0.0, roughness: 0.78 },
  silicone: { color: '#c8cfd6', metallic: 0.0, roughness: 0.62 },
});

function lookupPhysicalMaterialPreset(materialId: string | undefined): MaterialPbrPreset | null {
  if (!materialId || typeof materialId !== 'string') return null;
  const trimmed = materialId.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (Object.hasOwn(MATERIAL_PBR_PRESETS, lower)) return MATERIAL_PBR_PRESETS[lower];
  for (const [key, preset] of Object.entries(MATERIAL_PBR_PRESETS)) {
    if (lower.includes(key)) return preset;
  }
  const data = materialData(trimmed) ?? materialData(lower);
  if (data) {
    if (data.family === 'metal') {
      if (data.castFamily && Object.hasOwn(MATERIAL_PBR_PRESETS, data.castFamily)) {
        return MATERIAL_PBR_PRESETS[data.castFamily];
      }
      return { color: '#b4bcc6', metallic: 0.88, roughness: 0.35 };
    }
    return { color: '#d6dbe1', metallic: 0.0, roughness: 0.5 };
  }
  return null;
}

export interface ResolvedStudioBodyGlbMaterial {
  readonly material: GlbPbrMaterialOutput;
  readonly materialSource: 'appearance' | 'body-look' | 'physical-material' | 'default-appearance' | 'fallback';
  /** Present when per-face colors (`doc.bodies[key].faces`) exist: 4 linear RGBA floats per triangle. */
  readonly triangleColors?: Float32Array;
  readonly hasPerFaceColors: boolean;
}

/**
 * Resolve glTF 2.0 PBR material and optional per-triangle linear RGBA vertex colors (`COLOR_0`)
 * for one evaluated `BodyResult` in a `StudioDoc` (#4066).
 */
export function resolveStudioBodyGlbMaterial(
  doc: StudioDoc,
  body: BodyResult,
): ResolvedStudioBodyGlbMaterial {
  const appearance = doc.render?.appearances?.[body.key];
  const bodyLook = doc.bodies?.[body.key];
  const materialId = doc.render?.materials?.[body.key] ?? bodyLook?.material;
  const physicalPreset = lookupPhysicalMaterialPreset(materialId);
  const defaultAppearance = doc.render?.defaultAppearance;

  let materialSource: ResolvedStudioBodyGlbMaterial['materialSource'] = 'fallback';
  let input: GlbPbrMaterialInput | null = null;

  if (appearance) {
    materialSource = 'appearance';
    const cutout = typeof appearance.cutout === 'number' && Number.isFinite(appearance.cutout) && appearance.cutout > 0
      ? appearance.cutout
      : undefined;
    input = {
      name: `${body.key}_material`,
      color: appearance.color,
      metallic: appearance.metallic,
      roughness: appearance.roughness,
      opacity: appearance.opacity,
      ...(appearance.twoSided ? { doubleSided: true } : {}),
      ...(cutout !== undefined ? { alphaMode: 'MASK', alphaCutoff: cutout } : {}),
    };
  } else if (bodyLook?.color || bodyLook?.opacity !== undefined || bodyLook?.ghost || physicalPreset) {
    materialSource = bodyLook?.color || bodyLook?.opacity !== undefined || bodyLook?.ghost
      ? 'body-look'
      : 'physical-material';
    const effectiveOpacity = bodyLook?.ghost
      ? Math.min(typeof bodyLook.opacity === 'number' && Number.isFinite(bodyLook.opacity) ? bodyLook.opacity : 0.28, 0.28)
      : bodyLook?.opacity;
    input = {
      name: materialId ? `${body.key}_${materialId}` : `${body.key}_material`,
      ...(bodyLook?.color ? { color: bodyLook.color } : physicalPreset ? { color: physicalPreset.color } : {}),
      ...(physicalPreset ? { metallic: physicalPreset.metallic, roughness: physicalPreset.roughness } : {}),
      ...(effectiveOpacity !== undefined ? { opacity: effectiveOpacity } : {}),
    };
  } else if (defaultAppearance) {
    materialSource = 'default-appearance';
    input = {
      name: `${body.key}_material`,
      color: defaultAppearance.color,
      metallic: defaultAppearance.metallic,
      roughness: defaultAppearance.roughness,
      opacity: defaultAppearance.opacity,
      ...(defaultAppearance.twoSided ? { doubleSided: true } : {}),
    };
  }

  let resolved = resolveGlbPbrMaterial(input, DEFAULT_STUDIO_GLB_MATERIAL, `${body.key}_material`);

  // Per-face painted colors (`doc.bodies[key].faces`) -> linear RGBA per triangle baked into COLOR_0.
  const faceColorMap = bodyLook?.faces;
  const faceOfVertex = body.mesh.faceOfVertex;
  const faces = body.mesh.faces;
  const indices = body.mesh.indices;
  const triCount = Math.floor(indices.length / 3);

  let triangleColors: Float32Array | undefined;
  let hasPerFaceColors = false;

  if (
    faceColorMap
    && typeof faceColorMap === 'object'
    && Object.keys(faceColorMap).length > 0
    && faceOfVertex
    && faceOfVertex.length > 0
    && faces
    && faces.length > 0
    && triCount > 0
  ) {
    const faceIndexToRgba = new Map<number, [number, number, number, number]>();
    for (const face of faces) {
      const hex = (face.name && Object.hasOwn(faceColorMap, face.name) ? faceColorMap[face.name] : undefined)
        ?? (face.id && Object.hasOwn(faceColorMap, face.id) ? faceColorMap[face.id] : undefined)
        ?? (Object.hasOwn(faceColorMap, String(face.index)) ? faceColorMap[String(face.index)] : undefined);
      if (hex) {
        const rgba = hexToLinearRgba(hex, resolved.pbrMetallicRoughness.baseColorFactor[3]);
        if (rgba) faceIndexToRgba.set(face.index, rgba);
      }
    }

    if (faceIndexToRgba.size > 0) {
      hasPerFaceColors = true;
      const baseRgba = resolved.pbrMetallicRoughness.baseColorFactor;
      triangleColors = new Float32Array(triCount * 4);
      for (let t = 0; t < triCount; t++) {
        const i0 = indices[t * 3];
        const i1 = indices[t * 3 + 1];
        const i2 = indices[t * 3 + 2];
        const f0 = Math.round(faceOfVertex[i0] ?? -1);
        const f1 = Math.round(faceOfVertex[i1] ?? -1);
        const f2 = Math.round(faceOfVertex[i2] ?? -1);
        const faceIdx = f0 === f1 || f0 === f2 ? f0 : f1 === f2 ? f1 : f0;
        const c = faceIndexToRgba.get(faceIdx) ?? baseRgba;
        triangleColors[t * 4] = c[0];
        triangleColors[t * 4 + 1] = c[1];
        triangleColors[t * 4 + 2] = c[2];
        triangleColors[t * 4 + 3] = c[3];
      }
      // In glTF 2.0, COLOR_0 multiplies baseColorFactor: neutralize RGB to [1, 1, 1] so painted face colors render true.
      resolved = {
        ...resolved,
        pbrMetallicRoughness: {
          ...resolved.pbrMetallicRoughness,
          baseColorFactor: [1, 1, 1, 1],
        },
      };
    }
  }

  return {
    material: resolved,
    materialSource,
    ...(triangleColors ? { triangleColors } : {}),
    hasPerFaceColors,
  };
}

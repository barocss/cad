import { add, dist, scale, addScaled, clamp } from '../core/vec3.js';
import { lineCurve } from '../brep/brep-core.js';
import { regionBox, ringArea, type CurveRegion2 } from '../brep/curved-arrangement.js';
import type { Curve, Point, Surface } from '../types.js';
import { clipCellLoopToDomain, isCellStrictlyInsideClipDomain, loopBounds2D, makeBuiltinCellSegments, normalizeSketchCellProfile, offsetMixedLoopInward1to1, sampleMixedLoop2D, transformCellSegments, validateLatticeMinWeb, type LineOrArcSeg2, type NormalizedCellProfile2D } from './cell-grid-custom.js';
import { type CellGridShape, type CellGridClipMode, type CellGridInput, CELL_GRID_DEFAULT_MAX_CELLS, MIN_CELL_SIZE_MM, MIN_WALL_WIDTH_MM, MIN_DEPTH_MM, MIN_CORE_RADIUS_MM, BASE_SAFETY_INSET_MM, type XY, type ResolvedCellGridConfig, failCellGrid, finiteNumber, type BoundaryChecker2D, makeShapePolygon2D, type PlacedCell2D, usesExtendedCellGridPath, resolveLatticeSpec } from './cell-grid-profiles.js';

export function resolveCellGridConfig(input: CellGridInput): ResolvedCellGridConfig {
  if (!input || typeof input !== 'object') {
    failCellGrid('CELL_GRID_INPUT', 'cell-grid input object is required');
  }
  const { mode, cellShape } = input;
  if (mode !== 'raised' && mode !== 'cut') {
    failCellGrid('CELL_GRID_INPUT', `cell-grid mode must be 'raised' or 'cut'`);
  }
  if (
    cellShape !== 'diamond'
    && cellShape !== 'hex'
    && cellShape !== 'square'
    && cellShape !== 'circle'
    && cellShape !== 'sketch'
  ) {
    failCellGrid('CELL_GRID_INPUT', `cell-grid cellShape must be 'diamond', 'hex', 'square', 'circle', or 'sketch'`);
  }

  const clip: CellGridClipMode = input.clip === undefined ? 'whole' : input.clip;
  if (clip !== 'whole' && clip !== 'free') {
    failCellGrid('CELL_GRID_INPUT', `cell-grid clip must be 'whole' or 'free'`);
  }

  const stagger = input.stagger === undefined ? 0 : finiteNumber(input.stagger, 'stagger');
  if (!(stagger >= 0 && stagger <= 1)) {
    failCellGrid('CELL_GRID_PARAMETER', `stagger (${stagger}) must be within [0, 1]`);
  }
  const cellAngleDeg = input.cellAngle === undefined ? 0 : finiteNumber(input.cellAngle, 'cellAngle');
  if (input.flip !== undefined && typeof input.flip !== 'boolean') {
    failCellGrid('CELL_GRID_INPUT', 'cell-grid flip must be a boolean');
  }
  const flip = input.flip === true;

  const minClippedAreaRatio = input.minClippedAreaRatio === undefined
    ? 0.05
    : finiteNumber(input.minClippedAreaRatio, 'minClippedAreaRatio');
  if (!(minClippedAreaRatio >= 0 && minClippedAreaRatio < 1)) {
    failCellGrid('CELL_GRID_PARAMETER', `minClippedAreaRatio (${minClippedAreaRatio}) must be within [0, 1)`);
  }

  if (input.cellOrigin !== undefined) {
    if (
      !Array.isArray(input.cellOrigin)
      || input.cellOrigin.length !== 2
      || typeof input.cellOrigin[0] !== 'number'
      || typeof input.cellOrigin[1] !== 'number'
      || !Number.isFinite(input.cellOrigin[0])
      || !Number.isFinite(input.cellOrigin[1])
    ) {
      failCellGrid('CELL_GRID_PARAMETER', 'cellOrigin must be a finite [x, y] coordinate pair');
    }
  }

  const through = input.through === true;
  if (input.through !== undefined && typeof input.through !== 'boolean') {
    failCellGrid('CELL_GRID_INPUT', 'cell-grid through must be a boolean');
  }
  if (through && mode === 'raised') {
    failCellGrid('CELL_GRID_PARAMETER', `through=true is only supported when mode is 'cut', not 'raised'`);
  }

  let depth = 0;
  if (through) {
    if (input.depth !== undefined) {
      const d = finiteNumber(input.depth, 'depth');
      if (!(d >= MIN_DEPTH_MM)) {
        failCellGrid('CELL_GRID_PARAMETER', `depth (${d} mm) must be at least ${MIN_DEPTH_MM} mm when supplied`);
      }
      depth = d;
    }
  } else {
    if (input.depth === undefined) {
      failCellGrid('CELL_GRID_PARAMETER', `depth is required for ${mode} mode (unless through=true in cut mode)`);
    }
    depth = finiteNumber(input.depth, 'depth');
    if (!(depth >= MIN_DEPTH_MM)) {
      failCellGrid('CELL_GRID_PARAMETER', `depth (${depth} mm) must be at least ${MIN_DEPTH_MM} mm`);
    }
  }

  const wallCandidates: { label: string; value: number }[] = [];
  if (input.wallWidth !== undefined) wallCandidates.push({ label: 'wallWidth', value: finiteNumber(input.wallWidth, 'wallWidth') });
  if (input.ribWidth !== undefined) wallCandidates.push({ label: 'ribWidth', value: finiteNumber(input.ribWidth, 'ribWidth') });
  if (input.web !== undefined) wallCandidates.push({ label: 'web', value: finiteNumber(input.web, 'web') });
  for (let i = 0; i < wallCandidates.length; i++) {
    for (let j = i + 1; j < wallCandidates.length; j++) {
      const a = wallCandidates[i];
      const b = wallCandidates[j];
      if (Math.abs(a.value - b.value) > 1e-6 * Math.max(1, a.value, b.value)) {
        failCellGrid('CELL_GRID_PARAMETER', `conflicting ${a.label} (${a.value}) and ${b.label} (${b.value}); provide only one`);
      }
    }
  }

  const rawWall = wallCandidates.length > 0 ? wallCandidates[0].value : undefined;
  const rawPitch = input.pitch !== undefined ? finiteNumber(input.pitch, 'pitch') : undefined;
  const rawPitchX = input.pitchX !== undefined ? finiteNumber(input.pitchX, 'pitchX') : undefined;
  const rawPitchY = input.pitchY !== undefined ? finiteNumber(input.pitchY, 'pitchY') : undefined;
  const rawCell = input.cellSize !== undefined ? finiteNumber(input.cellSize, 'cellSize') : undefined;

  if (rawWall !== undefined && !(rawWall >= MIN_WALL_WIDTH_MM)) {
    failCellGrid('CELL_GRID_PARAMETER', `wallWidth (${rawWall} mm) must be at least ${MIN_WALL_WIDTH_MM} mm so adjacent cells do not merge`);
  }
  if (rawPitch !== undefined && !(rawPitch > MIN_CELL_SIZE_MM)) {
    failCellGrid('CELL_GRID_PARAMETER', `pitch (${rawPitch} mm) must be positive`);
  }
  if (rawPitchX !== undefined && !(rawPitchX > MIN_CELL_SIZE_MM)) {
    failCellGrid('CELL_GRID_PARAMETER', `pitchX (${rawPitchX} mm) must be positive`);
  }
  if (rawPitchY !== undefined && !(rawPitchY > MIN_CELL_SIZE_MM)) {
    failCellGrid('CELL_GRID_PARAMETER', `pitchY (${rawPitchY} mm) must be positive`);
  }
  if (rawCell !== undefined && !(rawCell >= MIN_CELL_SIZE_MM)) {
    failCellGrid('CELL_GRID_PARAMETER', `cellSize (${rawCell} mm) must be at least ${MIN_CELL_SIZE_MM} mm`);
  }

  const draftDeg = input.draft === undefined ? 0 : finiteNumber(input.draft, 'draft');
  if (!(draftDeg >= 0 && draftDeg < 45)) {
    failCellGrid('CELL_GRID_PARAMETER', `draft (${draftDeg}°) must be within [0, 45) degrees`);
  }
  const taperInset = (!through && draftDeg > 0) ? depth * Math.tan((draftDeg * Math.PI) / 180) : 0;

  const margin = input.margin === undefined ? 0 : finiteNumber(input.margin, 'margin');
  if (!(margin >= 0)) {
    failCellGrid('CELL_GRID_PARAMETER', `margin (${margin} mm) must be non-negative`);
  }

  const angleDeg = input.angle === undefined ? 0 : finiteNumber(input.angle, 'angle');
  const maxCells = input.maxCells === undefined ? CELL_GRID_DEFAULT_MAX_CELLS : input.maxCells;
  if (!Number.isInteger(maxCells) || maxCells < 1 || maxCells > CELL_GRID_DEFAULT_MAX_CELLS) {
    failCellGrid('CELL_GRID_PARAMETER', `maxCells must be an integer between 1 and ${CELL_GRID_DEFAULT_MAX_CELLS}`);
  }

  let pitch: number;
  let pitchX: number | undefined = rawPitchX;
  let pitchY: number | undefined = rawPitchY;
  let cellSize: number;
  let wallWidth: number;
  let customProfile: NormalizedCellProfile2D | null = null;
  let minWebClearanceMM: number | null = null;

  if (cellShape === 'sketch') {
    customProfile = normalizeSketchCellProfile(
      input.cellProfile ?? [],
      input.cellOrigin,
      input.cellSketchName,
      failCellGrid,
    );
    wallWidth = rawWall ?? MIN_WALL_WIDTH_MM;
    const cellAngleRad = (cellAngleDeg * Math.PI) / 180;
    const rotSegs = cellAngleRad === 0
      ? customProfile.segments
      : transformCellSegments(customProfile.segments, 0, 0, cellAngleRad, false);
    const rotB = loopBounds2D(rotSegs);
    let spanX = rotB.maxX - rotB.minX;
    let spanY = rotB.maxY - rotB.minY;
    if (flip) {
      const flipB = loopBounds2D(transformCellSegments(customProfile.segments, 0, 0, cellAngleRad, true));
      spanX = Math.max(spanX, flipB.maxX - flipB.minX);
      spanY = Math.max(spanY, flipB.maxY - flipB.minY);
    }
    const effPitchX = rawPitchX ?? rawPitch ?? (rawWall !== undefined ? spanX + rawWall : undefined);
    const effPitchY = rawPitchY ?? rawPitch ?? (rawWall !== undefined ? spanY + rawWall : undefined);
    if (effPitchX === undefined || effPitchY === undefined) {
      failCellGrid('CELL_GRID_PARAMETER', 'custom sketch cell-grid requires pitch, pitchX/pitchY, or web');
    }
    pitchX = effPitchX;
    pitchY = effPitchY;
    pitch = Math.min(effPitchX, effPitchY);
    cellSize = customProfile.nominalSize;

    // Fail-fast exact segment/arc minimum web validation BEFORE any B-rep work (#3861).
    minWebClearanceMM = validateLatticeMinWeb(
      customProfile.segments,
      customProfile.maxRadius,
      {
        pitchX: effPitchX,
        pitchY: effPitchY,
        stagger,
        shiftAxis: stagger > 0 ? 'x-on-odd-row' : 'none',
        cellAngleRad,
        flip,
        requiredWeb: wallWidth,
      },
      failCellGrid,
    );

    if (!through && taperInset > 0) {
      const capCheck = offsetMixedLoopInward1to1(customProfile.segments, taperInset, MIN_CORE_RADIUS_MM);
      if (!capCheck) {
        failCellGrid(
          'CELL_GRID_PARAMETER',
          `draft angle (${draftDeg}°) at depth ${depth} mm collapses or self-intersects custom sketch cell profile`,
        );
      }
    }
  } else {
    const effPitchMin = (rawPitchX !== undefined || rawPitchY !== undefined)
      ? Math.min(rawPitchX ?? rawPitch ?? Infinity, rawPitchY ?? rawPitch ?? Infinity)
      : rawPitch;

    if (rawCell !== undefined && rawWall !== undefined) {
      cellSize = rawCell;
      wallWidth = rawWall;
      pitch = cellSize + wallWidth;
      if (rawPitch !== undefined && rawPitchX === undefined && rawPitchY === undefined && Math.abs(rawPitch - pitch) > 1e-5 * Math.max(1, pitch)) {
        failCellGrid(
          'CELL_GRID_PARAMETER',
          `pitch (${rawPitch} mm) must match cellSize + wallWidth (${cellSize} + ${wallWidth} = ${pitch} mm)`,
        );
      }
    } else if (effPitchMin !== undefined && Number.isFinite(effPitchMin) && rawWall !== undefined) {
      pitch = effPitchMin;
      wallWidth = rawWall;
      cellSize = pitch - wallWidth;
      if (!(cellSize >= MIN_CELL_SIZE_MM)) {
        failCellGrid('CELL_GRID_PARAMETER', `pitch (${pitch} mm) must exceed wallWidth (${wallWidth} mm) by at least ${MIN_CELL_SIZE_MM} mm`);
      }
    } else if (effPitchMin !== undefined && Number.isFinite(effPitchMin) && rawCell !== undefined) {
      pitch = effPitchMin;
      cellSize = rawCell;
      wallWidth = Math.max(MIN_WALL_WIDTH_MM, pitch - cellSize);
      if (rawPitchX === undefined && rawPitchY === undefined && !(pitch - cellSize >= MIN_WALL_WIDTH_MM)) {
        failCellGrid('CELL_GRID_PARAMETER', `pitch (${pitch} mm) must exceed cellSize (${cellSize} mm) by at least ${MIN_WALL_WIDTH_MM} mm`);
      }
    } else if (effPitchMin !== undefined && Number.isFinite(effPitchMin)) {
      pitch = effPitchMin;
      wallWidth = clamp(pitch - MIN_CELL_SIZE_MM, MIN_WALL_WIDTH_MM, pitch * 0.25);
      cellSize = pitch - wallWidth;
      if (!(cellSize >= MIN_CELL_SIZE_MM && wallWidth >= MIN_WALL_WIDTH_MM)) {
        failCellGrid('CELL_GRID_PARAMETER', `pitch (${pitch} mm) is too small to split into valid cellSize and wallWidth`);
      }
    } else if (rawCell !== undefined) {
      cellSize = rawCell;
      wallWidth = Math.max(MIN_WALL_WIDTH_MM, cellSize * 0.25);
      pitch = cellSize + wallWidth;
    } else {
      failCellGrid('CELL_GRID_PARAMETER', 'specify pitch, cellSize, or cellSize + wallWidth');
    }

    const inradius = cellSize * 0.5;
    if (!through && inradius - taperInset < MIN_CORE_RADIUS_MM) {
      failCellGrid(
        'CELL_GRID_PARAMETER',
        `draft angle (${draftDeg}°) at depth ${depth} mm collapses the cell ${mode === 'raised' ? 'top' : 'floor'} (remaining inradius ${(inradius - taperInset).toFixed(3)} mm < ${MIN_CORE_RADIUS_MM} mm)`,
      );
    }

    if (rawPitchX !== undefined || rawPitchY !== undefined || stagger !== 0 || cellAngleDeg !== 0 || flip) {
      const proto = makeBuiltinCellSegments(cellShape, cellSize * 0.5);
      const spec = resolveLatticeSpec(cellShape, cellSize, wallWidth, rawPitchX, rawPitchY, stagger);
      minWebClearanceMM = validateLatticeMinWeb(
        proto,
        spec.cellOuterR,
        {
          pitchX: rawPitchX ?? (spec.shiftAxis === 'none' ? (rawPitch ?? spec.dx) : spec.dx),
          pitchY: rawPitchY ?? (spec.shiftAxis === 'none' ? (rawPitch ?? spec.dy) : spec.dy),
          stagger: spec.staggerRatio,
          shiftAxis: spec.shiftAxis,
          cellAngleRad: (cellAngleDeg * Math.PI) / 180,
          flip,
          requiredWeb: wallWidth,
        },
        failCellGrid,
      );
    }
  }

  return {
    mode,
    cellShape,
    pitch,
    pitchX,
    pitchY,
    cellSize,
    wallWidth,
    depth,
    through,
    draftDeg,
    taperInset,
    margin,
    angleDeg,
    stagger,
    cellAngleDeg,
    flip,
    clip,
    minClippedAreaRatio,
    customProfile,
    minWebClearanceMM,
    maxCells,
  };
}

export function ringMidpoint(ring: readonly XY[]): XY {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of ring) {
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
  }
  return [0.5 * (minX + maxX), 0.5 * (minY + maxY)];
}

export function cellFitsChecker(checker: BoundaryChecker2D, cell: PlacedCell2D, clearance: number): boolean {
  if (cell.baseSegs && cell.baseSegs.length > 0) {
    return checker.containsPolygon(sampleMixedLoop2D(cell.baseSegs, 6), clearance);
  }
  return cell.basePoly.length > 0
    ? checker.containsPolygon(cell.basePoly, clearance)
    : checker.containsCircle(cell.center[0], cell.center[1], cell.baseRadius, clearance);
}

export function generateCellsInChecker(
  cfg: ResolvedCellGridConfig,
  checker: BoundaryChecker2D,
  centerHint: XY | null,
  extraClearance: number,
  autoCenterEven = true,
  clipDomain: readonly CurveRegion2[] | null = null,
): PlacedCell2D[] {
  const { cellShape, cellSize, wallWidth, taperInset, margin, angleDeg, maxCells } = cfg;
  const effectiveMargin = margin + BASE_SAFETY_INSET_MM + extraClearance;
  const extended = usesExtendedCellGridPath(cfg);
  const { dx, dy, shiftAxis, staggerRatio, cellOuterR } = resolveLatticeSpec(
    cellShape, cellSize, wallWidth, cfg.pitchX, cfg.pitchY, cfg.stagger, cfg.customProfile?.maxRadius,
  );

  let originX = centerHint ? centerHint[0] : 0.5 * (checker.minX + checker.maxX);
  let originY = centerHint ? centerHint[1] : 0.5 * (checker.minY + checker.maxY);

  const theta = (angleDeg * Math.PI) / 180;
  const cosA = Math.cos(theta);
  const sinA = Math.sin(theta);

  // When auto-centering orthogonal square/circle lattices on a symmetric region, align parity (odd vs even count)
  // so an even number of fitting columns/rows centers cleanly by half a pitch instead of dropping one full row/column.
  if (!extended && autoCenterEven && shiftAxis === 'none') {
    const usableU = (checker.maxX - checker.minX) - 2 * effectiveMargin - cellSize;
    const usableV = (checker.maxY - checker.minY) - 2 * effectiveMargin - cellSize;
    if (usableU >= 0 && Math.abs(sinA) < 1e-9) {
      const fitU = Math.floor((usableU + 1e-6) / dx) + 1;
      if ((fitU & 1) === 0) originX += 0.5 * dx * Math.sign(cosA || 1);
    }
    if (usableV >= 0 && Math.abs(sinA) < 1e-9) {
      const fitV = Math.floor((usableV + 1e-6) / dy) + 1;
      if ((fitV & 1) === 0) originY += 0.5 * dy * Math.sign(cosA || 1);
    }
  }

  // Project checker bbox corners onto rotated lattice coordinates (u, v) centered at (originX, originY).
  const corners: readonly XY[] = [
    [checker.minX - originX, checker.minY - originY],
    [checker.maxX - originX, checker.minY - originY],
    [checker.maxX - originX, checker.maxY - originY],
    [checker.minX - originX, checker.maxY - originY],
  ];
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const [rx, ry] of corners) {
    const u = cosA * rx + sinA * ry;
    const v = -sinA * rx + cosA * ry;
    if (u < uMin) uMin = u; if (u > uMax) uMax = u;
    if (v < vMin) vMin = v; if (v > vMax) vMax = v;
  }

  const iLo = Math.floor((uMin - cellOuterR) / dx) - 1;
  const iHi = Math.ceil((uMax + cellOuterR) / dx) + 1;
  const jLo = Math.floor((vMin - cellOuterR) / dy) - 1;
  const jHi = Math.ceil((vMax + cellOuterR) / dy) + 1;

  const estRows = Math.max(0, jHi - jLo + 1);
  const estCols = Math.max(0, iHi - iLo + 1);
  if (estRows * estCols > Math.max(250_000, maxCells * 200)) {
    failCellGrid(
      'CELL_GRID_CELL_LIMIT',
      `estimated lattice (${estCols} x ${estRows}) exceeds safe scan budget for maxCells=${maxCells}; increase pitch or cellSize`,
    );
  }

  const halfBase = cellSize * 0.5;
  const halfCap = Math.max(MIN_CORE_RADIUS_MM, halfBase - taperInset);

  const cells: PlacedCell2D[] = [];
  const pushCell = (cell: PlacedCell2D) => {
    cells.push(cell);
    if (cells.length > maxCells) {
      failCellGrid(
        'CELL_GRID_CELL_LIMIT',
        `generated cell count (${cells.length}) exceeds maximum limit (${maxCells}); increase pitch or constrain boundary region`,
      );
    }
  };

  let protoSegs: readonly LineOrArcSeg2[] = [];
  let protoCapSegs: readonly LineOrArcSeg2[] = [];
  let fullCellArea = 0;
  let totalCellAngleRad = theta;
  const activeDomain = clipDomain ?? [];
  let domMinX = checker.minX, domMaxX = checker.maxX, domMinY = checker.minY, domMaxY = checker.maxY;

  if (extended) {
    protoSegs = cellShape === 'sketch' ? cfg.customProfile!.segments : makeBuiltinCellSegments(cellShape, halfBase);
    protoCapSegs = taperInset === 0
      ? protoSegs
      : cellShape === 'sketch'
        ? (offsetMixedLoopInward1to1(protoSegs, taperInset, MIN_CORE_RADIUS_MM) ?? protoSegs)
        : makeBuiltinCellSegments(cellShape, halfCap);
    fullCellArea = cellShape === 'sketch' ? cfg.customProfile!.area : Math.abs(ringArea(protoSegs));
    totalCellAngleRad = theta + (cfg.cellAngleDeg * Math.PI) / 180;
    if (activeDomain.length > 0) {
      domMinX = Infinity; domMaxX = -Infinity; domMinY = Infinity; domMaxY = -Infinity;
      for (const r of activeDomain) {
        const [x0, y0, x1, y1] = regionBox(r);
        if (x0 < domMinX) domMinX = x0; if (x1 > domMaxX) domMaxX = x1;
        if (y0 < domMinY) domMinY = y0; if (y1 > domMaxY) domMaxY = y1;
      }
    }
  }

  const padBox = extended ? cellOuterR : 0;
  for (let j = jLo; j <= jHi; j++) {
    for (let i = iLo; i <= iHi; i++) {
      let lu = i * dx;
      let lv = j * dy;
      if (shiftAxis === 'x-on-odd-row' && (j & 1) !== 0) lu += staggerRatio * dx;
      if (shiftAxis === 'y-on-odd-col' && (i & 1) !== 0) lv += staggerRatio * dy;

      const cx = originX + cosA * lu - sinA * lv;
      const cy = originY + sinA * lu + cosA * lv;

      if (
        cx < domMinX - padBox - 1e-6 || cx > domMaxX + padBox + 1e-6 ||
        cy < domMinY - padBox - 1e-6 || cy > domMaxY + padBox + 1e-6
      ) {
        continue;
      }

      if (!extended) {
        const builtinShape = cellShape as Exclude<CellGridShape, 'sketch'>;
        if (builtinShape === 'circle') {
          if (!checker.containsCircle(cx, cy, halfBase, effectiveMargin)) continue;
          pushCell({ center: [cx, cy], baseRadius: halfBase, capRadius: halfCap, basePoly: [], capPoly: [], maxRadius: halfBase });
        } else {
          const basePoly = makeShapePolygon2D(builtinShape, halfBase, cx, cy, cosA, sinA);
          if (!checker.containsPolygon(basePoly, effectiveMargin)) continue;
          const capPoly = taperInset === 0 ? basePoly : makeShapePolygon2D(builtinShape, halfCap, cx, cy, cosA, sinA);
          pushCell({ center: [cx, cy], baseRadius: halfBase, capRadius: halfCap, basePoly, capPoly, maxRadius: cellOuterR });
        }
        continue;
      }

      const mirrored = cfg.flip && (((i + j) & 1) !== 0);
      const placedBase = transformCellSegments(protoSegs, cx, cy, totalCellAngleRad, mirrored);
      const insideStrictly = activeDomain.length > 0
        ? isCellStrictlyInsideClipDomain(placedBase, activeDomain, 1e-5)
        : checker.containsPolygon(sampleMixedLoop2D(placedBase, 6), effectiveMargin);

      if (insideStrictly) {
        const placedCap = taperInset === 0 ? placedBase : transformCellSegments(protoCapSegs, cx, cy, totalCellAngleRad, mirrored);
        pushCell({
          center: [cx, cy], baseRadius: halfBase, capRadius: halfCap, basePoly: [], capPoly: [],
          baseSegs: placedBase, capSegs: placedCap, clipped: false, maxRadius: cellOuterR,
        });
      } else if (cfg.clip === 'free' && activeDomain.length > 0) {
        for (const pieceBase of clipCellLoopToDomain(placedBase, activeDomain, fullCellArea, cfg.minClippedAreaRatio)) {
          const pieceCap = taperInset === 0 ? pieceBase : offsetMixedLoopInward1to1(pieceBase, taperInset, MIN_CORE_RADIUS_MM);
          if (!pieceCap) continue;
          const b = loopBounds2D(pieceBase);
          const pMaxR = 0.5 * Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
          pushCell({
            center: [0.5 * (b.minX + b.maxX), 0.5 * (b.minY + b.maxY)],
            baseRadius: Math.max(MIN_CORE_RADIUS_MM, pMaxR),
            capRadius: Math.max(MIN_CORE_RADIUS_MM, pMaxR - taperInset),
            basePoly: [], capPoly: [], baseSegs: pieceBase, capSegs: pieceCap, clipped: true, maxRadius: pMaxR,
          });
        }
      }
    }
  }

  if (cells.length === 0) {
    failCellGrid(
      'CELL_GRID_BOUNDS',
      `no ${cfg.clip === 'free' ? '' : 'complete '}${cellShape} cell (size ${cellSize.toFixed(2)} mm, margin ${margin.toFixed(2)} mm) fits inside target face / region bounds`,
    );
  }

  return cells;
}

// ----------------------------------------------------------------------------------------------------
// NURBS Curve & Surface Helpers (Exact Rectilinear Planes, Rational Half-Circles, C2 Cubics, Ruled)
// ----------------------------------------------------------------------------------------------------

export function buildRectPlaneSurface(
  id: string,
  origin: Point,
  uAxis: Point,
  vAxis: Point,
  uMin: number,
  uMax: number,
  vMin: number,
  vMax: number,
): Surface {
  const p00 = add(origin, addScaled(scale(uAxis, uMin), vAxis, vMin));
  const p10 = add(origin, addScaled(scale(uAxis, uMax), vAxis, vMin));
  const p01 = add(origin, addScaled(scale(uAxis, uMin), vAxis, vMax));
  const p11 = add(origin, addScaled(scale(uAxis, uMax), vAxis, vMax));
  return {
    kind: 'surface',
    id,
    degreeU: 1,
    degreeV: 1,
    knotsU: [0, 0, 1, 1],
    knotsV: [0, 0, 1, 1],
    controlPoints: [[p00, p01], [p10, p11]],
    weights: [[1, 1], [1, 1]],
  };
}

export function placedCellLoops(
  cell: PlacedCell2D,
  cellShape: CellGridShape,
): { readonly baseSegs: readonly LineOrArcSeg2[]; readonly capSegs: readonly LineOrArcSeg2[] } {
  if (cell.baseSegs && cell.baseSegs.length > 0) {
    return { baseSegs: cell.baseSegs, capSegs: cell.capSegs ?? cell.baseSegs };
  }
  if (cellShape === 'circle') {
    const c: [number, number] = [cell.center[0], cell.center[1]];
    const baseSegs: LineOrArcSeg2[] = [
      { kind: 'arc', c, r: cell.baseRadius, t0: 0, sweep: Math.PI },
      { kind: 'arc', c, r: cell.baseRadius, t0: Math.PI, sweep: Math.PI },
    ];
    const capSegs: LineOrArcSeg2[] = cell.capRadius === cell.baseRadius
      ? baseSegs
      : [
          { kind: 'arc', c, r: cell.capRadius, t0: 0, sweep: Math.PI },
          { kind: 'arc', c, r: cell.capRadius, t0: Math.PI, sweep: Math.PI },
        ];
    return { baseSegs, capSegs };
  }
  const polyToSegs = (poly: readonly XY[]): LineOrArcSeg2[] => {
    const out: LineOrArcSeg2[] = [];
    for (let k = 0; k < poly.length; k++) {
      const a = poly[k];
      const b = poly[(k + 1) % poly.length];
      out.push({ kind: 'line', a: [a[0], a[1]], b: [b[0], b[1]] });
    }
    return out;
  };
  const baseSegs = polyToSegs(cell.basePoly);
  const capSegs = cell.capPoly === cell.basePoly ? baseSegs : polyToSegs(cell.capPoly);
  return { baseSegs, capSegs };
}

export function buildArcCurve3D(
  id: string,
  center3: Point,
  e1: Point,
  e2: Point,
  radius: number,
  t0: number,
  sweep: number,
  forcedSpans?: number,
  snapStart?: Point,
  snapEnd?: Point,
): Curve {
  const spans = forcedSpans ?? Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI * 0.5)));
  const step = sweep / spans;
  const halfStep = step * 0.5;
  const wMid = Math.cos(halfStep);
  const ptAt = (th: number, rScale = 1): Point =>
    add(center3, addScaled(scale(e1, radius * rScale * Math.cos(th)), e2, radius * rScale * Math.sin(th)));

  const cps: Point[] = [ptAt(t0)];
  const ws: number[] = [1];
  const knots: number[] = [0, 0, 0];

  for (let s = 0; s < spans; s++) {
    const a = t0 + s * step;
    const mid = a + halfStep;
    const b = a + step;
    cps.push(ptAt(mid, 1 / wMid));
    ws.push(wMid);
    cps.push(ptAt(b));
    ws.push(1);
    const k = (s + 1) / spans;
    if (s < spans - 1) knots.push(k, k);
    else knots.push(1, 1, 1);
  }
  if (snapStart && dist(cps[0], snapStart) <= 1e-3) cps[0] = snapStart;
  if (snapEnd && dist(cps[cps.length - 1], snapEnd) <= 1e-3) cps[cps.length - 1] = snapEnd;
  return { kind: 'curve', id, degree: 2, knots, controlPoints: cps, weights: ws };
}

/** Smooth C2 clamped cubic B-spline through ordered points P[0..n-1] using shared parameter grid t[0..n-1]. */
export function interpolateClampedCubicCurve(id: string, points: readonly Point[], params?: readonly number[]): Curve {
  const n = points.length;
  if (n <= 2) return lineCurve(id, points[0], points[n - 1]);
  const t = params ? params.slice() : points.map((_, i) => i / (n - 1));
  // For n >= 4 (cubic B-spline with clamped averaging knots):
  // Total control points P_ctrl = n: endpoints exact (ctrl[0] = points[0], ctrl[n-1] = points[n-1]),
  // standard clamped cubic knots U: [t0,t0,t0,t0, ...avg, tn,tn,tn,tn] for n >= 4!
  if (n === 3) {
    // Quadratic clamped B-spline through 3 points (Exact degree 2 Bezier if midpoint evaluated at u=0.5).
    const pMid: Point = [
      2 * points[1][0] - 0.5 * (points[0][0] + points[2][0]),
      2 * points[1][1] - 0.5 * (points[0][1] + points[2][1]),
      2 * points[1][2] - 0.5 * (points[0][2] + points[2][2]),
    ];
    return {
      kind: 'curve',
      id,
      degree: 2,
      knots: [0, 0, 0, 1, 1, 1],
      controlPoints: [points[0], pMid, points[2]],
      weights: [1, 1, 1],
    };
  }

  const deg = 3;
  const m = n - 1;
  const knots = new Array<number>(n + deg + 1);
  for (let i = 0; i <= deg; i++) knots[i] = t[0];
  for (let i = 1; i <= m - deg; i++) {
    let s = 0;
    for (let j = i; j < i + deg; j++) s += t[j];
    knots[i + deg] = s / deg;
  }
  for (let i = n; i < knots.length; i++) knots[i] = t[m];

  // Solve N * ctrl = points (dense n x n with n <= 20 — direct scaled partial pivot Gaussian elimination).
  const N = Array.from({ length: n }, () => new Float64Array(n));
  const rhs = points.map(p => [p[0], p[1], p[2]]);

  for (let row = 0; row < n; row++) {
    const u = t[row];
    if (row === 0) {
      N[0][0] = 1;
    } else if (row === n - 1) {
      N[row][n - 1] = 1;
    } else {
      // Find knot span
      let span = deg;
      while (span < m && !(u >= knots[span] && u < knots[span + 1])) span++;
      if (u >= knots[m + 1]) span = m;
      const b = [1, 0, 0, 0];
      const left = [0, 0, 0, 0];
      const right = [0, 0, 0, 0];
      for (let j = 1; j <= deg; j++) {
        left[j] = u - knots[span + 1 - j];
        right[j] = knots[span + j] - u;
        let saved = 0;
        for (let r = 0; r < j; r++) {
          const denom = right[r + 1] + left[j - r];
          const temp = denom !== 0 ? b[r] / denom : 0;
          b[r] = saved + right[r + 1] * temp;
          saved = left[j - r] * temp;
        }
        b[j] = saved;
      }
      for (let j = 0; j <= deg; j++) {
        N[row][span - deg + j] = b[j];
      }
    }
  }

  for (let col = 0; col < n; col++) {
    let piv = col;
    let best = Math.abs(N[col][col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(N[r][col]);
      if (v > best) { best = v; piv = r; }
    }
    if (piv !== col) {
      const tmpR = N[col]; N[col] = N[piv]; N[piv] = tmpR;
      const tmpP = rhs[col]; rhs[col] = rhs[piv]; rhs[piv] = tmpP;
    }
    const diag = N[col][col];
    if (Math.abs(diag) < 1e-14) {
      return lineCurve(id, points[0], points[n - 1]);
    }
    for (let r = col + 1; r < n; r++) {
      const f = N[r][col] / diag;
      if (f === 0) continue;
      for (let c = col; c < n; c++) N[r][c] -= f * N[col][c];
      rhs[r][0] -= f * rhs[col][0];
      rhs[r][1] -= f * rhs[col][1];
      rhs[r][2] -= f * rhs[col][2];
    }
  }

  const cps: Point[] = new Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let sx = rhs[r][0], sy = rhs[r][1], sz = rhs[r][2];
    for (let c = r + 1; c < n; c++) {
      const v = N[r][c];
      sx -= v * cps[c][0];
      sy -= v * cps[c][1];
      sz -= v * cps[c][2];
    }
    const inv = 1 / N[r][r];
    cps[r] = [sx * inv, sy * inv, sz * inv];
  }
  cps[0] = points[0];
  cps[n - 1] = points[n - 1];

  return {
    kind: 'curve',
    id,
    degree: deg,
    knots,
    controlPoints: cps,
    weights: new Array(n).fill(1),
  };
}

export function buildRuledWallSurface(
  id: string,
  curve0: Curve,
  curve1: Curve,
): Surface {
  const n = curve0.controlPoints.length;
  const controlPoints: Point[][] = new Array(n);
  const weights: number[][] = new Array(n);
  for (let i = 0; i < n; i++) {
    controlPoints[i] = [curve0.controlPoints[i], curve1.controlPoints[i]];
    weights[i] = [curve0.weights[i], curve1.weights[i]];
  }
  return {
    kind: 'surface',
    id,
    degreeU: curve0.degree,
    degreeV: 1,
    knotsU: [...curve0.knots],
    knotsV: [0, 0, 1, 1],
    controlPoints,
    weights,
  };
}

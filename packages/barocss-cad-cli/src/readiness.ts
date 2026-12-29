import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { extname, resolve } from 'node:path';
import {
  buildBrepReadinessChecks,
  buildDfmReadinessChecks,
  buildExportReadinessCheck,
  buildMeshReadinessChecks,
  diagnoseMesh,
  encodeBinaryStl,
  evaluateManufacturingReadiness,
  readinessReportToEvidenceReport,
  type CitedApplicabilityRange,
  type EvidenceReport,
  type ManufacturingReadinessReport,
  type ReadinessCheckInput,
} from '@barocss/cad';
import { evaluateDoc } from '@barocss/cad-model/engine/evaluate';
import { analyzeDfmForDoc } from './cae.ts';
import { checkDocument } from './check.ts';
import { checkMeshFile } from './meshCheckRepair.ts';
import { CliRefusalError, loadBcadDocument } from './refusal.ts';

export interface FileReadinessOptions {
  readonly unit?: string;
  readonly strict?: boolean;
  readonly body?: string;
  readonly minWallMM?: number;
  readonly runBrep?: boolean;
  readonly runMesh?: boolean;
  readonly runDfm?: boolean;
  readonly runExport?: boolean;
  readonly wallCitation?: string;
  readonly wallApplicabilityRange?: CitedApplicabilityRange;
  readonly extraChecks?: readonly ReadinessCheckInput[];
}

export interface FileReadinessReport extends ManufacturingReadinessReport {
  readonly path: string;
  readonly inputKind: 'bcad' | 'mesh';
  readonly evidence: EvidenceReport;
}

const READINESS_CHECKER_VERSION = 'barocss-readiness-cli@1';

/**
 * Evaluate unified manufacturing / print readiness for either a `.bcad` parametric CAD
 * document or an external `.stl`/`.obj` triangle mesh file in a single call (#4947, #4971).
 */
export async function evaluateFileManufacturingReadiness(
  filePath: string,
  options: FileReadinessOptions = {},
): Promise<FileReadinessReport> {
  const absPath = resolve(filePath);
  if (!existsSync(absPath)) {
    throw new CliRefusalError({
      code: 'FILE_NOT_FOUND',
      message: `Input file not found: ${absPath}`,
      details: { path: absPath },
    });
  }
  const realPath = realpathSync(absPath);
  const ext = extname(realPath).toLowerCase();
  const isMeshFile = ext === '.stl' || ext === '.obj';
  const runBrep = options.runBrep !== false;
  const runMesh = options.runMesh !== false;
  const runDfm = options.runDfm !== false;
  const runExport = options.runExport !== false;
  const strict = options.strict === true;

  const checks: ReadinessCheckInput[] = [];
  const rawBytes = new Uint8Array(readFileSync(realPath));

  if (isMeshFile) {
    const targetId = `mesh:${realPath}`;
    checks.push(...buildBrepReadinessChecks(null, { applicable: false, targetId }));
    if (runMesh) {
      const meshRep = checkMeshFile(realPath, { ...(options.unit ? { unit: options.unit } : {}), strict });
      checks.push(...buildMeshReadinessChecks(meshRep.diagnosis, { enabled: true, targetId, strict }));
    } else {
      checks.push(...buildMeshReadinessChecks(null, { enabled: false, targetId, strict }));
    }
    checks.push(...buildDfmReadinessChecks(null, { applicable: false, targetId }));
    if (runExport) {
      checks.push(buildExportReadinessCheck({
        format: ext.slice(1),
        valid: rawBytes.byteLength > 0,
        targetId,
        bytes: rawBytes.byteLength,
      }));
    } else {
      checks.push(buildExportReadinessCheck(null, { enabled: false, targetId }));
    }
  } else {
    const loaded = await loadBcadDocument(realPath);
    if (!loaded.ok) {
      throw new CliRefusalError(loaded.refusal);
    }
    const doc = loaded.doc;
    const evalRes = evaluateDoc(doc, 1);
    const bodies = evalRes.ok ? evalRes.bodies : [];
    const targetBodies = options.body
      ? bodies.filter(b => b.key === options.body)
      : bodies;
    if (options.body && targetBodies.length === 0) {
      throw new CliRefusalError({
        code: 'UNKNOWN_BODY',
        message: `Body "${options.body}" was not found in document (available: ${bodies.map(b => b.key).join(', ') || 'none'}).`,
        details: { body: options.body, available: bodies.map(b => b.key) },
      });
    }
    const multiBody = targetBodies.length > 1;
    const scopeCheckId = (baseId: string, bodyKey: string): string =>
      multiBody ? `${baseId}:${bodyKey}` : baseId;
    const scopeCheckName = (baseName: string, bodyKey: string): string =>
      multiBody ? `${baseName} (${bodyKey})` : baseName;
    const defaultTargetId = targetBodies.length > 0 ? `body:${targetBodies[0].key}` : `doc:${realPath}`;

    if (runBrep) {
      const docCheck = await checkDocument(doc, realPath, { strict });
      const filteredOutputs = options.body
        ? docCheck.brep.outputs.filter(o => o.key === options.body)
        : docCheck.brep.outputs;
      checks.push(...buildBrepReadinessChecks(
        filteredOutputs.map(o => ({
          key: o.key,
          valid: o.valid,
          issueCount: o.issues.length,
          maximumVertexGap: o.maximumVertexGap,
          issueCodes: o.issues,
        })),
        { enabled: true, targetId: defaultTargetId },
      ));
    } else {
      checks.push(...buildBrepReadinessChecks(null, { enabled: false, targetId: defaultTargetId }));
    }

    if (runMesh) {
      if (targetBodies.length === 0) {
        checks.push(...buildMeshReadinessChecks(null, { enabled: true, targetId: defaultTargetId, strict }));
      } else {
        for (const body of targetBodies) {
          const bodyTargetId = `body:${body.key}`;
          const bodyMeshChecks = body.mesh.positions.length > 0 && body.mesh.indices.length > 0
            ? buildMeshReadinessChecks(diagnoseMesh(body.mesh.positions, body.mesh.indices), {
                enabled: true,
                targetId: bodyTargetId,
                strict,
              })
            : buildMeshReadinessChecks(null, { enabled: true, targetId: bodyTargetId, strict });
          for (const mc of bodyMeshChecks) {
            checks.push({
              ...mc,
              id: scopeCheckId(mc.id, body.key),
              name: scopeCheckName(mc.name, body.key),
            });
          }
        }
      }
    } else {
      checks.push(...buildMeshReadinessChecks(null, { enabled: false, targetId: defaultTargetId, strict }));
    }

    if (runDfm) {
      if (targetBodies.length === 0) {
        checks.push(...buildDfmReadinessChecks(null, { enabled: true, targetId: defaultTargetId }));
      } else {
        for (const body of targetBodies) {
          const bodyTargetId = `body:${body.key}`;
          const dfm = analyzeDfmForDoc(doc, {
            body: body.key,
            ...(options.minWallMM !== undefined ? { minWallMM: options.minWallMM } : {}),
          });
          const criticalCncIssueCount = dfm.cncMachinability.issues.filter(i => i.severity === 'error').length;
          const bodyDfmChecks = buildDfmReadinessChecks(
            {
              bodyKey: dfm.bodyKey,
              minWallThresholdMM: dfm.wallThickness.minWallThresholdMM,
              globalMinThicknessMM: dfm.wallThickness.globalMinThicknessMM,
              passedMinWall: dfm.wallThickness.passedMinWall,
              passedMaxWall: dfm.wallThickness.passedMaxWall,
              globalMaxThicknessMM: dfm.wallThickness.globalMaxThicknessMM,
              unreachableFeatureCount: dfm.cncMachinability.unreachableFeatureCount,
              criticalCncIssueCount,
              undercutRegionCount: dfm.moldDraftAndUndercut.undercutRegionCount,
            },
            {
              enabled: true,
              targetId: bodyTargetId,
              ...(options.wallCitation ? { wallCitation: options.wallCitation } : {}),
              ...(options.wallApplicabilityRange ? { wallApplicabilityRange: options.wallApplicabilityRange } : {}),
            },
          );
          for (const dc of bodyDfmChecks) {
            checks.push({
              ...dc,
              id: scopeCheckId(dc.id, body.key),
              name: scopeCheckName(dc.name, body.key),
            });
          }
        }
      }
    } else {
      checks.push(...buildDfmReadinessChecks(null, { enabled: false, targetId: defaultTargetId }));
    }

    if (runExport) {
      if (targetBodies.length === 0) {
        checks.push(buildExportReadinessCheck({
          format: 'stl',
          valid: false,
          targetId: defaultTargetId,
          error: 'No tessellated solid mesh available for STL export validation.',
        }));
      } else {
        for (const body of targetBodies) {
          const bodyTargetId = `body:${body.key}`;
          let expCheck: ReadinessCheckInput;
          if (body.mesh.positions.length > 0 && body.mesh.indices.length > 0) {
            try {
              const stlBytes = encodeBinaryStl(body.mesh.positions, body.mesh.indices, body.key);
              expCheck = buildExportReadinessCheck({
                format: 'stl',
                valid: stlBytes.byteLength >= 84,
                targetId: bodyTargetId,
                bytes: stlBytes.byteLength,
                triangleCount: Math.floor(body.mesh.indices.length / 3),
              });
            } catch (err) {
              expCheck = buildExportReadinessCheck({
                format: 'stl',
                valid: false,
                targetId: bodyTargetId,
                error: err instanceof Error ? err.message : String(err),
              });
            }
          } else {
            expCheck = buildExportReadinessCheck({
              format: 'stl',
              valid: false,
              targetId: bodyTargetId,
              error: `Body "${body.key}" produced no tessellated mesh for STL export validation.`,
            });
          }
          checks.push({
            ...expCheck,
            id: scopeCheckId(expCheck.id, body.key),
            name: scopeCheckName(expCheck.name, body.key),
          });
        }
      }
    } else {
      checks.push(buildExportReadinessCheck(null, { enabled: false, targetId: defaultTargetId }));
    }
  }

  if (options.extraChecks && options.extraChecks.length > 0) {
    checks.push(...options.extraChecks);
  }

  const readiness = evaluateManufacturingReadiness({ target: realPath, checks });
  const evidence = readinessReportToEvidenceReport(readiness, {
    checkerVersion: READINESS_CHECKER_VERSION,
    surface: 'cli',
    inputs: isMeshFile ? { artifactBytes: rawBytes } : { docCanonical: rawBytes },
    strict: true,
  });

  return Object.freeze({
    ...readiness,
    path: realPath,
    inputKind: isMeshFile ? ('mesh' as const) : ('bcad' as const),
    evidence,
  });
}

// Disk-backed Persistent PLM Vault, Revision Lifecycle, ECO Gate & ERP BOM Store (#1796 / P3-3).
// Wraps `@barocss/cad`'s `PlmVault`, `evaluateEcoReleaseGate`, `exportBomToCsv`, and `exportBomToErpJson`
// with atomic JSON persistence under `<dataDir>/plm-vault.json`.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
  PlmVault,
  evaluateEcoReleaseGate,
  exportBomToCsv,
  exportBomToErpJson,
  type EcoGateChecks,
  type EcoReleasePackage,
  type PlmBomChildRef,
  type PlmPartRevision,
  type PlmProcessCategory,
  type RollupBomReport,
  type WhereUsedImpactReport,
} from '@barocss/cad';

export interface PersistedPlmVaultFile {
  readonly schema: 'barocss.plm.vault.v1';
  readonly revisions: readonly PlmPartRevision[];
  readonly ecoPackages: readonly EcoReleasePackage[];
}

export interface PlmCheckInInput {
  readonly partId: string;
  readonly revision: string;
  readonly name: string;
  readonly author: string;
  readonly parentRevision?: string;
  readonly unitMassG: number;
  readonly unitCostUsd?: number;
  readonly processCategory?: PlmProcessCategory;
  readonly requiredApprovals?: number;
  readonly children?: readonly PlmBomChildRef[];
  readonly linkedDrawingIds?: readonly string[];
  readonly linkedMateIds?: readonly string[];
  readonly linkedSimIds?: readonly string[];
}

export interface PlmVaultSummary {
  readonly revisions: readonly PlmPartRevision[];
  readonly ecoPackages: readonly EcoReleasePackage[];
  readonly rootPartId: string | null;
  readonly rootRevision: string | null;
  readonly rollupBom: RollupBomReport | null;
}

function atomicWriteJson(filePath: string, data: unknown): void {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8');
  renameSync(tmp, filePath);
}

export class PersistentPlmVaultStore {
  private readonly vaultFile: string;
  private vault = new PlmVault();
  private revisionList: PlmPartRevision[] = [];
  private ecoPackages: EcoReleasePackage[] = [];

  constructor(dataDir: string, options: { seedStarterAssembly?: boolean } = {}) {
    this.vaultFile = join(dataDir, 'plm-vault.json');
    if (existsSync(this.vaultFile)) {
      this.loadFromDisk();
    } else if (options.seedStarterAssembly !== false) {
      this.seedStarterHardwareAssembly();
      this.saveToDisk();
    }
  }

  private rebuildVault(): void {
    const next = new PlmVault();
    for (const rev of this.revisionList) {
      next.addRevision({
        partId: rev.partId,
        revision: rev.revision,
        name: rev.name,
        ...(rev.parentRevision ? { parentRevision: rev.parentRevision } : {}),
        unitMassG: rev.unitMassG,
        unitCostUsd: rev.unitCostUsd,
        processCategory: rev.processCategory,
        requiredApprovals: rev.requiredApprovals,
        children: rev.children,
        linkedDrawingIds: rev.linkedDrawingIds,
        linkedMateIds: rev.linkedMateIds,
        linkedSimIds: rev.linkedSimIds,
        state: rev.state,
        approvers: rev.approvers,
      });
    }
    this.vault = next;
  }

  private loadFromDisk(): void {
    try {
      const parsed = JSON.parse(readFileSync(this.vaultFile, 'utf8')) as PersistedPlmVaultFile;
      this.revisionList = [...(parsed.revisions ?? [])];
      this.ecoPackages = [...(parsed.ecoPackages ?? [])];
      this.rebuildVault();
    } catch {
      this.revisionList = [];
      this.ecoPackages = [];
      this.vault = new PlmVault();
    }
  }

  private saveToDisk(): void {
    const payload: PersistedPlmVaultFile = {
      schema: 'barocss.plm.vault.v1',
      revisions: this.revisionList,
      ecoPackages: this.ecoPackages,
    };
    atomicWriteJson(this.vaultFile, payload);
  }

  private upsertRevision(rev: PlmPartRevision): void {
    const idx = this.revisionList.findIndex(r => r.partId === rev.partId && r.revision === rev.revision);
    if (idx >= 0) this.revisionList[idx] = rev;
    else this.revisionList.push(rev);
    this.saveToDisk();
  }

  private seedStarterHardwareAssembly(): void {
    const seeds: Array<PlmCheckInInput & { state: 'RELEASED' | 'WIP'; approvers: string[] }> = [
      {
        partId: 'PRT-BRACKET-01',
        revision: 'A',
        name: 'Motor Mount Bracket',
        author: 'alice',
        unitMassG: 43.2,
        unitCostUsd: 14.8,
        processCategory: 'cnc',
        requiredApprovals: 1,
        children: [],
        linkedDrawingIds: ['DWG-BRACKET-01'],
        linkedMateIds: ['MATE-FLANGE-01'],
        linkedSimIds: ['SIM-FEA-01'],
        state: 'RELEASED',
        approvers: ['lead-eng'],
      },
      {
        partId: 'PRT-SHAFT-12',
        revision: 'A',
        name: 'Drive Shaft 12mm',
        author: 'bob',
        unitMassG: 118.5,
        unitCostUsd: 22.4,
        processCategory: 'cnc',
        requiredApprovals: 1,
        children: [],
        linkedDrawingIds: ['DWG-SHAFT-12'],
        linkedMateIds: ['MATE-BEARING-01'],
        linkedSimIds: [],
        state: 'RELEASED',
        approvers: ['lead-eng'],
      },
      {
        partId: 'COTS-M6-BOLT',
        revision: 'A',
        name: 'M6x16 SHCS ISO 4762',
        author: 'plm-lib',
        unitMassG: 6.4,
        unitCostUsd: 0.35,
        processCategory: 'cots',
        requiredApprovals: 1,
        children: [],
        state: 'RELEASED',
        approvers: ['qa-bot'],
      },
      {
        partId: 'SUB-DRIVE-200',
        revision: 'A',
        name: 'Actuator Drive Sub-Assembly',
        author: 'alice',
        unitMassG: 12.0,
        unitCostUsd: 8.5,
        processCategory: 'assembly',
        requiredApprovals: 1,
        children: [
          { partId: 'PRT-BRACKET-01', revision: 'A', qty: 2 },
          { partId: 'PRT-SHAFT-12', revision: 'A', qty: 1 },
          { partId: 'COTS-M6-BOLT', revision: 'A', qty: 8 },
        ],
        linkedDrawingIds: ['DWG-DRIVE-200'],
        state: 'RELEASED',
        approvers: ['lead-eng'],
      },
      {
        partId: 'ASM-ROVER-100',
        revision: 'A',
        name: 'Autonomous Rover Chassis',
        author: 'alice',
        unitMassG: 420.0,
        unitCostUsd: 65.0,
        processCategory: 'assembly',
        requiredApprovals: 2,
        children: [
          { partId: 'SUB-DRIVE-200', revision: 'A', qty: 2 },
          { partId: 'COTS-M6-BOLT', revision: 'A', qty: 12 },
        ],
        linkedDrawingIds: ['DWG-ROVER-100'],
        state: 'RELEASED',
        approvers: ['lead-eng', 'mfg-dir'],
      },
    ];

    for (const s of seeds) {
      const added = this.vault.addRevision({
        partId: s.partId,
        revision: s.revision,
        name: s.name,
        ...(s.parentRevision ? { parentRevision: s.parentRevision } : {}),
        unitMassG: s.unitMassG,
        unitCostUsd: s.unitCostUsd ?? 0,
        processCategory: s.processCategory ?? 'cnc',
        requiredApprovals: s.requiredApprovals ?? 1,
        children: s.children ?? [],
        linkedDrawingIds: s.linkedDrawingIds ?? [],
        linkedMateIds: s.linkedMateIds ?? [],
        linkedSimIds: s.linkedSimIds ?? [],
        state: s.state,
        approvers: s.approvers,
      });
      this.revisionList.push(added);
    }
  }

  getSummary(): PlmVaultSummary {
    const assemblies = this.revisionList.filter(r => r.children.length > 0);
    const root = assemblies.length > 0 ? assemblies[assemblies.length - 1] : this.revisionList[this.revisionList.length - 1] ?? null;
    let rollupBom: RollupBomReport | null = null;
    if (root) {
      try {
        rollupBom = this.vault.computeRollupBom(root.partId, root.revision);
      } catch {
        rollupBom = null;
      }
    }
    return {
      revisions: this.revisionList,
      ecoPackages: this.ecoPackages,
      rootPartId: root?.partId ?? null,
      rootRevision: root?.revision ?? null,
      rollupBom,
    };
  }

  checkInRevision(input: PlmCheckInInput): PlmPartRevision {
    const added = this.vault.addRevision({
      partId: input.partId,
      revision: input.revision,
      name: input.name,
      ...(input.parentRevision ? { parentRevision: input.parentRevision } : {}),
      unitMassG: input.unitMassG,
      unitCostUsd: input.unitCostUsd ?? 0,
      processCategory: input.processCategory ?? 'cnc',
      requiredApprovals: Math.max(1, input.requiredApprovals ?? 1),
      children: input.children ?? [],
      linkedDrawingIds: input.linkedDrawingIds ?? [],
      linkedMateIds: input.linkedMateIds ?? [],
      linkedSimIds: input.linkedSimIds ?? [],
    });
    this.upsertRevision(added);
    return added;
  }

  submitForReview(partId: string, revision: string): PlmPartRevision {
    const updated = this.vault.submitForReview(partId, revision);
    this.upsertRevision(updated);
    return updated;
  }

  approveRevision(
    partId: string,
    revision: string,
    approver: string,
    gateChecks?: Partial<EcoGateChecks>,
  ): { ok: true; revision: PlmPartRevision } | { ok: false; blockingReasons: readonly string[] } {
    const current = this.vault.getRevision(partId, revision);
    if (!current) throw new Error(`Unknown revision ${partId}@${revision}`);

    const approversSigned = current.approvers.includes(approver)
      ? [...current.approvers]
      : [...current.approvers, approver];

    const verdict = evaluateEcoReleaseGate({
      brepValid: gateChecks?.brepValid ?? true,
      dfmCriticalCount: gateChecks?.dfmCriticalCount ?? 0,
      assemblyInterferenceCount: gateChecks?.assemblyInterferenceCount ?? 0,
      approversSigned,
      requiredApprovals: gateChecks?.requiredApprovals ?? current.requiredApprovals,
    });
    if (!verdict.passed) {
      return { ok: false, blockingReasons: verdict.blockingReasons };
    }

    const updated = this.vault.approve(partId, revision, approver);
    this.upsertRevision(updated);
    return { ok: true, revision: updated };
  }

  getBomBundle(partId: string, revision: string): {
    readonly report: RollupBomReport;
    readonly csv: string;
    readonly erpJson: string;
  } {
    const report = this.vault.computeRollupBom(partId, revision);
    return {
      report,
      csv: exportBomToCsv(report),
      erpJson: exportBomToErpJson(report),
    };
  }

  getWhereUsed(partId: string): WhereUsedImpactReport {
    return this.vault.whereUsedImpact(partId);
  }

  executeEco(input: {
    readonly ecoId: string;
    readonly targetPartId: string;
    readonly fromRevision: string;
    readonly toRevision: string;
    readonly topAssemblyId: string;
    readonly topAssemblyRevision: string;
    readonly gateChecks: EcoGateChecks;
  }): EcoReleasePackage {
    const impact = this.vault.analyzeEcoImpact(
      input.ecoId,
      input.targetPartId,
      input.fromRevision,
      input.toRevision,
      input.topAssemblyId,
      input.topAssemblyRevision,
    );
    const pkg = this.vault.releaseEcoPackage(impact, input.gateChecks);
    const oldRev = this.vault.getRevision(input.targetPartId, input.fromRevision);
    const newRev = this.vault.getRevision(input.targetPartId, input.toRevision);
    if (oldRev) this.upsertRevision(oldRev);
    if (newRev) this.upsertRevision(newRev);
    this.ecoPackages.push(pkg);
    this.saveToDisk();
    return pkg;
  }

  revisionCount(): number {
    return this.revisionList.length;
  }
}

import { useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { StudioDoc } from '@barocss/cad-model/doc';
import type { EngineClient } from '../engine/client';
import type { StudioNotice } from './studioNotice';
import { meshAssemblyBatches, meshAssemblyPlan, type MeshAssemblyBatch, type MeshAssemblyBody } from '../viewport/meshAssembly';

const EMPTY: MeshAssemblyBatch[] = [];

export function useMeshAssembly(doc: StudioDoc, enabled: boolean, client: EngineClient, revision: RefObject<number>,
  session: number, onNotice: (notice: StudioNotice) => void) {
  const plan = useMemo(() => enabled ? meshAssemblyPlan(doc) : null, [doc, enabled]);
  const cache = useMemo(() => new WeakMap<StudioDoc, MeshAssemblyBody[]>(), [client, session]);
  const [published, publish] = useState<{ plan: typeof plan; batches: MeshAssemblyBatch[]; settled: boolean; count: number; bodyCount: number } | null>(null);
  const notice = useRef(onNotice); notice.current = onNotice;
  useEffect(() => {
    if (!plan) { publish(null); return; }
    let live = true;
    const batches: MeshAssemblyBatch[] = [];
    let last = -Infinity, count = 0, bodyCount = 0, triangles = 0, geometryBytes = 0;
    const snapshot = (settled: boolean) => publish({ plan, batches: batches.slice(), count, bodyCount, settled });
    void (async () => {
      try {
        for (const [source, placements] of plan.parts) {
          let bodies = cache.get(source);
          if (!bodies) {
            const result = await client.part(source, revision.current++, 'read');
            if (!live) return;
            if (!result.ok) { snapshot(true); notice.current(result.error); return; }
            bodies = result.bodies.map(({ key, mesh: { positions, normals, indices } }) => ({ key, mesh: { positions, normals, indices } }));
            cache.set(source, bodies);
          }
          const placedBodies = placements.length * bodies.length;
          triangles += placements.length * bodies.reduce((n, b) => n + b.mesh.indices.length / 3, 0);
          geometryBytes += bodies.reduce((n, b) => n + b.mesh.positions.byteLength + b.mesh.normals.byteLength + b.mesh.indices.byteLength, 0);
          if (bodyCount + placedBodies > 262_144 || triangles > 16_777_216 || geometryBytes > 256 * 1024 * 1024) {
            throw new Error('The placed mesh geometry exceeds the desktop display budget.');
          }
          batches.push(...meshAssemblyBatches(bodies, placements));
          count += placements.length; bodyCount += placedBodies;
          if (performance.now() - last > 120) {
            snapshot(false);
            await new Promise(resolve => setTimeout(resolve, 0));
            if (!live) return;
            last = performance.now();
          }
        }
        if (live) snapshot(true);
      } catch (error) {
        if (live) { snapshot(true); notice.current({ title: 'The assembly could not be displayed', hint: String(error), detail: '' }); }
      }
    })();
    return () => { live = false; };
  }, [plan, cache, client, revision]);
  const current = published?.plan === plan ? published : null;
  return { plan, count: current?.count ?? 0, bodyCount: current?.bodyCount ?? 0, batches: current?.batches ?? EMPTY,
    settled: !!current?.settled };
}

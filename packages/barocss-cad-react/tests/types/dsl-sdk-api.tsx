import * as React from 'react';
import type { CadWorkerClient } from '@barocss/cad/worker';
import {
  Part,
  Box,
  Cylinder,
  Extrude,
  Revolve,
  Hole,
  Union,
  Difference,
  Translate,
  Rotate,
  Fillet,
  Chamfer,
  Shell,
  LinearPattern,
  CircularPattern,
  Rectangle,
  compileCadElement,
  evaluateCadElement,
  param,
} from '../../src/dsl.js';
import {
  useCadDocument,
  useCadWorkerDocument,
  useCadSelection,
  workerMeshesToDisplayMeshes,
  CadDrawing,
  CadViewport,
  renderCadDrawingSvg,
} from '../../src/sdk.js';

const dslElement = (
  <Part parameters={{ width: 60, depth: 40, height: 20 }}>
    <LinearPattern axis="x" spacing={80} count={2}>
      <CircularPattern axis="z" count={4} span={360}>
        <Translate offset={[10, 0, 0]}>
          <Rotate axis="z" angle={45}>
            <Hole center={[30, 20]} radius={4}>
              <Shell thickness={2} openFaces={['+z']}>
                <Chamfer distance={1} selector={{ onFace: '-z' }}>
                  <Fillet radius={2} selector={{ along: 'z' }}>
                    <Difference>
                      <Union>
                        <Box width={param('width')} depth={param('depth')} height={param('height')} />
                        <Cylinder radius={6} height={25} center={[10, 10]} />
                      </Union>
                      <Extrude height={12}>
                        <Rectangle min={[2, 2]} max={[8, 8]} />
                      </Extrude>
                    </Difference>
                  </Fillet>
                </Chamfer>
              </Shell>
            </Hole>
          </Rotate>
        </Translate>
      </CircularPattern>
    </LinearPattern>
  </Part>
);

const revolved = (
  <Revolve axis="y" angle={180}>
    <Rectangle min={[10, 0]} max={[20, 10]} />
  </Revolve>
);

const doc = compileCadElement(dslElement);
const snapshot = evaluateCadElement(revolved);
const rendered = renderCadDrawingSvg({ snapshot, view: 'iso', hiddenLines: true });

// @ts-expect-error Box requires width, depth, height
const badBox = <Box width={10} depth={10} />;
// @ts-expect-error Shell openFaces accepts cardinal directions only
const badShell = <Shell thickness={2} openFaces={['up']}><Box width={10} depth={10} height={10} /></Shell>;
// @ts-expect-error LinearPattern axis must be x, y, or z
const badPattern = <LinearPattern axis="w" spacing={10} count={2}><Box width={10} depth={10} height={10} /></LinearPattern>;

export function SdkTypeCheck() {
  const cad = useCadDocument(doc);
  const sel = useCadSelection({ mode: 'multiple' });
  sel.select({ kind: 'face', id: 'f1' });
  cad.setParameter('width', 80);
  cad.undo();
  cad.redo();
  return (
    <>
      <CadDrawing
        snapshot={cad.snapshot}
        view="iso"
        hiddenLines
        semanticMetadata
        width={500}
        height={400}
        onEdgeClick={hit => { void hit.edge; void hit.edgeKind; void hit.visible; }}
        onEdgeHover={hit => { void hit?.item; }}
        onItemClick={hit => { void hit.kind; void hit.item; }}
        onItemHover={hit => { void hit?.faces; }}
        onFaceClick={hit => { void hit.face; void hit.source; }}
        onFaceHover={hit => { void hit?.view; }}
      />
      <CadViewport snapshot={cad.snapshot} width={640} height={480} />
    </>
  );
}

export function WorkerSdkTypeCheck(workerClient: CadWorkerClient) {
  const workerDoc = useCadWorkerDocument(doc, {
    client: workerClient,
    sessionId: 'studio-part-1',
    omitBrep: true,
    tessellationOptions: { segmentsPerQuarter: 12 },
  });
  const converted = workerMeshesToDisplayMeshes(workerDoc.meshes, {
    revision: 1,
    budget: 'production',
  });
  void workerDoc.resetSession();
  void converted;
  return (
    <CadViewport
      snapshot={workerDoc.snapshot}
      meshes={workerDoc.displayMeshes}
      width={640}
      height={480}
    />
  );
}

void [doc, snapshot, rendered, badBox, badShell, badPattern];

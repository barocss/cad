import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { emptyDoc, type StudioDoc } from '@barocss/cad-model/doc';
import type { BodyResult } from '@barocss/cad-model/engine';
import { createStudioChatTurnActions, deriveDocumentTitleFromBrief } from '../src/app/studioChatTurnActions';
import { resolveLeftPanelTreeModel } from '../src/app/studioLiveTreeModel';

function docWithBrief(purpose?: string): StudioDoc {
  const base = emptyDoc();
  if (purpose === undefined) return base;
  return {
    ...base,
    brief: {
      version: 1,
      purpose: { value: purpose, basis: 'stated' },
    },
  };
}

function fakeBody(key: string): BodyResult {
  return { key } as unknown as BodyResult;
}

describe('#1881 live left tree sync, auto document title, and render timeline stage centering', () => {
  it('derives a clean document title from brief.purpose only when on default starter names', () => {
    assert.equal(
      deriveDocumentTitleFromBrief('Bracket-01', docWithBrief('Bugatti Chiron 1:18')),
      'Bugatti Chiron 1:18',
    );
    assert.equal(
      deriveDocumentTitleFromBrief('Untitled', docWithBrief('"브러시리스 모터 하우징"')),
      '브러시리스 모터 하우징',
    );
    assert.equal(
      deriveDocumentTitleFromBrief(
        'Bracket-01',
        docWithBrief('Bugatti Chiron 1:18 — Two-tone sculptural hypercar model with W16 decklid'),
      ),
      'Bugatti Chiron 1:18',
    );
    // Long unbroken strings cap at <= 36 chars cleanly
    const capped = deriveDocumentTitleFromBrief(
      'Bracket-01',
      docWithBrief('High precision CNC machined aluminum manifold assembly block'),
    );
    assert.ok(capped && capped.length <= 36, `expected <=36 chars, got ${capped}`);
    // Never overwrites user-chosen filename
    assert.equal(
      deriveDocumentTitleFromBrief('My-Motor-Rev2', docWithBrief('Bugatti Chiron 1:18')),
      null,
    );
    assert.equal(
      deriveDocumentTitleFromBrief('Bracket-01', docWithBrief(undefined)),
      null,
    );
  });

  it('auto-updates default fileName when createStudioChatTurnActions commits a doc with brief.purpose', () => {
    const base = emptyDoc();
    const next = docWithBrief('Bugatti Chiron 1:18');
    let renamedTo: string | null = null;
    const actions = createStudioChatTurnActions({
      doc: base,
      bodies: [],
      fileName: 'Bracket-01',
      setFileName: name => { renamedTo = name; },
      commit: () => true,
      rememberSelection: () => {},
      select: () => {},
      undo: () => {},
      notice: () => {},
    });
    actions.onCommit(next);
    assert.equal(renamedTo, 'Bugatti Chiron 1:18');

    // Does not rename when commit rejects or filename is user-chosen
    let renamedCustom: string | null = null;
    const customActions = createStudioChatTurnActions({
      doc: base,
      bodies: [],
      fileName: 'CustomCar',
      setFileName: name => { renamedCustom = name; },
      commit: () => true,
      rememberSelection: () => {},
      select: () => {},
      undo: () => {},
      notice: () => {},
    });
    customActions.onCommit(next);
    assert.equal(renamedCustom, null);
  });

  it('syncs left Model Browser tree with previewBodies + chatPreviewDoc while AI chat is streaming', () => {
    const baseDoc = emptyDoc();
    const previewDoc = docWithBrief('Bugatti Chiron 1:18');
    const baseBodies = [fakeBody('b0')];
    const streamingBodies = [fakeBody('b1'), fakeBody('b2'), fakeBody('b3'), fakeBody('b4')];

    const live = resolveLeftPanelTreeModel({
      doc: baseDoc,
      evaluated: baseDoc,
      namesDoc: baseDoc,
      bodies: baseBodies,
      fresh: false,
      chatRunning: true,
      previewBodies: streamingBodies,
      chatPreviewDoc: previewDoc,
    });
    assert.equal(live.livePreviewActive, true);
    assert.equal(live.bodies.length, 4);
    assert.equal(live.doc, previewDoc);
    assert.equal(live.fresh, true);

    const idle = resolveLeftPanelTreeModel({
      doc: baseDoc,
      evaluated: baseDoc,
      namesDoc: baseDoc,
      bodies: baseBodies,
      fresh: true,
      chatRunning: false,
      previewBodies: streamingBodies,
      chatPreviewDoc: previewDoc,
    });
    assert.equal(idle.livePreviewActive, false);
    assert.equal(idle.bodies, baseBodies);
    assert.equal(idle.doc, baseDoc);
  });

  it('constrains Render .timeline inside the free 3D stage using --strip-w and --dock-strip-w', () => {
    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/workspace-ia.css'), 'utf8');
    const match = css.match(/\.studio\.ia-3panel\s+\.timeline\s*\{([^}]+)\}/);
    assert.ok(match, 'expected .studio.ia-3panel .timeline rule in workspace-ia.css');
    assert.match(match[1], /--dock-strip-w/, 'timeline left/max-width must account for --dock-strip-w');
    assert.match(match[1], /max-width:\s*min\(860px/, 'timeline must clamp max-width inside the free stage');
    const scrubMatch = css.match(/\.studio\.ia-3panel\s+\.timeline\s+\.scrub\s*\{([^}]+)\}/);
    assert.ok(scrubMatch, 'expected flexible .timeline .scrub rule in workspace-ia.css');
    assert.match(scrubMatch[1], /min-width:/);
  });
});

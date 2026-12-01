import test from 'node:test';
import assert from 'node:assert/strict';
import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server.edge';
import { TOOLS, type Tool } from '../src/ui/drawing/workspaceTypes';
import {
  DRAWING_TOOL_GROUPS,
  activeToolForGroup,
  defaultLastToolByGroup,
  drawingToolById,
  drawingToolGroupFor,
  isFlyoutGroup,
  nextOpenFlyout,
  rememberGroupTool,
  type DrawingToolGroupId,
} from '../src/ui/drawing/drawingToolGroups';
import { DrawingToolRail, DrawingToolRailView } from '../src/ui/drawing/DrawingToolRail';
import {
  DRAWING_INSPECTOR_TABS,
  createInspectorTabState,
  nextInspectorTabByKey,
  selectInspectorTab,
  selectionSignature,
  syncInspectorTabForSelection,
  type DrawingInspectorTabId,
} from '../src/ui/drawing/inspectorTabState';
import { DrawingInspectorTabs, DrawingInspectorTabsView } from '../src/ui/drawing/DrawingInspectorTabs';
import {
  DrawingAiCopilotBar,
  buildDrawingAutoDimPrompt,
  buildDrawingFixIssuesPrompt,
  buildDrawingGdtReviewPrompt,
  type DrawingAiContext,
} from '../src/ui/drawing/DrawingAiCopilotBar';

type AnyEl = ReactElement<Record<string, unknown>>;

function findElements(node: ReactNode, predicate: (el: AnyEl) => boolean, out: AnyEl[] = []): AnyEl[] {
  if (Array.isArray(node)) {
    for (const child of node) findElements(child, predicate, out);
    return out;
  }
  if (!isValidElement(node)) return out;
  const el = node as AnyEl;
  if (predicate(el)) out.push(el);
  if (el.props && 'children' in el.props) {
    findElements(el.props.children as ReactNode, predicate, out);
  }
  return out;
}

test('all 24 drawing tools from TOOLS are mapped into 6 groups with zero duplicates and zero omissions', () => {
  assert.equal(TOOLS.length, 24);
  assert.equal(DRAWING_TOOL_GROUPS.length, 6);
  assert.deepEqual(
    DRAWING_TOOL_GROUPS.map(g => g.id),
    ['select', 'dimension', 'gdt', 'marks', 'views', 'note'],
  );

  const mapped: Tool[] = [];
  const seen = new Set<Tool>();
  for (const group of DRAWING_TOOL_GROUPS) {
    assert.ok(group.tools.length >= 1, `group ${group.id} must not be empty`);
    for (const tool of group.tools) {
      assert.equal(seen.has(tool), false, `duplicate tool mapping: ${tool}`);
      seen.add(tool);
      mapped.push(tool);
      assert.equal(drawingToolGroupFor(tool).id, group.id);
      assert.equal(drawingToolById(tool).tool, tool);
    }
  }

  assert.equal(mapped.length, TOOLS.length);
  for (const def of TOOLS) {
    assert.ok(seen.has(def.tool), `omitted tool: ${def.tool}`);
  }

  // Verify all 24 single-key shortcuts remain unique and preserved.
  const expectedKeys = 'VDORLCWYKMHBXQUJIPAGNETZ'.split('').sort();
  const actualKeys = TOOLS.map(t => t.key.toUpperCase()).sort();
  assert.deepEqual(actualKeys, expectedKeys);
  assert.equal(isFlyoutGroup(DRAWING_TOOL_GROUPS[0]), false); // select
  assert.equal(isFlyoutGroup(DRAWING_TOOL_GROUPS[1]), true);  // dimension
  assert.equal(isFlyoutGroup(DRAWING_TOOL_GROUPS[2]), true);  // gdt
  assert.equal(isFlyoutGroup(DRAWING_TOOL_GROUPS[3]), true);  // marks
  assert.equal(isFlyoutGroup(DRAWING_TOOL_GROUPS[4]), true);  // views
  assert.equal(isFlyoutGroup(DRAWING_TOOL_GROUPS[5]), false); // note
});

test('DrawingToolRail remembers last active tool icon per group and tracks active group across shortcuts', () => {
  const dimensionGroup = DRAWING_TOOL_GROUPS.find(g => g.id === 'dimension')!;
  let remembered = defaultLastToolByGroup();
  assert.equal(activeToolForGroup(dimensionGroup, 'select', remembered).tool, 'linear');

  // Selecting Diameter via shortcut or menu remembers Diameter on the Dimension trigger even after returning to Select.
  remembered = rememberGroupTool(remembered, 'diameter');
  assert.equal(activeToolForGroup(dimensionGroup, 'diameter', remembered).tool, 'diameter');
  assert.equal(activeToolForGroup(dimensionGroup, 'select', remembered).tool, 'diameter');
  assert.strictEqual(rememberGroupTool(remembered, 'diameter'), remembered);

  // Toggling flyout open/closed.
  assert.equal(nextOpenFlyout(null, 'dimension'), 'dimension');
  assert.equal(nextOpenFlyout('dimension', 'dimension'), null);
  assert.equal(nextOpenFlyout('dimension', 'marks'), 'marks');

  // Rendered rail shows 6 top-level groups + ? + Fit sheet and highlights active owning group.
  const html = renderToStaticMarkup(
    createElement(DrawingToolRail, {
      tool: 'virtual-sharp',
      openGroup: 'marks',
      lastByGroup: remembered,
      onSelectTool() {},
      onOpenShortcutHelp() {},
      onFitSheet() {},
    }),
  );
  assert.match(html, /aria-label="Drawing tools"/);
  assert.match(html, /data-tool-group="dimension"[^>]*data-active-tool="diameter"/);
  assert.match(html, /class="tool dw-flyout-trigger on open"[^>]*data-tool-group="marks"[^>]*data-active-tool="virtual-sharp"/);
  assert.match(html, /role="menu" aria-label="Centerlines &amp; Marks"/);
  assert.match(html, /data-tool="virtual-sharp"/);
  assert.match(html, /aria-label="Drawing keyboard shortcuts"/);
  assert.match(html, /aria-label="Fit sheet"/);
});

test('DrawingToolRail flyout opening, tool selection, and Escape dismissal handlers work end-to-end', () => {
  const selectedTools: Tool[] = [];
  const openChanges: (DrawingToolGroupId | null)[] = [];
  let helpOpened = 0;
  let fitClicked = 0;
  let focusedGroup: DrawingToolGroupId | null = null;

  // 1. Closed state: clicking Dimension trigger opens the Dimension flyout.
  const closedTree = DrawingToolRailView({
    tool: 'select',
    openGroup: null,
    lastByGroup: defaultLastToolByGroup(),
    onOpenGroupChange: g => openChanges.push(g),
    onSelectTool: t => selectedTools.push(t),
    onOpenShortcutHelp: () => { helpOpened++; },
    onFitSheet: () => { fitClicked++; },
  });
  const dimTrigger = findElements(closedTree, el => el.type === 'button' && el.props['aria-label'] === 'Dimension')[0];
  assert.ok(dimTrigger);
  (dimTrigger.props.onClick as () => void)();
  assert.deepEqual(openChanges, ['dimension']);

  // Direct click on Note selects 'note' immediately without opening a flyout.
  const noteBtn = findElements(closedTree, el => el.type === 'button' && el.props['aria-label'] === 'Note')[0];
  assert.ok(noteBtn);
  (noteBtn.props.onClick as () => void)();
  assert.deepEqual(selectedTools, ['note']);

  // ? and Fit sheet buttons work.
  const helpBtn = findElements(closedTree, el => el.type === 'button' && el.props['aria-label'] === 'Drawing keyboard shortcuts')[0];
  const fitBtn = findElements(closedTree, el => el.type === 'button' && el.props['aria-label'] === 'Fit sheet')[0];
  (helpBtn.props.onClick as () => void)();
  (fitBtn.props.onClick as () => void)();
  assert.equal(helpOpened, 1);
  assert.equal(fitClicked, 1);

  // 2. Open state: selecting Chamfer inside Dimension flyout picks 'chamfer' and closes flyout.
  openChanges.length = 0;
  selectedTools.length = 0;
  const openTree = DrawingToolRailView({
    tool: 'linear',
    openGroup: 'dimension',
    lastByGroup: defaultLastToolByGroup(),
    onOpenGroupChange: g => openChanges.push(g),
    onSelectTool: t => selectedTools.push(t),
    onOpenShortcutHelp() {},
    onFitSheet() {},
    focusTrigger: g => { focusedGroup = g; },
  });
  const menuItems = findElements(openTree, el => el.type === 'button' && el.props.role === 'menuitemradio');
  assert.equal(menuItems.length, 12);
  const chamferItem = menuItems.find(el => el.props['data-tool'] === 'chamfer');
  assert.ok(chamferItem);
  (chamferItem.props.onClick as () => void)();
  assert.deepEqual(selectedTools, ['chamfer']);
  assert.deepEqual(openChanges, [null]);

  // 3. Pressing Escape on open flyout menu closes it, stops propagation, and restores trigger focus.
  openChanges.length = 0;
  const menu = findElements(openTree, el => el.props.role === 'menu')[0];
  assert.ok(menu);
  let prevented = false;
  let stopped = false;
  (menu.props.onKeyDown as (e: unknown) => void)({
    key: 'Escape',
    preventDefault() { prevented = true; },
    stopPropagation() { stopped = true; },
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.deepEqual(openChanges, [null]);
  assert.equal(focusedGroup, 'dimension');
});

test('DrawingInspectorTabs switches across 4 tabs, shows issue badge, and auto-switches to Inspect on selection', () => {
  assert.deepEqual(DRAWING_INSPECTOR_TABS.map(t => t.id), ['sheet', 'inspect', 'checks', 'export']);

  // Selection auto-switch state machine.
  let state = createInspectorTabState('sheet');
  assert.equal(state.tab, 'sheet');

  // Selecting a dimension auto-switches to Inspect.
  state = syncInspectorTabForSelection(state, { selectedKind: 'dimension', selectedId: 'D1' });
  assert.equal(state.tab, 'inspect');
  assert.equal(state.lastSelection, 'dimension:D1');

  // Explicitly clicking Checks while D1 remains selected keeps Checks active.
  state = selectInspectorTab(state, 'checks');
  assert.equal(state.tab, 'checks');
  state = syncInspectorTabForSelection(state, { selectedKind: 'dimension', selectedId: 'D1' });
  assert.equal(state.tab, 'checks');

  // Selecting a different annotation (note, datum target, standalone frame) auto-switches back to Inspect.
  state = syncInspectorTabForSelection(state, { selectedKind: 'note', selectedId: 'N1' });
  assert.equal(state.tab, 'inspect');
  state = selectInspectorTab(state, 'export');
  state = syncInspectorTabForSelection(state, { selectedTarget: 'T1' });
  assert.equal(state.tab, 'inspect');
  state = selectInspectorTab(state, 'sheet');
  state = syncInspectorTabForSelection(state, { selectedFrame: 'F1' });
  assert.equal(state.tab, 'inspect');

  // Clearing selection keeps current tab.
  state = syncInspectorTabForSelection(state, {});
  assert.equal(state.tab, 'inspect');
  assert.equal(state.lastSelection, null);
  assert.equal(selectionSignature({}), null);

  // Keyboard navigation wraps around all 4 tabs.
  assert.equal(nextInspectorTabByKey('sheet', 'ArrowRight'), 'inspect');
  assert.equal(nextInspectorTabByKey('export', 'ArrowRight'), 'sheet');
  assert.equal(nextInspectorTabByKey('sheet', 'ArrowLeft'), 'export');
  assert.equal(nextInspectorTabByKey('checks', 'Home'), 'sheet');
  assert.equal(nextInspectorTabByKey('sheet', 'End'), 'export');

  const panels: Record<DrawingInspectorTabId, ReactNode> = {
    sheet: createElement('div', null, 'SHEET_BODY'),
    inspect: createElement('div', null, 'INSPECT_BODY'),
    checks: createElement('div', null, 'CHECKS_BODY'),
    export: createElement('div', null, 'EXPORT_BODY'),
  };

  // Issue count badge appears when issueCount > 0 and is hidden when 0.
  const withIssuesHtml = renderToStaticMarkup(
    createElement(DrawingInspectorTabs, {
      activeTab: 'sheet',
      issueCount: 3,
      selection: { selectedKind: 'dimension', selectedId: 'D1' },
      panels,
    }),
  );
  assert.match(withIssuesHtml, /role="tablist"/);
  assert.match(withIssuesHtml, /class="dw-tab-badge"[^>]*>3<\/span>/);
  assert.match(withIssuesHtml, /class="dw-tab-dot"/);
  assert.match(withIssuesHtml, /SHEET_BODY/);
  assert.doesNotMatch(withIssuesHtml, /CHECKS_BODY/);

  const cleanHtml = renderToStaticMarkup(
    createElement(DrawingInspectorTabs, {
      activeTab: 'checks',
      issueCount: 0,
      panels,
    }),
  );
  assert.doesNotMatch(cleanHtml, /dw-tab-badge/);
  assert.match(cleanHtml, /CHECKS_BODY/);

  // Interactive tab click & ArrowRight handler verification.
  const clickedTabs: DrawingInspectorTabId[] = [];
  const focusedTabs: DrawingInspectorTabId[] = [];
  const tabTree = DrawingInspectorTabsView({
    activeTab: 'sheet',
    onSelectTab: t => clickedTabs.push(t),
    hasSelection: false,
    issueCount: 2,
    panels,
    focusTab: t => focusedTabs.push(t),
  });
  const exportTab = findElements(tabTree, el => el.type === 'button' && el.props['data-inspector-tab'] === 'export')[0];
  assert.ok(exportTab);
  (exportTab.props.onClick as () => void)();
  assert.deepEqual(clickedTabs, ['export']);

  const sheetTab = findElements(tabTree, el => el.type === 'button' && el.props['data-inspector-tab'] === 'sheet')[0];
  (sheetTab.props.onKeyDown as (e: unknown) => void)({ key: 'ArrowRight', preventDefault() {} });
  assert.deepEqual(clickedTabs, ['export', 'inspect']);
  assert.deepEqual(focusedTabs, ['inspect']);
});

test('DrawingAiCopilotBar builds structured prompts and wires Auto-Dim, Fix Issues, and AI GD&T callbacks', () => {
  const ctx: DrawingAiContext = {
    sheetName: 'Sheet 1',
    dimensionCount: 4,
    issueCodes: ['DIMENSION_OVERLAP', 'MISSING_HOLE_CALLOUT', 'DIMENSION_OVERLAP'],
    issueMessages: ['D1 overlaps D2', 'Hole H1 lacks callout'],
    scopeKind: 'part',
  };

  // Prompt builders include sheet name, dimension count, and deduplicated open issue codes.
  const gdtPrompt = buildDrawingGdtReviewPrompt(ctx);
  assert.match(gdtPrompt, /Sheet: Sheet 1/);
  assert.match(gdtPrompt, /4 dimensions/);
  assert.match(gdtPrompt, /DIMENSION_OVERLAP, MISSING_HOLE_CALLOUT/);
  assert.doesNotMatch(gdtPrompt, /DIMENSION_OVERLAP, MISSING_HOLE_CALLOUT, DIMENSION_OVERLAP/);

  const fixPrompt = buildDrawingFixIssuesPrompt(ctx);
  assert.match(fixPrompt, /D1 overlaps D2/);
  assert.match(fixPrompt, /Hole H1 lacks callout/);

  const autoDimPrompt = buildDrawingAutoDimPrompt(ctx);
  assert.match(autoDimPrompt, /Sheet: Sheet 1/);
  assert.match(autoDimPrompt, /auto-dimension/i);

  // Clean state renders disabled green "✓ 0 Issues".
  const cleanHtml = renderToStaticMarkup(
    createElement(DrawingAiCopilotBar, {
      context: { ...ctx, issueCodes: [] },
      canAutoDimension: true,
      canFixIssues: false,
      issueCount: 0,
      onAutoDimension() {},
      onFixIssues() {},
      onAskDrawingAi() {},
    }),
  );
  assert.match(cleanHtml, /✓ 0 Issues/);
  assert.match(cleanHtml, /class="dw-ai-btn clean"[^>]*disabled/);

  // Fixable issues state: direct Auto-Dim, direct Fix N Issues, Ask AI sub-buttons, and AI GD&T & Review.
  let autoDimCalls = 0;
  let fixCalls = 0;
  const aiPrompts: string[] = [];
  const tree = DrawingAiCopilotBar({
    context: ctx,
    canAutoDimension: true,
    canFixIssues: true,
    issueCount: 2,
    onAutoDimension: () => { autoDimCalls++; },
    onFixIssues: () => { fixCalls++; },
    onAskDrawingAi: prompt => { aiPrompts.push(prompt); },
  });

  const byAction = (action: string) =>
    findElements(tree, el => el.type === 'button' && el.props['data-ai-action'] === action)[0];

  (byAction('auto-dim').props.onClick as () => void)();
  (byAction('fix-issues').props.onClick as () => void)();
  (byAction('auto-dim-ai').props.onClick as () => void)();
  (byAction('ask-ai-fix').props.onClick as () => void)();
  (byAction('gdt-review').props.onClick as () => void)();

  assert.equal(autoDimCalls, 1);
  assert.equal(fixCalls, 1);
  assert.equal(aiPrompts.length, 3);
  assert.match(aiPrompts[0], /Lay out and auto-dimension/);
  assert.match(aiPrompts[1], /Fix the open drawing issues/);
  assert.match(aiPrompts[2], /Review this engineering drawing for GD&T/);

  // Manual/unfixable issues state: primary button becomes "Ask AI to fix" with badge and invokes onAskDrawingAi.
  const manualPrompts: string[] = [];
  const manualTree = DrawingAiCopilotBar({
    context: ctx,
    canAutoDimension: false,
    canFixIssues: false,
    issueCount: 2,
    onAutoDimension() { assert.fail('built-in auto-dim should not run when unavailable'); },
    onFixIssues() { assert.fail('built-in fix should not run when no automated fix exists'); },
    onAskDrawingAi: prompt => { manualPrompts.push(prompt); },
  });
  const manualHtml = renderToStaticMarkup(manualTree);
  assert.match(manualHtml, /Ask AI to fix/);
  assert.match(manualHtml, /class="dw-ai-badge">2<\/span>/);

  const manualFixBtn = findElements(manualTree, el => el.type === 'button' && el.props['data-ai-action'] === 'ask-ai-fix')[0];
  const fallbackAutoDimBtn = findElements(manualTree, el => el.type === 'button' && el.props['data-ai-action'] === 'auto-dim')[0];
  (manualFixBtn.props.onClick as () => void)();
  (fallbackAutoDimBtn.props.onClick as () => void)();
  assert.equal(manualPrompts.length, 2);
  assert.match(manualPrompts[0], /Fix the open drawing issues/);
  assert.match(manualPrompts[1], /Lay out and auto-dimension/);
});

// Accessible 4-tab right inspector (Sheet / Inspect / Checks / Export) for DrawingWorkspace.
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import {
  DRAWING_INSPECTOR_TABS,
  createInspectorTabState,
  nextInspectorTabByKey,
  selectInspectorTab,
  selectionSignature,
  syncInspectorTabForSelection,
  type DrawingInspectorTabId,
  type DrawingSelectionIdentity,
} from './inspectorTabState';

export interface DrawingInspectorTabsProps {
  activeTab?: DrawingInspectorTabId;
  defaultTab?: DrawingInspectorTabId;
  onSelectTab?(tab: DrawingInspectorTabId): void;
  selection?: DrawingSelectionIdentity;
  issueCount: number;
  panels?: Partial<Record<DrawingInspectorTabId, ReactNode>>;
  /** Lazy panel builder invoked only for the active tab, avoiding allocating inactive tabs' JSX. */
  renderPanel?(tab: DrawingInspectorTabId): ReactNode;
  /** Pre-memoized active panel node, allowing React.memo bailout during high-frequency canvas pointer/drag updates. */
  activePanel?: ReactNode;
}

export interface DrawingInspectorTabsViewProps {
  activeTab: DrawingInspectorTabId;
  onSelectTab(tab: DrawingInspectorTabId): void;
  hasSelection: boolean;
  issueCount: number;
  panels?: Partial<Record<DrawingInspectorTabId, ReactNode>>;
  renderPanel?(tab: DrawingInspectorTabId): ReactNode;
  activePanel?: ReactNode;
  setTabRef?(tab: DrawingInspectorTabId, el: HTMLButtonElement | null): void;
  focusTab?(tab: DrawingInspectorTabId): void;
}

export function DrawingInspectorTabsView({
  activeTab,
  onSelectTab,
  hasSelection,
  issueCount,
  panels,
  renderPanel,
  activePanel,
  setTabRef,
  focusTab,
}: DrawingInspectorTabsViewProps) {
  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const next = nextInspectorTabByKey(activeTab, event.key);
    if (!next) return;
    event.preventDefault();
    onSelectTab(next);
    focusTab?.(next);
  };

  return (
    <div className="dw-inspector">
      <div className="dw-tabs" role="tablist" aria-label="Drawing inspector">
        {DRAWING_INSPECTOR_TABS.map(tab => {
          const selected = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={el => {
                setTabRef?.(tab.id, el);
              }}
              id={`dw-tab-${tab.id}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={`dw-tabpanel-${tab.id}`}
              tabIndex={selected ? 0 : -1}
              data-inspector-tab={tab.id}
              className={'dw-tab' + (selected ? ' on' : '')}
              onClick={() => onSelectTab(tab.id)}
              onKeyDown={handleKeyDown}
            >
              <span>{tab.label}</span>
              {tab.id === 'inspect' && hasSelection && (
                <span className="dw-tab-dot" aria-label="Active selection" />
              )}
              {tab.id === 'checks' && issueCount > 0 && (
                <span
                  className="dw-tab-badge"
                  aria-label={`${issueCount} issue${issueCount === 1 ? '' : 's'}`}
                >
                  {issueCount}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div
        id={`dw-tabpanel-${activeTab}`}
        className="dw-tabpanel"
        role="tabpanel"
        aria-labelledby={`dw-tab-${activeTab}`}
      >
        {activePanel !== undefined ? activePanel : renderPanel ? renderPanel(activeTab) : panels?.[activeTab]}
      </div>
    </div>
  );
}

export function DrawingInspectorTabs({
  activeTab: controlledTab,
  defaultTab = 'sheet',
  onSelectTab,
  selection,
  issueCount,
  panels,
  renderPanel,
  activePanel,
}: DrawingInspectorTabsProps) {
  const [state, setState] = useState(() => createInspectorTabState(defaultTab));
  const tabRefs = useRef<Partial<Record<DrawingInspectorTabId, HTMLButtonElement | null>>>({});

  const selectionKey = selection ? selectionSignature(selection) : null;
  useEffect(() => {
    if (controlledTab !== undefined || !selection) return;
    setState(prev => syncInspectorTabForSelection(prev, selection));
  }, [controlledTab, selectionKey]);

  const activeTab = controlledTab ?? state.tab;
  const hasSelection = selectionKey !== null;

  const activate = (next: DrawingInspectorTabId) => {
    if (controlledTab === undefined) {
      setState(prev => selectInspectorTab(prev, next));
    }
    onSelectTab?.(next);
  };

  return (
    <DrawingInspectorTabsView
      activeTab={activeTab}
      onSelectTab={activate}
      hasSelection={hasSelection}
      issueCount={issueCount}
      panels={panels}
      renderPanel={renderPanel}
      activePanel={activePanel}
      setTabRef={(tab, el) => {
        tabRefs.current[tab] = el;
      }}
      focusTab={tab => {
        tabRefs.current[tab]?.focus();
      }}
    />
  );
}

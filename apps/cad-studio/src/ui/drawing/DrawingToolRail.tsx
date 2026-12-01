// Compact 6-group left tool rail with keyboard-accessible flyout menus for DrawingWorkspace.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { Icon, Kbd } from '../atoms';
import type { Tool } from './workspaceTypes';
import {
  DRAWING_TOOL_GROUPS,
  activeToolForGroup,
  defaultLastToolByGroup,
  drawingToolById,
  isFlyoutGroup,
  nextOpenFlyout,
  rememberGroupTool,
  type DrawingToolGroupId,
} from './drawingToolGroups';

export interface DrawingToolRailProps {
  tool: Tool;
  onSelectTool(tool: Tool): void;
  onOpenShortcutHelp(): void;
  shortcutButtonRef?: RefObject<HTMLButtonElement | null>;
  onFitSheet(): void;
  /** Controlled flyout group id (optional; defaults to internal state). */
  openGroup?: DrawingToolGroupId | null;
  onOpenGroupChange?(group: DrawingToolGroupId | null): void;
  lastByGroup?: Partial<Record<DrawingToolGroupId, Tool>>;
}

export interface DrawingToolRailViewProps {
  tool: Tool;
  openGroup: DrawingToolGroupId | null;
  lastByGroup: Partial<Record<DrawingToolGroupId, Tool>>;
  onOpenGroupChange(group: DrawingToolGroupId | null): void;
  onSelectTool(tool: Tool): void;
  onOpenShortcutHelp(): void;
  onFitSheet(): void;
  railRef?: RefObject<HTMLElement | null>;
  shortcutButtonRef?: RefObject<HTMLButtonElement | null>;
  setTriggerRef?(groupId: DrawingToolGroupId, el: HTMLButtonElement | null): void;
  focusTrigger?(groupId: DrawingToolGroupId): void;
}

export function DrawingToolRailView({
  tool,
  openGroup,
  lastByGroup,
  onOpenGroupChange,
  onSelectTool,
  onOpenShortcutHelp,
  onFitSheet,
  railRef,
  shortcutButtonRef,
  setTriggerRef,
  focusTrigger,
}: DrawingToolRailViewProps) {
  const handleMenuKeyDown = (groupId: DrawingToolGroupId, event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      onOpenGroupChange(null);
      focusTrigger?.(groupId);
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button[role="menuitemradio"]'));
    if (!items.length) return;
    event.preventDefault();
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    const nextIndex =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : event.key === 'ArrowDown'
            ? (index + 1 + items.length) % items.length
            : (index - 1 + items.length) % items.length;
    items[nextIndex]?.focus();
  };

  return (
    <nav ref={railRef} className="card dw-tools" aria-label="Drawing tools">
      {DRAWING_TOOL_GROUPS.map(group => {
        const flyout = isFlyoutGroup(group);
        const groupActive = group.tools.includes(tool);
        const displayTool = activeToolForGroup(group, tool, lastByGroup);
        const isOpen = flyout && openGroup === group.id;

        if (!flyout) {
          return (
            <button
              key={group.id}
              type="button"
              className={'tool' + (groupActive ? ' on' : '')}
              data-tool-group={group.id}
              data-active-tool={displayTool.tool}
              aria-label={displayTool.label}
              aria-pressed={groupActive}
              data-tip={displayTool.label}
              data-tip-key={displayTool.key}
              data-tip-desc={displayTool.hint}
              data-tip-focus
              onClick={() => {
                onOpenGroupChange(null);
                onSelectTool(displayTool.tool);
              }}
            >
              <Icon name={displayTool.icon} />
            </button>
          );
        }

        const menuId = `dw-flyout-${group.id}`;
        return (
          <div key={group.id} className="dw-tool-group" data-tool-group={group.id}>
            <button
              ref={el => {
                setTriggerRef?.(group.id, el);
              }}
              type="button"
              className={'tool dw-flyout-trigger' + (groupActive ? ' on' : '') + (isOpen ? ' open' : '')}
              data-tool-group={group.id}
              data-active-tool={displayTool.tool}
              aria-label={group.label}
              aria-haspopup="menu"
              aria-expanded={isOpen}
              aria-controls={menuId}
              aria-pressed={groupActive}
              data-tip={`${group.label} · ${displayTool.label}`}
              data-tip-key={displayTool.key}
              data-tip-desc={displayTool.hint}
              data-tip-focus
              onClick={() => onOpenGroupChange(nextOpenFlyout(openGroup, group.id))}
              onKeyDown={event => {
                if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
                  event.preventDefault();
                  onOpenGroupChange(group.id);
                } else if (event.key === 'Escape' && isOpen) {
                  event.preventDefault();
                  event.stopPropagation();
                  onOpenGroupChange(null);
                }
              }}
            >
              <Icon name={displayTool.icon} />
              <span className="dw-flyout-caret" aria-hidden="true" />
            </button>
            {isOpen && (
              <div
                id={menuId}
                className="card dw-flyout"
                role="menu"
                aria-label={group.label}
                onKeyDown={event => handleMenuKeyDown(group.id, event)}
              >
                <div className="dw-flyout-title">{group.label}</div>
                {group.tools.map(memberId => {
                  const member = drawingToolById(memberId);
                  const memberActive = tool === member.tool;
                  return (
                    <button
                      key={member.tool}
                      type="button"
                      role="menuitemradio"
                      aria-checked={memberActive}
                      className={'dw-flyout-item' + (memberActive ? ' on' : '')}
                      data-tool={member.tool}
                      data-tip={member.label}
                      data-tip-key={member.key}
                      data-tip-desc={member.hint}
                      onClick={() => {
                        onSelectTool(member.tool);
                        onOpenGroupChange(null);
                      }}
                    >
                      <Icon name={member.icon} small />
                      <span className="dw-flyout-label">{member.label}</span>
                      <Kbd>{member.key}</Kbd>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        );
      })}
      <div className="sep" />
      <button
        ref={shortcutButtonRef}
        type="button"
        className="tool"
        aria-label="Drawing keyboard shortcuts"
        data-tip="Drawing keyboard shortcuts"
        data-tip-key="?"
        data-tip-focus
        onClick={() => {
          onOpenGroupChange(null);
          onOpenShortcutHelp();
        }}
      >
        ?
      </button>
      <button
        type="button"
        className="tool"
        aria-label="Fit sheet"
        title="Fit the sheet"
        onClick={() => {
          onOpenGroupChange(null);
          onFitSheet();
        }}
      >
        <Icon name="fit_screen" />
      </button>
    </nav>
  );
}

export function DrawingToolRail({
  tool,
  onSelectTool,
  onOpenShortcutHelp,
  shortcutButtonRef,
  onFitSheet,
  openGroup: controlledOpenGroup,
  onOpenGroupChange,
  lastByGroup: initialLastByGroup,
}: DrawingToolRailProps) {
  const [internalOpenGroup, setInternalOpenGroup] = useState<DrawingToolGroupId | null>(null);
  const openGroup = controlledOpenGroup !== undefined ? controlledOpenGroup : internalOpenGroup;
  const setOpenGroup = useCallback(
    (next: DrawingToolGroupId | null) => {
      if (controlledOpenGroup === undefined) setInternalOpenGroup(next);
      onOpenGroupChange?.(next);
    },
    [controlledOpenGroup, onOpenGroupChange],
  );

  const [lastByGroup, setLastByGroup] = useState<Record<DrawingToolGroupId, Tool>>(() => ({
    ...defaultLastToolByGroup(),
    ...initialLastByGroup,
  }));

  const railRef = useRef<HTMLElement>(null);
  const triggerRefs = useRef<Partial<Record<DrawingToolGroupId, HTMLButtonElement | null>>>({});

  useEffect(() => {
    setLastByGroup(prev => rememberGroupTool(prev, tool));
  }, [tool]);

  // Dismiss any open flyout on outside pointer down or Escape.
  useEffect(() => {
    if (!openGroup) return;
    const onPointerDown = (event: PointerEvent) => {
      if (railRef.current && !railRef.current.contains(event.target as Node)) {
        setOpenGroup(null);
      }
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      const returnTrigger = triggerRefs.current[openGroup];
      setOpenGroup(null);
      returnTrigger?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [openGroup, setOpenGroup]);

  return (
    <DrawingToolRailView
      tool={tool}
      openGroup={openGroup}
      lastByGroup={{ ...lastByGroup, ...initialLastByGroup }}
      onOpenGroupChange={setOpenGroup}
      onSelectTool={next => {
        setLastByGroup(prev => rememberGroupTool(prev, next));
        onSelectTool(next);
      }}
      onOpenShortcutHelp={onOpenShortcutHelp}
      onFitSheet={onFitSheet}
      railRef={railRef}
      shortcutButtonRef={shortcutButtonRef}
      setTriggerRef={(groupId, el) => {
        triggerRefs.current[groupId] = el;
      }}
      focusTrigger={groupId => {
        triggerRefs.current[groupId]?.focus();
      }}
    />
  );
}

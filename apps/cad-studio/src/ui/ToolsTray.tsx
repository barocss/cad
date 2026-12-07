// Keep as many tools inline as the top bar can fit, with one slot for More tools when needed.
import { cloneElement, isValidElement, useLayoutEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { ToolIconButton } from '@/components/ui/tool-button';
import { Icon } from './atoms';
import { ExportMenu } from './ExportMenu';
import { TemplatePicker } from './TemplatePicker';
import { computeVariableWidthFit } from './toolsTrayFit';

export { computeVariableWidthFit };

const px = (value: string) => Number.parseFloat(value) || 0;

function fitting(
  tray: HTMLElement,
  keys: readonly string[],
  cachedWidths: Map<string, number>,
): number {
  const bar = tray.parentElement;
  const fallbackSlot = tray.querySelector('button.tool:not(.tool-labeled)')?.getBoundingClientRect().width
    ?? tray.querySelector('button.tool')?.getBoundingClientRect().width;
  if (!bar || !fallbackSlot) return keys.length;

  // Record exact rendered widths (including horizontal margins) of currently inline items.
  let inlineIdx = 0;
  for (const child of Array.from(tray.children)) {
    if (child.classList.contains('tools-more-anchor')) continue;
    const key = keys[inlineIdx];
    if (key !== undefined) {
      const st = getComputedStyle(child);
      const w = child.getBoundingClientRect().width + px(st.marginLeft) + px(st.marginRight);
      if (w > 0) cachedWidths.set(key, w);
    }
    inlineIdx++;
  }

  const style = getComputedStyle(bar);
  let room = bar.getBoundingClientRect().width - px(style.paddingLeft) - px(style.paddingRight)
    - px(style.borderLeftWidth) - px(style.borderRightWidth);
  let shown = 0;
  for (const el of Array.from(bar.children)) {
    const childStyle = getComputedStyle(el);
    if (childStyle.display === 'none' || childStyle.position === 'absolute' || childStyle.position === 'fixed') continue;
    shown++;
    if (el === tray || el.classList.contains('grow')) continue;
    room -= el.getBoundingClientRect().width + px(childStyle.marginLeft) + px(childStyle.marginRight);
  }
  room -= px(style.columnGap) * Math.max(0, shown - 1);
  const gap = px(getComputedStyle(tray).columnGap);
  const itemWidths = keys.map(k => cachedWidths.get(k) ?? fallbackSlot);
  return computeVariableWidthFit(itemWidths, room, gap, fallbackSlot);
}

type ToolProps = { hidden?: boolean; disabled?: boolean; 'aria-label'?: string; inOverflow?: boolean; onCloseOverflow?: () => void };

export function ToolsTray({ items }: { items: readonly ReactNode[] }) {
  const tools = items.filter((item): item is ReactElement<ToolProps> => isValidElement<ToolProps>(item) && !item.props.hidden);
  const toolKeys = tools.map((item, idx) => String(item.key ?? idx));
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const measuredFit = useRef(tools.length);
  const cachedWidthsRef = useRef<Map<string, number>>(new Map());
  const focusAfterResize = useRef<{ element: HTMLElement; label: string | null } | null>(null);
  const [fit, setFit] = useState(tools.length), [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    const tray = ref.current, bar = tray?.parentElement; if (!tray || !bar) return;
    const measure = () => {
      const next = fitting(tray, toolKeys, cachedWidthsRef.current);
      if (next === measuredFit.current) return;
      measuredFit.current = next;
      const active = document.activeElement;
      if (active instanceof HTMLElement && tray.contains(active)) {
        const menuItem = active.closest('.tools-more [role="menuitem"]');
        focusAfterResize.current = { element: active, label: (menuItem ?? active).getAttribute('aria-label') };
      }
      setOpen(false);
      setFit(next);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bar); for (const el of Array.from(bar.children)) ro.observe(el);
    return () => ro.disconnect();
  }, [toolKeys.join('|')]);
  useLayoutEffect(() => {
    const pending = focusAfterResize.current;
    focusAfterResize.current = null;
    if (!pending || pending.element.isConnected) return;
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button.tool:not(:disabled)') ?? [])]
      .filter(button => !button.closest('.tools-more'));
    const sameTool = buttons.find(button => button.getAttribute('aria-label') === pending.label);
    (sameTool ?? trigger.current ?? buttons.at(-1))?.focus({ preventScroll: true });
  }, [fit]);

  const rest = tools.slice(fit);
  return <div className="tools-tray" role="toolbar" aria-label="Tools bar" ref={ref}>
    {tools.slice(0, fit)}
    {rest.length > 0 && <span className="tools-more-anchor">
      <DropdownMenu open={open} onOpenChange={setOpen} modal={false}>
        <DropdownMenuTrigger asChild>
          <ToolIconButton ref={trigger} state={open ? 'on' : 'idle'} aria-label="More tools" data-tip="More tools"
            data-tip-desc={`${rest.length} more`} onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ' || event.key === 'ArrowDown') event.stopPropagation();
            }}>
            <Icon name="more_vert" />
          </ToolIconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent portal={false} className="card tools-more min-w-0 p-2 has-[.templates]:overflow-visible has-[.export-menu]:overflow-visible"
          aria-label="More tools" align="end" loop onKeyDown={event => event.stopPropagation()}
          onEscapeKeyDown={event => event.stopPropagation()}
          onCloseAutoFocus={event => {
            // A resize can already have focused the tool that moved inline.
            const active = document.activeElement;
            if (active !== trigger.current && ref.current?.contains(active) && !active?.closest('.tools-more')) event.preventDefault();
          }}>
          {rest.map(item => item.type === TemplatePicker ? cloneElement(item, { inOverflow: true })
            : item.type === ExportMenu ? cloneElement(item, { inOverflow: true, onCloseOverflow: () => setOpen(false) })
            : <DropdownMenuItem key={item.key} asChild className="p-0" disabled={item.props.disabled} textValue={item.props['aria-label']}>
              {item}
            </DropdownMenuItem>)}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>}
  </div>;
}

import type { ReactNode } from 'react';
import { Icon } from '../ui/atoms';
import { CHAT_STRIP } from './useLayout';

/**
 * The right dock (G12b): contextual inspector and tabbed inspection tools (`Properties`, `Display`, `Labs`).
 * Where the window has no room for it beside the centre it is a strip at the stage's right
 * edge, and its button opens it as a sheet over the viewport (over no other panel).
 */
export function Dock({ width, docked, collapsed = false, sheet, sheetRightOffset = 0, hideStrip = false, onSheet, header, children }: {
  width: number; docked: boolean; collapsed?: boolean; sheet: boolean; sheetRightOffset?: number; hideStrip?: boolean; onSheet(open: boolean): void; header?: ReactNode; children: ReactNode;
}) {
  // (A plain scroll column: Radix's ScrollArea lets wide content grow past it, and the panels are as wide as they are.)
  const body = (
    <>
      {header}
      <div className="dock-scroll"><div className="dock-body">{children}</div></div>
    </>
  );
  if (docked) {
    if (collapsed) return null;
    return <aside className="dock" style={{ width }} aria-label="Dock">{body}</aside>;
  }
  if (hideStrip) {
    return sheet ? <aside className="dock sheet" style={{ width, right: sheetRightOffset }} aria-label="Dock">{body}</aside> : null;
  }
  return <>
    <div className="dock-strip" style={{ width: CHAT_STRIP }}>
      <button className={'tool' + (sheet ? ' on' : '')} aria-label={sheet ? 'Close the dock' : 'Open the dock'} title={sheet ? 'Close the dock' : 'The Browser, the inspector and the panels'} onClick={() => onSheet(!sheet)}>
        <Icon name={sheet ? 'right_panel_close' : 'right_panel_open'} /></button>
    </div>
    {sheet && <aside className="dock sheet" style={{ width, right: CHAT_STRIP + sheetRightOffset }} aria-label="Dock">{body}</aside>}
  </>;
}

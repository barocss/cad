import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ToolIconButton } from '@/components/ui/tool-button';
import { useExclusivePopover } from '../app/popoverBus';
import { Icon } from './atoms';

export interface ExportMenuExchange {
  stl(): void;
  threeMf(): Promise<void> | void;
  sendToSlicer?: { run(): Promise<void> | void; label?: string; disabled?: boolean; title?: string };
  step(): Promise<void> | void;
  releaseBundle?: { run(): Promise<void> | void; disabled?: boolean; title?: string };
  editableCopy?: { run(): Promise<void> | void; disabled: boolean };
  iges?: () => Promise<void> | void;
  urdf?: { run(): Promise<void> | void; disabled?: boolean; title?: string };
  mjcf?: { run(): Promise<void> | void; disabled?: boolean; title?: string };
}

export interface ExportMenuItemDef {
  id: string;
  group: 'cad' | 'robot';
  label: string;
  description: string;
  icon: string;
  disabled: boolean;
  title?: string;
  run(): void;
}

export function buildExportMenuItems(exchange: ExportMenuExchange): ExportMenuItemDef[] {
  const items: ExportMenuItemDef[] = [
    {
      id: 'stl',
      group: 'cad',
      label: 'Export STL',
      description: 'Mesh · .stl',
      icon: 'download',
      disabled: false,
      run: () => exchange.stl(),
    },
    {
      id: '3mf',
      group: 'cad',
      label: 'Export 3MF',
      description: 'Slicer + colours · .3mf',
      icon: 'print',
      disabled: false,
      run: () => void exchange.threeMf(),
    },
    ...(exchange.sendToSlicer ? [{
      id: 'send-to-slicer',
      group: 'cad' as const,
      label: exchange.sendToSlicer.label ? `Send to ${exchange.sendToSlicer.label}` : 'Send to Slicer',
      description: 'Oriented slicer handoff',
      icon: 'print',
      disabled: Boolean(exchange.sendToSlicer.disabled),
      title: exchange.sendToSlicer.title,
      run: () => void exchange.sendToSlicer!.run(),
    }] : []),
    {
      id: 'step',
      group: 'cad',
      label: 'Export STEP',
      description: 'Exact solids · .step',
      icon: 'deployed_code_update',
      disabled: false,
      run: () => void exchange.step(),
    },
  ];
  if (exchange.releaseBundle) {
    const releaseBundle = exchange.releaseBundle;
    items.push({
      id: 'release-evidence-bundle',
      group: 'cad',
      label: 'Export Release Evidence Pack',
      description: 'BCAD, STEP, 2D SVG/PDF, BOM CSV & SHA-256 certificate (.zip)',
      icon: 'check_circle',
      disabled: Boolean(releaseBundle.disabled),
      title: releaseBundle.title,
      run: () => void releaseBundle.run(),
    });
  }
  if (exchange.editableCopy) {
    const editableCopy = exchange.editableCopy;
    items.push({
      id: 'editable-step-copy',
      group: 'cad',
      label: 'Review editable STEP copy',
      description: 'Editable .bcad copy',
      icon: 'file_copy',
      disabled: editableCopy.disabled,
      run: () => void editableCopy.run(),
    });
  }
  if (exchange.iges) {
    const iges = exchange.iges;
    items.push({
      id: 'iges',
      group: 'cad',
      label: 'Export IGES',
      description: 'Curves & surfaces · .igs',
      icon: 'polyline',
      disabled: false,
      run: () => void iges(),
    });
  }
  if (exchange.urdf) {
    const urdf = exchange.urdf;
    items.push({
      id: 'urdf',
      group: 'robot',
      label: 'Export URDF',
      description: 'Robotics package · .zip',
      icon: 'account_tree',
      disabled: Boolean(urdf.disabled),
      title: urdf.title ?? (urdf.disabled ? 'Parts are still evaluating' : undefined),
      run: () => void urdf.run(),
    });
  }
  if (exchange.mjcf) {
    const mjcf = exchange.mjcf;
    items.push({
      id: 'mjcf',
      group: 'robot',
      label: 'Export MJCF',
      description: 'MuJoCo XML · .zip',
      icon: 'widgets',
      disabled: Boolean(mjcf.disabled),
      title: mjcf.title ?? (mjcf.disabled ? 'Parts are still evaluating' : undefined),
      run: () => void mjcf.run(),
    });
  }
  return items;
}

export interface ExportMenuProps {
  exchange: ExportMenuExchange;
  state?: { open: boolean; setOpen: Dispatch<SetStateAction<boolean>> };
  defaultOpen?: boolean;
  inOverflow?: boolean;
  onCloseOverflow?: () => void;
}

function enabledMenuButtons(container: HTMLElement | null): HTMLButtonElement[] {
  return [...(container?.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)') ?? [])];
}

export function ExportMenu({ exchange, state, defaultOpen = false, inOverflow, onCloseOverflow }: ExportMenuProps) {
  const [internalOpen, setInternalOpen] = useState(defaultOpen);
  const open = state ? state.open : internalOpen;
  const setOpen = state ? state.setOpen : setInternalOpen;
  const anchor = useRef<HTMLSpanElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const focusOnOpen = useRef(false);

  const items = buildExportMenuItems(exchange);
  const cadItems = items.filter(item => item.group === 'cad');
  const robotItems = items.filter(item => item.group === 'robot');

  useEffect(() => {
    if (inOverflow) return () => setOpen(false);
  }, [inOverflow, setOpen]);

  useExclusivePopover('export', open && !inOverflow, () => setOpen(false));

  useLayoutEffect(() => {
    if (open && focusOnOpen.current) {
      focusOnOpen.current = false;
      enabledMenuButtons(panel.current)[0]?.focus({ preventScroll: true });
    }
  }, [open, inOverflow]);

  useEffect(() => {
    if (!open || inOverflow) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !anchor.current?.contains(target)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open, inOverflow, setOpen]);

  const handleMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape') {
      setOpen(false);
      if (!inOverflow) {
        event.stopPropagation();
        trigger.current?.focus({ preventScroll: true });
      }
      return;
    }
    if (inOverflow) event.stopPropagation();
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return;
    const buttons = enabledMenuButtons(panel.current);
    if (!buttons.length) return;
    event.preventDefault();
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === 'Home') buttons[0].focus({ preventScroll: true });
    else if (event.key === 'End') buttons[buttons.length - 1].focus({ preventScroll: true });
    else if (event.key === 'ArrowDown') buttons[(current + 1 + buttons.length) % buttons.length].focus({ preventScroll: true });
    else buttons[(current - 1 + buttons.length) % buttons.length].focus({ preventScroll: true });
  };

  const choose = (item: ExportMenuItemDef) => {
    if (item.disabled) return;
    setOpen(false);
    onCloseOverflow?.();
    item.run();
  };

  const triggerButton = <ToolIconButton
    ref={trigger}
    className={inOverflow ? 'export-trigger' : 'export-trigger tool-labeled'}
    state={open ? 'on' : 'idle'}
    aria-label="Export"
    aria-haspopup="menu"
    aria-expanded={open}
    data-tip="Export"
    data-tip-desc="Export STL, 3MF, STEP, IGES or robot packages"
    onKeyDown={event => {
      if (!inOverflow && event.key === 'ArrowDown') {
        event.preventDefault();
        focusOnOpen.current = true;
        setOpen(true);
      }
    }}
    onClick={event => {
      focusOnOpen.current = event.detail === 0;
      setOpen(value => !value);
    }}
  >
    <Icon name="download" small={!inOverflow} />
    {!inOverflow && <span>Export</span>}
    <span className="export-caret" aria-hidden="true">▾</span>
  </ToolIconButton>;

  const renderItem = (item: ExportMenuItemDef) => (
    <button
      key={item.id}
      type="button"
      role="menuitem"
      className="export-item"
      aria-label={item.label}
      disabled={item.disabled}
      title={item.title}
      onClick={() => choose(item)}
    >
      <Icon name={item.icon} small />
      <span className="export-item-copy">
        <span className="export-item-title">{item.label}</span>
        <span className="export-item-desc">{item.description}</span>
      </span>
    </button>
  );

  return (
    <span ref={anchor} className="export-anchor">
      {inOverflow
        ? <DropdownMenuItem asChild className="p-0" textValue="Export" onSelect={event => event.preventDefault()}>{triggerButton}</DropdownMenuItem>
        : triggerButton}
      {open && (
        <div
          ref={panel}
          className="card export-menu"
          role="menu"
          aria-label="Export"
          onKeyDown={handleMenuKeyDown}
        >
          <div className="card-title">EXPORT</div>
          <div className="export-group" role="group" aria-label="CAD and mesh formats">
            {cadItems.map(renderItem)}
          </div>
          {robotItems.length > 0 && (
            <>
              <div className="export-sep" role="separator" />
              <div className="card-title">ROBOTICS</div>
              <div className="export-group" role="group" aria-label="Robot formats">
                {robotItems.map(renderItem)}
              </div>
            </>
          )}
        </div>
      )}
    </span>
  );
}

import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type KeyboardEvent, type SetStateAction } from 'react';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { ToolIconButton } from '@/components/ui/tool-button';
import { Icon } from './atoms';

export interface ExportMenuExchange {
  stl(): void;
  threeMf(): Promise<void> | void;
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
      description: 'A mesh for printing',
      icon: 'download',
      disabled: false,
      run: () => exchange.stl(),
    },
    {
      id: '3mf',
      group: 'cad',
      label: 'Export 3MF',
      description: 'For a slicer: bodies, materials, colours, the print orientation',
      icon: 'print',
      disabled: false,
      run: () => void exchange.threeMf(),
    },
    {
      id: 'step',
      group: 'cad',
      label: 'Export STEP',
      description: 'The exact solids, for other CAD',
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
      description: 'Check a separate BCAD copy before saving',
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
      description: 'The visible curves and surfaces',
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
      description: 'Robotics kinematic package & meshes (.zip)',
      icon: 'account_tree',
      disabled: Boolean(urdf.disabled),
      title: urdf.title ?? (urdf.disabled ? 'The parts are still being evaluated' : undefined),
      run: () => void urdf.run(),
    });
  }
  if (exchange.mjcf) {
    const mjcf = exchange.mjcf;
    items.push({
      id: 'mjcf',
      group: 'robot',
      label: 'Export MJCF',
      description: 'MuJoCo XML & meshes (.zip)',
      icon: 'widgets',
      disabled: Boolean(mjcf.disabled),
      title: mjcf.title ?? (mjcf.disabled ? 'The parts are still being evaluated' : undefined),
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
    className="export-trigger"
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
    <Icon name="download" />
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

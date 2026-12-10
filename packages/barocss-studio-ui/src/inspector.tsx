import type { ComponentProps, ReactNode } from 'react';
import { cn } from './utils';

/**
 * Segmented dock tab bar (`role="tablist"`) for top-level CAD studio panels
 * (e.g., `Tree | Specs | Versions` or `Properties | Display | Labs`).
 */
function DockTabs({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      role="tablist"
      data-slot="dock-tabs"
      className={cn(
        'flex gap-0.5 rounded-[7px] border border-border/70 bg-[var(--studio-field)] p-0.5',
        className,
      )}
      {...props}
    />
  );
}

export interface DockTabProps extends ComponentProps<'button'> {
  active?: boolean;
  badge?: ReactNode;
  cadTabId?: string;
}

function DockTab({ active = false, badge, cadTabId, className, children, ...props }: DockTabProps) {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={active}
      data-slot="dock-tab"
      data-state={active ? 'active' : 'inactive'}
      data-cad-tab={cadTabId}
      className={cn(
        'inline-flex h-[26px] min-w-0 flex-1 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-[5px] border-0 px-2 text-[12px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
        active
          ? 'bg-[var(--studio-surface-active)] font-semibold text-foreground shadow-2xs'
          : 'bg-transparent text-foreground/80 hover:bg-accent hover:text-foreground',
        className,
      )}
      {...props}
    >
      {children}
      {badge !== undefined && badge !== null && badge !== false && (
        <span
          data-slot="dock-tab-badge"
          className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 font-mono text-[10px] font-semibold text-primary-foreground"
        >
          {badge}
        </span>
      )}
    </button>
  );
}

export interface InspectorSectionProps extends Omit<ComponentProps<'section'>, 'title'> {
  title?: ReactNode;
  meta?: ReactNode;
}

/**
 * Structured CAD inspector section with uppercase 10.5px header, optional trailing metadata/pill,
 * and subtle top divider when stacked inside an inspector body.
 */
function InspectorSection({ title, meta, className, children, ...props }: InspectorSectionProps) {
  return (
    <section
      data-slot="inspector-section"
      className={cn('flex flex-col gap-2 [&+&]:border-t [&+&]:border-border/60 [&+&]:pt-3', className)}
      {...props}
    >
      {(title || meta) && (
        <div className="flex items-center justify-between gap-2">
          {title && (
            <span className="text-[10.5px] font-semibold tracking-[0.06em] text-muted-foreground uppercase">
              {title}
            </span>
          )}
          {meta}
        </div>
      )}
      {children}
    </section>
  );
}

/** 2-column compact engineering telemetry grid (`Mass`, `Volume`, `Surface`, `COM`, wide `Bounds`). */
function MetricGrid({ className, ...props }: ComponentProps<'div'>) {
  return <div data-slot="metric-grid" className={cn('grid grid-cols-2 gap-1.5', className)} {...props} />;
}

export interface MetricCardProps extends ComponentProps<'div'> {
  label: ReactNode;
  value: ReactNode;
  wide?: boolean;
  action?: ReactNode;
}

function MetricCard({ label, value, wide = false, action, className, ...props }: MetricCardProps) {
  return (
    <div
      data-slot="metric-card"
      data-wide={wide ? 'true' : undefined}
      className={cn(
        'flex min-w-0 rounded-[7px] border border-border/60 bg-[var(--studio-field)] px-2.5 py-2',
        wide ? 'col-span-2 flex-row items-center justify-between gap-2' : 'flex-col gap-0.5',
        className,
      )}
      {...props}
    >
      <div className="min-w-0">
        <span className="block text-[10.5px] leading-tight font-medium text-muted-foreground">{label}</span>
        <b className="block truncate font-mono text-[12px] leading-snug font-semibold text-foreground tabular-nums">
          {value}
        </b>
      </div>
      {action}
    </div>
  );
}

/** 3-slot inline toggle strip for quick CAD visibility/display toggles (`Visible`, `Ghost`, `Box`). */
function TogglePillBar({ className, ...props }: ComponentProps<'div'>) {
  return (
    <div
      role="group"
      data-slot="toggle-pill-bar"
      className={cn('grid grid-cols-3 gap-1.5', className)}
      {...props}
    />
  );
}

export interface TogglePillProps extends Omit<ComponentProps<'input'>, 'type'> {
  label: ReactNode;
  compact?: boolean;
}

function TogglePill({ label, checked, compact = false, className, ...props }: TogglePillProps) {
  return (
    <label
      data-slot="toggle-pill"
      data-state={checked ? 'on' : 'off'}
      className={cn(
        'inline-flex cursor-pointer select-none items-center justify-center gap-1.5 rounded-md border font-medium transition-colors',
        compact ? 'h-6 px-2 text-[11px]' : 'h-7 px-2 text-[11.5px]',
        checked
          ? 'border-[var(--studio-accent-border)] bg-[var(--studio-accent-soft)] font-semibold text-[var(--studio-accent-text)]'
          : 'border-border bg-secondary text-foreground/85 hover:border-[var(--studio-border-strong)] hover:text-foreground',
        className,
      )}
    >
      <input type="checkbox" checked={checked} className="size-3.5 cursor-pointer accent-[var(--studio-accent)]" {...props} />
      <span>{label}</span>
    </label>
  );
}

export interface InspectorAccordionProps extends ComponentProps<'details'> {
  summary: ReactNode;
}

/** Collapsible CAD disclosure card (`Inertia details`, `Diagnostics`, `Edge continuity`). */
function InspectorAccordion({ summary, className, children, ...props }: InspectorAccordionProps) {
  return (
    <details
      data-slot="inspector-accordion"
      className={cn(
        'group overflow-hidden rounded-[7px] border border-border/60 bg-[var(--studio-field)]',
        className,
      )}
      {...props}
    >
      <summary className="flex cursor-pointer list-none select-none items-center gap-1.5 px-2.5 py-2 text-[12px] font-medium text-foreground/85 transition-colors hover:bg-accent hover:text-foreground [&::-webkit-details-marker]:hidden">
        <span aria-hidden="true" className="text-[10px] text-muted-foreground transition-transform group-open:rotate-90">
          ▸
        </span>
        <span className="min-w-0 flex-1">{summary}</span>
      </summary>
      <div className="flex flex-col gap-1 border-t border-border/60 px-2.5 pt-1.5 pb-2">{children}</div>
    </details>
  );
}

export {
  DockTabs,
  DockTab,
  InspectorSection,
  MetricGrid,
  MetricCard,
  TogglePillBar,
  TogglePill,
  InspectorAccordion,
};

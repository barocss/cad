import type { ComponentProps, ReactNode } from 'react';
import { cn } from './utils';

export interface FieldRowProps extends Omit<ComponentProps<'div'>, 'children'> {
  label: ReactNode;
  htmlFor?: string;
  children: ReactNode;
  /** Keep label & control flex-between (`between`) or aligned on a 2-column CAD inspector grid (`grid`). */
  layout?: 'grid' | 'between';
}

/**
 * Standardized CAD inspector form row with a legible 12px secondary-ink label
 * and an overflow-safe right control slot (`min-w-0`).
 */
function FieldRow({ label, htmlFor, children, layout = 'between', className, ...props }: FieldRowProps) {
  return (
    <div
      data-slot="field-row"
      data-layout={layout}
      className={cn(
        layout === 'grid'
          ? 'grid min-h-7 grid-cols-[minmax(84px,1fr)_minmax(0,1.45fr)] items-center gap-2'
          : 'flex min-h-7 items-center justify-between gap-2',
        className,
      )}
      {...props}
    >
      {htmlFor ? (
        <label
          htmlFor={htmlFor}
          className="shrink-0 text-[12px] leading-snug font-normal text-[var(--studio-ink-secondary)]"
        >
          {label}
        </label>
      ) : (
        <span className="shrink-0 text-[12px] leading-snug font-normal text-[var(--studio-ink-secondary)]">
          {label}
        </span>
      )}
      <div className="flex min-w-0 flex-1 items-center justify-end gap-1.5">{children}</div>
    </div>
  );
}

export type PropertyTone = 'default' | 'muted' | 'ok' | 'warn' | 'danger';

const PROPERTY_TONE_CLASS: Record<PropertyTone, string> = {
  default: 'text-foreground',
  muted: 'text-muted-foreground',
  ok: 'text-[var(--studio-ok)]',
  warn: 'text-[var(--studio-warn)]',
  danger: 'text-[var(--studio-danger)]',
};

export interface PropertyRowProps extends ComponentProps<'div'> {
  label: ReactNode;
  value: ReactNode;
  mono?: boolean;
  tone?: PropertyTone;
}

/**
 * Compact key-value engineering readout row (`tabular-nums`, wrap-safe).
 * Replaces ad-hoc `<div className="kv">` rows across inspectors and simulation panels.
 */
function PropertyRow({ label, value, mono = true, tone = 'default', className, ...props }: PropertyRowProps) {
  return (
    <div
      data-slot="property-row"
      data-tone={tone}
      className={cn('flex min-h-6 items-baseline justify-between gap-2 text-[12px]', className)}
      {...props}
    >
      <span className="shrink-0 whitespace-nowrap text-[var(--studio-ink-secondary)]">{label}</span>
      <span
        className={cn(
          'min-w-0 text-right leading-snug break-words',
          mono && 'font-mono text-[11.5px] tabular-nums',
          PROPERTY_TONE_CLASS[tone],
        )}
      >
        {value}
      </span>
    </div>
  );
}

export interface CheckboxFieldProps extends Omit<ComponentProps<'input'>, 'type'> {
  label: ReactNode;
  description?: string;
}

/** Accessible 28px checkbox row with Cobalt accent and legible 12px label. */
function CheckboxField({ label, description, className, title, ...props }: CheckboxFieldProps) {
  return (
    <label
      data-slot="checkbox-field"
      title={title ?? description}
      className={cn(
        'flex min-h-7 cursor-pointer items-center justify-between gap-2 select-none text-[12px] text-[var(--studio-ink-secondary)]',
        props.disabled && 'cursor-not-allowed opacity-60',
        className,
      )}
    >
      <span className="min-w-0 truncate">{label}</span>
      <input
        type="checkbox"
        className="size-4 shrink-0 cursor-pointer rounded accent-[var(--studio-accent)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40 disabled:cursor-not-allowed"
        {...props}
      />
    </label>
  );
}

export interface SliderFieldProps extends Omit<ComponentProps<'input'>, 'type' | 'value' | 'onChange'> {
  label: ReactNode;
  value: number;
  onValueChange: (value: number) => void;
  unit?: string;
  formatValue?: (value: number) => string;
  tooltip?: string;
  tooltipDesc?: string;
  tooltipFocus?: boolean;
}

/**
 * CAD range slider field with Cobalt thumb and tabular-nums readout.
 */
function SliderField({
  label,
  value,
  onValueChange,
  unit,
  formatValue,
  tooltip,
  tooltipDesc,
  tooltipFocus,
  className,
  'aria-label': ariaLabel,
  ...props
}: SliderFieldProps) {
  const display = formatValue ? formatValue(value) : String(Math.round(value * 100) / 100);
  const labelText = typeof label === 'string' ? label : undefined;
  return (
    <label
      data-slot="slider-field"
      className={cn('grid min-h-7 grid-cols-[minmax(84px,1fr)_minmax(0,1.45fr)] items-center gap-2', className)}
    >
      <span className="truncate text-[12px] text-[var(--studio-ink-secondary)]">{label}</span>
      <span className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2">
        <input
          type="range"
          aria-label={ariaLabel ?? labelText}
          aria-valuetext={unit ? `${value} ${unit}` : undefined}
          data-tip={tooltip}
          data-tip-desc={tooltipDesc}
          data-tip-focus={tooltipFocus ? true : undefined}
          value={value}
          onChange={e => onValueChange(Number(e.target.value))}
          className="h-4 w-full min-w-0 cursor-pointer accent-[var(--studio-accent)]"
          {...props}
        />
        <em className="min-w-[36px] text-right font-mono text-[11px] not-italic text-muted-foreground tabular-nums">
          {display}
          {unit ? ` ${unit}` : ''}
        </em>
      </span>
    </label>
  );
}

export interface ColorFieldProps extends Omit<ComponentProps<'input'>, 'type' | 'onChange'> {
  label: ReactNode;
  value: string;
  onValueChange: (hex: string) => void;
  showHex?: boolean;
}

/**
 * Recessed CAD colour swatch input with zero browser-default gray bevel.
 */
function ColorField({
  label,
  value,
  onValueChange,
  showHex = false,
  className,
  'aria-label': ariaLabel,
  ...props
}: ColorFieldProps) {
  const labelText = typeof label === 'string' ? label : undefined;
  return (
    <label
      data-slot="color-field"
      className={cn('grid min-h-7 grid-cols-[minmax(84px,1fr)_minmax(0,1.45fr)] items-center gap-2', className)}
    >
      <span className="truncate text-[12px] text-[var(--studio-ink-secondary)]">{label}</span>
      <span className="flex min-w-0 items-center gap-1.5">
        <input
          type="color"
          aria-label={ariaLabel ?? labelText}
          value={value}
          onChange={e => onValueChange(e.target.value)}
          className="h-7 w-full min-w-0 cursor-pointer rounded-md border border-input bg-[var(--studio-field)] p-0.5 transition-colors hover:border-[var(--studio-border-strong)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35 [&::-moz-color-swatch]:rounded-[4px] [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-[4px] [&::-webkit-color-swatch]:border-0"
          {...props}
        />
        {showHex && (
          <span className="shrink-0 font-mono text-[11px] uppercase text-muted-foreground tabular-nums">
            {value}
          </span>
        )}
      </span>
    </label>
  );
}

export { FieldRow, PropertyRow, CheckboxField, SliderField, ColorField };

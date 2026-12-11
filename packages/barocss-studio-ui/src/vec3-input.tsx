import type { ComponentProps, ReactNode } from 'react';
import { cn } from './utils';

export type Vec3Tuple = readonly [number, number, number];

export interface Vec3InputProps extends Omit<ComponentProps<'div'>, 'onChange'> {
  label?: ReactNode;
  value: Vec3Tuple;
  onChange: (next: [number, number, number]) => void;
  unit?: string;
  step?: number | 'any';
  min?: number;
  max?: number;
  disabled?: boolean;
  /** Accessible label prefix (e.g. `"Offset"` → `"Offset X"`, `"Offset Y"`, `"Offset Z"`). */
  ariaLabelPrefix?: string;
  /** Axis labels (defaults to `['X', 'Y', 'Z']`). */
  axes?: readonly [string, string, string];
  compact?: boolean;
}

const AXIS_STYLES = [
  'border-l-[var(--studio-axis-x)] text-[var(--studio-axis-x)]',
  'border-l-[var(--studio-axis-y)] text-[var(--studio-axis-y)]',
  'border-l-[var(--studio-axis-z)] text-[var(--studio-axis-z)]',
] as const;

/**
 * 3-axis CAD coordinate / vector input (`X` red, `Y` green, `Z` blue) with `tabular-nums`
 * and optional trailing unit badge.
 */
function Vec3Input({
  label,
  value,
  onChange,
  unit,
  step = 'any',
  min,
  max,
  disabled = false,
  ariaLabelPrefix,
  axes = ['X', 'Y', 'Z'],
  compact = false,
  className,
  ...props
}: Vec3InputProps) {
  const handleAxisChange = (index: 0 | 1 | 2, raw: string) => {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const next: [number, number, number] = [value[0], value[1], value[2]];
    next[index] = parsed;
    onChange(next);
  };

  return (
    <div
      data-slot="vec3-input"
      role="group"
      aria-label={typeof label === 'string' ? label : ariaLabelPrefix ?? 'XYZ coordinates'}
      className={cn('flex flex-col gap-1', className)}
      {...props}
    >
      {label && (
        <div className="flex items-center justify-between gap-2 text-[12px] text-[var(--studio-ink-secondary)]">
          <span>{label}</span>
          {unit && <span className="font-mono text-[10.5px] text-muted-foreground">{unit}</span>}
        </div>
      )}
      <div className="grid grid-cols-3 gap-1">
        {([0, 1, 2] as const).map(idx => {
          const axis = axes[idx];
          const ariaLabel = ariaLabelPrefix ? `${ariaLabelPrefix} ${axis}` : axis;
          return (
            <label
              key={axis}
              data-slot="vec3-axis"
              data-axis={axis.toLowerCase()}
              className={cn(
                'flex min-w-0 items-center rounded-md border border-input border-l-2 bg-[var(--studio-field)] transition-[border-color,box-shadow] duration-120 hover:border-[var(--studio-border-strong)] focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/35',
                AXIS_STYLES[idx],
                compact ? 'h-6' : 'h-7',
                disabled && 'cursor-not-allowed opacity-55',
              )}
            >
              <span
                aria-hidden="true"
                className="shrink-0 select-none pl-1.5 pr-1 font-mono text-[10px] font-bold"
              >
                {axis}
              </span>
              <input
                type="number"
                aria-label={ariaLabel}
                title={unit ? `${ariaLabel} (${unit})` : ariaLabel}
                step={step}
                min={min}
                max={max}
                disabled={disabled}
                value={value[idx]}
                onChange={e => handleAxisChange(idx, e.target.value)}
                onKeyDown={e => e.stopPropagation()}
                className="w-full min-w-0 border-0 bg-transparent pr-1.5 text-right font-mono text-[11.5px] text-foreground tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}

export { Vec3Input };

import { useId, type ComponentProps } from 'react';
import { cn } from './utils';

export interface UnitInputProps extends Omit<ComponentProps<'input'>, 'size'> {
  /** Unit label rendered inline at the trailing edge (e.g. `'mm'`, `'in'`, `'deg'`, `'%'`). */
  unit?: string;
  /** Marks the control invalid (`aria-invalid="true"`) with destructive border feedback. */
  invalid?: boolean;
  /** Optional class applied to the outer wrapper. */
  wrapperClassName?: string;
}

/**
 * Shared CAD numeric/expression input with inline unit badge, `tabular-nums`, and WCAG 2.2 AA
 * accessible unit description (`aria-describedby`).
 */
function UnitInput({
  unit,
  invalid = false,
  className,
  wrapperClassName,
  disabled,
  inputMode = 'decimal',
  'aria-describedby': describedBy,
  ...props
}: UnitInputProps) {
  const autoId = useId();
  const unitId = unit ? `${autoId}-unit` : undefined;
  const ariaDescribedBy = [describedBy, unitId].filter(Boolean).join(' ') || undefined;

  return (
    <div
      data-slot="unit-input"
      data-invalid={invalid ? 'true' : undefined}
      data-disabled={disabled ? 'true' : undefined}
      className={cn(
        'inline-flex h-7 w-full min-w-0 items-center overflow-hidden rounded-md border border-input bg-[var(--studio-field)] transition-[border-color,box-shadow] duration-120 hover:border-[var(--studio-border-strong)] focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/35',
        invalid && 'border-destructive focus-within:border-destructive focus-within:ring-destructive/35',
        disabled && 'opacity-55',
        wrapperClassName,
      )}
    >
      <input
        data-slot="unit-input-field"
        inputMode={inputMode}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        aria-describedby={ariaDescribedBy}
        className={cn(
          'h-full min-w-0 flex-1 bg-transparent px-2 py-0 text-[12px] text-foreground tabular-nums outline-none placeholder:text-muted-foreground/85 disabled:cursor-not-allowed',
          className,
        )}
        {...props}
      />
      {unit && (
        <span
          id={unitId}
          data-slot="unit-input-badge"
          className="inline-flex h-full shrink-0 select-none items-center border-l border-border/70 bg-muted/55 px-2 text-[11px] font-medium text-muted-foreground"
        >
          {unit}
        </span>
      )}
    </div>
  );
}

export { UnitInput };

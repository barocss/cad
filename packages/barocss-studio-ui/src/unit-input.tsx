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
        'inline-flex h-6 w-full min-w-0 items-center rounded-md border border-input bg-transparent transition-colors focus-within:ring-2 focus-within:ring-ring',
        invalid && 'border-destructive focus-within:ring-destructive',
        disabled && 'opacity-50',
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
          'h-full min-w-0 flex-1 bg-transparent px-1.5 py-0 text-[11px] tabular-nums outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed',
          className,
        )}
        {...props}
      />
      {unit && (
        <span
          id={unitId}
          data-slot="unit-input-badge"
          className="shrink-0 select-none border-l border-border/60 px-1.5 text-[10px] font-medium text-muted-foreground"
        >
          {unit}
        </span>
      )}
    </div>
  );
}

export { UnitInput };

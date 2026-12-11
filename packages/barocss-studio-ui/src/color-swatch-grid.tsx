import type { ComponentProps } from 'react';
import { cn } from './utils';

export interface ColorSwatchOption {
  readonly value: string;
  readonly label?: string;
}

export interface ColorSwatchGridProps extends Omit<ComponentProps<'div'>, 'onSelect'> {
  swatches: readonly (string | ColorSwatchOption)[];
  value?: string;
  onSelect: (hex: string) => void;
  /** Optional reset / clear button (e.g. reset to default body colour). */
  allowReset?: boolean;
  onReset?: () => void;
  resetLabel?: string;
  /** Optional custom `<input type="color">` swatch at the end of the strip. */
  showCustomPicker?: boolean;
  customPickerValue?: string;
  customPickerLabel?: string;
  disabled?: boolean;
}

/**
 * Horizontal / wrapping CAD colour swatch palette with Cobalt active ring,
 * optional reset button, and optional custom colour picker.
 */
function ColorSwatchGrid({
  swatches,
  value,
  onSelect,
  allowReset = false,
  onReset,
  resetLabel = 'Reset colour',
  showCustomPicker = false,
  customPickerValue,
  customPickerLabel = 'Custom colour',
  disabled = false,
  className,
  ...props
}: ColorSwatchGridProps) {
  const normalized = value?.toLowerCase();
  return (
    <div
      role="group"
      data-slot="color-swatch-grid"
      className={cn('flex flex-wrap items-center gap-1.5', className)}
      {...props}
    >
      {swatches.map(item => {
        const hex = typeof item === 'string' ? item : item.value;
        const label = typeof item === 'string' ? item : item.label ?? item.value;
        const active = normalized === hex.toLowerCase();
        return (
          <button
            key={hex}
            type="button"
            disabled={disabled}
            aria-label={label}
            aria-pressed={active}
            title={label}
            onClick={() => onSelect(hex)}
            style={{ backgroundColor: hex }}
            className={cn(
              'size-5 shrink-0 cursor-pointer rounded-full border transition-transform hover:scale-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45',
              active
                ? 'border-[var(--studio-accent)] ring-2 ring-[var(--studio-accent)]/40 ring-offset-1 ring-offset-[var(--studio-panel)]'
                : 'border-white/25',
            )}
          />
        );
      })}
      {showCustomPicker && (
        <label
          title={customPickerLabel}
          className={cn(
            'inline-flex h-5 w-7 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-md border border-input bg-[var(--studio-field)] p-0.5 hover:border-[var(--studio-border-strong)]',
            disabled && 'cursor-not-allowed opacity-45',
          )}
        >
          <input
            type="color"
            aria-label={customPickerLabel}
            disabled={disabled}
            value={customPickerValue ?? value ?? '#8899aa'}
            onChange={e => onSelect(e.target.value)}
            className="h-full w-full cursor-pointer border-0 bg-transparent p-0 [&::-moz-color-swatch]:rounded-[3px] [&::-moz-color-swatch]:border-0 [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-[3px] [&::-webkit-color-swatch]:border-0"
          />
        </label>
      )}
      {allowReset && onReset && (
        <button
          type="button"
          disabled={disabled}
          aria-label={resetLabel}
          title={resetLabel}
          onClick={onReset}
          className="inline-flex h-5 shrink-0 cursor-pointer items-center justify-center rounded border border-border bg-secondary px-1.5 text-[10.5px] font-medium text-[var(--studio-ink-secondary)] transition-colors hover:border-[var(--studio-border-strong)] hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-45"
        >
          Reset
        </button>
      )}
    </div>
  );
}

export { ColorSwatchGrid };

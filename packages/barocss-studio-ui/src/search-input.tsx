import type { ComponentProps, ReactNode } from 'react';
import { Kbd } from './kbd';
import { cn } from './utils';

export interface SearchInputProps extends Omit<ComponentProps<'input'>, 'type'> {
  /** Called when the user clicks the inline clear (`×`) button. */
  onClear?: () => void;
  /** Optional trailing keyboard shortcut hint (shown when input is empty). */
  shortcut?: ReactNode;
  wrapperClassName?: string;
}

/**
 * Recessed 28px CAD search/filter field with inline search glyph, optional clear button,
 * and optional keyboard shortcut hint.
 */
function SearchInput({
  value,
  onClear,
  shortcut,
  className,
  wrapperClassName,
  disabled,
  ...props
}: SearchInputProps) {
  const hasValue = value !== undefined && value !== null && String(value).length > 0;
  return (
    <div
      data-slot="search-input"
      data-disabled={disabled ? 'true' : undefined}
      className={cn(
        'flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md border border-input bg-[var(--studio-field)] px-2 text-foreground transition-[border-color,box-shadow] duration-120 hover:border-[var(--studio-border-strong)] focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/35',
        disabled && 'cursor-not-allowed opacity-55',
        wrapperClassName,
      )}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 16 16"
        fill="none"
        className="size-3.5 shrink-0 text-muted-foreground"
      >
        <circle cx="7.25" cy="7.25" r="4.5" stroke="currentColor" strokeWidth="1.4" />
        <path d="M10.75 10.75L14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
      </svg>
      <input
        type="search"
        value={value}
        disabled={disabled}
        className={cn(
          'min-w-0 flex-1 border-0 bg-transparent p-0 text-[12px] text-foreground placeholder:text-muted-foreground outline-none [&::-webkit-search-cancel-button]:hidden',
          className,
        )}
        {...props}
      />
      {hasValue && onClear && !disabled ? (
        <button
          type="button"
          aria-label="Clear search"
          onClick={onClear}
          className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <svg aria-hidden="true" viewBox="0 0 12 12" fill="none" className="size-3">
            <path d="M3 3L9 9M9 3L3 9" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
          </svg>
        </button>
      ) : shortcut ? (
        <Kbd>{shortcut}</Kbd>
      ) : null}
    </div>
  );
}

export { SearchInput };

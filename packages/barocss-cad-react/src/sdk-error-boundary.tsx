/**
 * `<CadErrorBoundary />` — React error boundary for CAD viewports, drawings, and
 * parametric inspectors with automatic reset on `resetKeys` change.
 */
import * as React from 'react';

export interface CadErrorBoundaryProps {
  readonly children?: React.ReactNode;
  /** Fallback UI rendered when an error is caught: static node or render function receiving `(error, reset)`. */
  readonly fallback?: React.ReactNode | ((error: Error, reset: () => void) => React.ReactNode);
  /** Invoked whenever a descendant error is caught. */
  readonly onError?: (error: Error, info: React.ErrorInfo) => void;
  /** Invoked when the boundary resets (manually or via `resetKeys`). */
  readonly onReset?: () => void;
  /** When any value in `resetKeys` changes (via `Object.is`), an active error state is automatically cleared. */
  readonly resetKeys?: readonly unknown[];
}

interface CadErrorBoundaryState {
  readonly error: Error | null;
}

function keysChanged(prev?: readonly unknown[], next?: readonly unknown[]): boolean {
  if (prev === next) return false;
  if (!prev || !next) return true;
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i++) {
    if (!Object.is(prev[i], next[i])) return true;
  }
  return false;
}

export class CadErrorBoundary extends React.Component<CadErrorBoundaryProps, CadErrorBoundaryState> {
  override state: CadErrorBoundaryState = { error: null };

  static getDerivedStateFromError(cause: unknown): CadErrorBoundaryState {
    return { error: cause instanceof Error ? cause : new Error(String(cause)) };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  override componentDidUpdate(prevProps: CadErrorBoundaryProps): void {
    if (this.state.error !== null && keysChanged(prevProps.resetKeys, this.props.resetKeys)) {
      this.reset();
    }
  }

  readonly reset = (): void => {
    this.setState({ error: null });
    this.props.onReset?.();
  };

  override render(): React.ReactNode {
    const { error } = this.state;
    if (error === null) {
      return this.props.children ?? null;
    }
    const { fallback } = this.props;
    if (typeof fallback === 'function') {
      return fallback(error, this.reset);
    }
    if (fallback !== undefined) {
      return fallback;
    }
    return React.createElement(
      'div',
      { role: 'alert', 'data-cad-error-boundary': 'caught' },
      error.message,
    );
  }
}

import { Component, type ErrorInfo, type ReactNode } from 'react';

export interface ViewportErrorBoundaryProps {
  children: ReactNode;
  onError?: (error: Error, info: ErrorInfo) => void;
}

interface ViewportErrorBoundaryState {
  error: Error | null;
}

/**
 * Isolates unexpected 3D viewport runtime failures so the Studio shell,
 * document state, and recovery controls stay mounted and interactive.
 */
export class ViewportErrorBoundary extends Component<ViewportErrorBoundaryProps, ViewportErrorBoundaryState> {
  override state: ViewportErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: Error): ViewportErrorBoundaryState {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // eslint-disable-next-line no-console -- error boundary diagnostic log
    console.error('Viewport render error caught by ViewportErrorBoundary:', error, info);
    this.props.onError?.(error, info);
  }

  private handleReset = (): void => {
    this.setState({ error: null });
  };

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div
          className="viewport-fallback"
          role="alert"
          style={{
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '10px',
            width: '100%',
            height: '100%',
            padding: '24px',
            textAlign: 'center',
            color: 'var(--text, #e6e7eb)',
            background: 'var(--bg, #181a1e)',
          }}
        >
          <div style={{ fontWeight: 600, fontSize: '13px' }}>3D viewport recovered from a rendering error</div>
          <div style={{ fontSize: '12px', opacity: 0.75, maxWidth: '420px' }}>
            {this.state.error.message || 'An unexpected viewport error occurred.'}
          </div>
          <button
            type="button"
            className="btn"
            onClick={this.handleReset}
          >
            Reload viewport
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

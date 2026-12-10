import { Component, type CSSProperties, type ErrorInfo, type ReactNode } from 'react';

export interface ViewerErrorBoundaryProps {
  readonly children: ReactNode;
  readonly onError?: (error: Error, info: ErrorInfo) => void;
  readonly onReset?: () => void;
}

interface ViewerErrorBoundaryState {
  readonly error: Error | null;
}

const INITIAL_STATE: ViewerErrorBoundaryState = { error: null };

const CONTAINER_STYLE: CSSProperties = {
  display: 'flex',
  flexDirection: 'column',
  alignItems: 'center',
  justifyContent: 'center',
  gap: '12px',
  width: '100vw',
  height: '100vh',
  padding: '24px',
  boxSizing: 'border-box',
  textAlign: 'center',
  color: '#e6e7eb',
  background: '#0b0d12',
  fontFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
};

const TITLE_STYLE: CSSProperties = {
  fontWeight: 600,
  fontSize: '15px',
  letterSpacing: '-0.01em',
};

const MESSAGE_STYLE: CSSProperties = {
  fontSize: '13px',
  opacity: 0.78,
  maxWidth: '460px',
  lineHeight: 1.5,
  wordBreak: 'break-word',
};

const ACTIONS_STYLE: CSSProperties = {
  display: 'flex',
  gap: '8px',
  marginTop: '4px',
};

const PRIMARY_BUTTON_STYLE: CSSProperties = {
  padding: '6px 14px',
  borderRadius: '6px',
  border: '1px solid rgba(56, 189, 248, 0.5)',
  background: '#0284c7',
  color: '#ffffff',
  fontSize: '12px',
  fontWeight: 500,
  cursor: 'pointer',
};

const SECONDARY_BUTTON_STYLE: CSSProperties = {
  padding: '6px 14px',
  borderRadius: '6px',
  border: '1px solid rgba(255, 255, 255, 0.16)',
  background: 'rgba(255, 255, 255, 0.06)',
  color: '#e6e7eb',
  fontSize: '12px',
  fontWeight: 500,
  cursor: 'pointer',
};

/**
 * Root React ErrorBoundary for BaroCSS CAD Viewer so malformed files or
 * unexpected runtime errors render a recoverable alert UI instead of a blank screen.
 */
export class ViewerErrorBoundary extends Component<ViewerErrorBoundaryProps, ViewerErrorBoundaryState> {
  override state: ViewerErrorBoundaryState = INITIAL_STATE;

  static getDerivedStateFromError(cause: unknown): ViewerErrorBoundaryState {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    this.props.onError?.(error, info);
  }

  private readonly handleReset = (): void => {
    this.props.onReset?.();
    this.setState(INITIAL_STATE);
  };

  private readonly handleReloadPage = (): void => {
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
    }
  };

  override render(): ReactNode {
    if (this.state.error) {
      return (
        <div role="alert" data-viewer-error-boundary="true" style={CONTAINER_STYLE}>
          <div style={TITLE_STYLE}>BaroCSS CAD Viewer encountered a rendering error</div>
          <div style={MESSAGE_STYLE}>
            {this.state.error.message || 'An unexpected error interrupted the viewer session.'}
          </div>
          <div style={ACTIONS_STYLE}>
            <button type="button" style={PRIMARY_BUTTON_STYLE} onClick={this.handleReset}>
              Reload viewer
            </button>
            <button type="button" style={SECONDARY_BUTTON_STYLE} onClick={this.handleReloadPage}>
              Refresh page
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

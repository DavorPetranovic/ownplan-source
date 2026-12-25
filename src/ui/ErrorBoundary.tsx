/**
 * The app's one error boundary: when a component throws while it renders, React
 * takes the whole page down. This keeps a way out on screen: the project in hand
 * goes to a file (the toolbar's Load opens it again), then the page reloads.
 */
import { Component, type ErrorInfo, type ReactNode } from 'react';
import { useStore } from '@state/store';
import { downloadFile } from '@state/download';
import { canTakeOut } from '@state/lookOnly';

interface BoundaryState {
  error: Error | null;
  /** What the last Save to file did. */
  status: string | null;
}

export class ErrorBoundary extends Component<{ children: ReactNode }, BoundaryState> {
  state: BoundaryState = { error: null, status: null };

  static getDerivedStateFromError(error: unknown): Partial<BoundaryState> {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo): void {
    console.error('The app stopped:', error, info.componentStack);
  }

  private saveToFile = (): void => {
    try {
      const json = useStore.getState().exportJson();
      const stamp = new Date().toISOString().slice(0, 16).replace(/[-:]/g, '').replace('T', '-');
      downloadFile(`project-${stamp}.json`, new TextEncoder().encode(json), 'application/json');
      this.setState({ status: 'Saved to your downloads.' });
    } catch (e) {
      this.setState({ status: `Not saved: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  render(): ReactNode {
    const { error, status } = this.state;
    if (!error) return this.props.children;
    const takeOut = canTakeOut(useStore.getState());
    return (
      <div className="error-screen" role="alert">
        <div className="error-screen-box">
          <div className="shortcuts-head">The app stopped</div>
          {takeOut && <p>Save your project to a file, then reload. Load opens the file again.</p>}
          <div className="btn-row">
            {takeOut && (
              <button type="button" onClick={this.saveToFile}>
                Save to file
              </button>
            )}
            <button type="button" onClick={() => window.location.reload()}>
              Reload
            </button>
          </div>
          {status && <p>{status}</p>}
          <details>
            <summary>Error</summary>
            <pre>{error.message}</pre>
          </details>
        </div>
      </div>
    );
  }
}

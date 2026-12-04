import React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
  isQuotaError: boolean;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = {
      hasError: false,
      message: '',
      isQuotaError: false,
    };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const raw = error instanceof Error ? error.message : String(error);
    const lower = raw.toLowerCase();
    const isQuotaError = lower.includes('quota exceeded');
    let friendly = raw;
    try {
      const parsed = JSON.parse(raw) as { error?: string; operationType?: string; path?: string };
      if (parsed && typeof parsed.error === 'string') {
        friendly = parsed.path
          ? `${parsed.error} (${parsed.operationType || 'read/write'} on ${parsed.path})`
          : parsed.error;
      }
    } catch {
      // keep raw message
    }
    return {
      hasError: true,
      message: friendly || 'An unexpected application error occurred.',
      isQuotaError,
    };
  }

  override componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('Application ErrorBoundary caught:', error, info);
  }

  override render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-[100dvh] w-full flex items-center justify-center p-6 bg-stone-50 dark:bg-stone-950 text-stone-900 dark:text-stone-100">
        <div className="max-w-md w-full rounded-2xl border border-rose-200 dark:border-rose-900/70 bg-white dark:bg-stone-900 p-6 shadow-sm space-y-4">
          <div className="flex items-start gap-3">
            <div className="p-2 rounded-lg bg-rose-50 dark:bg-rose-950/50 text-rose-600 dark:text-rose-400">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h2 className="text-sm font-semibold">
                {this.state.isQuotaError
                  ? 'Firestore Daily Quota Reached'
                  : 'Workspace Error'}
              </h2>
              <p className="text-xs text-stone-500 dark:text-stone-400 mt-1 break-words">
                {this.state.isQuotaError
                  ? 'Free-tier Firestore daily quota was exceeded. Quota resets automatically tomorrow.'
                  : this.state.message}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={() => window.location.reload()}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold bg-orange-600 text-white hover:bg-orange-700 transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Reload Workspace</span>
          </button>
        </div>
      </div>
    );
  }
}

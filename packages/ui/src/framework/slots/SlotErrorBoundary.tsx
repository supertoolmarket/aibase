import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertCircle, RefreshCw } from 'lucide-react';
import { Button } from '../../components/ui/button.js';

export interface SlotErrorBoundaryProps {
  slotId: string;
  entityId?: string | number | null;
  fallback?: ReactNode | ((props: { error: Error; reset: () => void }) => ReactNode);
  onReset?: () => void;
  children: ReactNode | ((props: { reportAsyncError: (err: Error, token: number) => void; currentToken: number }) => ReactNode);
}

interface SlotErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  generation: number;
  prevEntityId?: string | number | null;
}

export class SlotErrorBoundary extends Component<
  SlotErrorBoundaryProps,
  SlotErrorBoundaryState
> {
  constructor(props: SlotErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      generation: 1,
      prevEntityId: props.entityId,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<SlotErrorBoundaryState> {
    return { hasError: true, error };
  }

  static getDerivedStateFromProps(
    props: SlotErrorBoundaryProps,
    state: SlotErrorBoundaryState,
  ): Partial<SlotErrorBoundaryState> | null {
    if (props.entityId !== state.prevEntityId) {
      return {
        hasError: false,
        error: null,
        prevEntityId: props.entityId,
        generation: state.generation + 1,
      };
    }
    return null;
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error(
      `[SlotErrorBoundary] Caught error in slot "${this.props.slotId}":`,
      error,
      errorInfo,
    );
  }

  public resetError = (): void => {
    this.setState((prev) => ({
      hasError: false,
      error: null,
      generation: prev.generation + 1,
    }));
    this.props.onReset?.();
  };

  public reportAsyncError = (err: Error, token: number): void => {
    if (token !== this.state.generation) {
      console.warn(
        `[SlotErrorBoundary] Stale async error ignored for slot "${this.props.slotId}". Token: ${token}, Current: ${this.state.generation}`,
      );
      return;
    }
    this.setState({
      hasError: true,
      error: err,
    });
  };

  render(): ReactNode {
    const { hasError, error, generation } = this.state;
    const { slotId, fallback, children } = this.props;

    if (hasError && error) {
      if (typeof fallback === 'function') {
        return fallback({ error, reset: this.resetError });
      }
      if (fallback) {
        return fallback;
      }

      return (
        <div
          data-slot="slot-error-boundary"
          data-testid={`slot-error-fallback-${slotId}`}
          className="inline-flex items-center gap-2 rounded-md border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/40 dark:text-amber-300"
        >
          <AlertCircle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="font-medium">扩展部件渲染异常</span>
          <span className="text-amber-600/80 dark:text-amber-400/80">({slotId})</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={this.resetError}
            data-testid={`slot-retry-btn-${slotId}`}
            className="ml-1 h-6 px-2 text-xs text-amber-900 hover:bg-amber-200/50 dark:text-amber-200 dark:hover:bg-amber-900/60"
          >
            <RefreshCw className="mr-1 h-3 w-3" />
            重试
          </Button>
        </div>
      );
    }

    if (typeof children === 'function') {
      return children({
        reportAsyncError: this.reportAsyncError,
        currentToken: generation,
      });
    }

    return children;
  }
}

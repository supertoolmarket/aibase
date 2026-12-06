import * as React from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

export interface TableCellErrorBoundaryProps {
  columnId: string;
  rowId: string | number;
  children: React.ReactNode;
  fallback?: (props: { error: Error; reset: () => void; columnId: string; rowId: string | number }) => React.ReactNode;
  onReset?: () => void;
}

interface TableCellErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  generation: number;
}

export class TableCellErrorBoundary extends React.Component<
  TableCellErrorBoundaryProps,
  TableCellErrorBoundaryState
> {
  constructor(props: TableCellErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      generation: 0,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<TableCellErrorBoundaryState> {
    return {
      hasError: true,
      error,
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.warn(
      `[TableCellErrorBoundary] 单元格崩溃隔离 [col=${this.props.columnId}, row=${this.props.rowId}]:`,
      error,
      errorInfo,
    );
  }

  componentDidUpdate(prevProps: TableCellErrorBoundaryProps): void {
    if (prevProps.rowId !== this.props.rowId && this.state.hasError) {
      this.reset();
    }
  }

  reset = (): void => {
    this.setState((prev) => ({
      hasError: false,
      error: null,
      generation: prev.generation + 1,
    }));
    if (this.props.onReset) {
      this.props.onReset();
    }
  };

  render(): React.ReactNode {
    const { hasError, error, generation } = this.state;
    const { children, fallback, columnId, rowId } = this.props;

    if (hasError && error) {
      if (fallback) {
        return fallback({ error, reset: this.reset, columnId, rowId });
      }

      return (
        <span
          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-normal border border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-400 select-none"
          title={`单元格渲染异常: ${error.message}`}
        >
          <AlertTriangle className="h-3 w-3 shrink-0 text-amber-500" />
          <span>渲染异常</span>
          <button
            type="button"
            onClick={this.reset}
            className="ml-0.5 p-0.5 rounded hover:bg-amber-200/50 dark:hover:bg-amber-800/50 transition-colors"
            title="局部重试"
            aria-label="重试单元格"
          >
            <RefreshCw className="h-2.5 w-2.5" />
          </button>
        </span>
      );
    }

    return <React.Fragment key={generation}>{children}</React.Fragment>;
  }
}

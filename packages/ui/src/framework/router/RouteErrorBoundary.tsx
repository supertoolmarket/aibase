import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertCircle, RefreshCw, ArrowLeft } from 'lucide-react';
import { Button } from '../../components/ui/button.js';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '../../components/ui/card.js';

export interface RouteErrorBoundaryProps {
  routePath?: string;
  onBackToWorkbench?: () => void;
  children: ReactNode;
}

interface RouteErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
  prevRoutePath?: string;
}

/**
 * 插件独立路由页面级异常隔离屏障（RouteErrorBoundary）
 * 置于 RouteGuard 之后、插件页面根组件之外，防止插件整页崩溃波及 AppShell 骨架
 */
export class RouteErrorBoundary extends Component<
  RouteErrorBoundaryProps,
  RouteErrorBoundaryState
> {
  constructor(props: RouteErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      error: null,
      prevRoutePath: props.routePath,
    };
  }

  static getDerivedStateFromError(error: Error): Partial<RouteErrorBoundaryState> {
    return { hasError: true, error };
  }

  static getDerivedStateFromProps(
    props: RouteErrorBoundaryProps,
    state: RouteErrorBoundaryState,
  ): Partial<RouteErrorBoundaryState> | null {
    // 路由路径切换时自动重置错误态，确保导航到其他正常页面能顺畅恢复
    if (props.routePath !== state.prevRoutePath) {
      return {
        hasError: false,
        error: null,
        prevRoutePath: props.routePath,
      };
    }
    return null;
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    console.error(
      `[RouteErrorBoundary] Caught error in route "${this.props.routePath}":`,
      error,
      errorInfo,
    );
  }

  public resetError = (): void => {
    this.setState({ hasError: false, error: null });
  };

  render(): ReactNode {
    const { hasError, error } = this.state;
    const { routePath, onBackToWorkbench, children } = this.props;

    if (hasError && error) {
      return (
        <div
          data-slot="route-error-boundary"
          data-testid="route-error-card"
          className="flex min-h-[400px] flex-1 items-center justify-center p-6"
        >
          <Card className="w-full max-w-md border-destructive/30 bg-destructive/5 shadow-md">
            <CardHeader className="text-center pb-2">
              <div className="mx-auto mb-3 flex size-12 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                <AlertCircle className="size-6" />
              </div>
              <CardTitle className="text-lg font-bold text-foreground">
                插件页面加载异常
              </CardTitle>
              <CardDescription className="text-xs text-muted-foreground mt-1">
                路径：<span className="font-mono text-destructive/80">{routePath || 'unknown'}</span>
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4 pt-2 text-center">
              <p className="text-xs text-muted-foreground">
                该扩展页面在渲染时发生不可恢复的错误，AppShell 骨架已保护全站免于白屏。
              </p>
              <div className="flex flex-col sm:flex-row items-center justify-center gap-2 pt-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={this.resetError}
                  data-testid="route-retry-btn"
                  className="w-full sm:w-auto gap-1 text-xs"
                >
                  <RefreshCw className="size-3.5" />
                  重新加载
                </Button>
                {onBackToWorkbench && (
                  <Button
                    type="button"
                    size="sm"
                    onClick={onBackToWorkbench}
                    data-testid="route-back-btn"
                    className="w-full sm:w-auto gap-1 text-xs"
                  >
                    <ArrowLeft className="size-3.5" />
                    返回工作台
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>
        </div>
      );
    }

    return children;
  }
}

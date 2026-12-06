import * as React from 'react';
import { AlertCircle, X } from 'lucide-react';
import { Alert, AlertDescription } from '../ui/alert.js';
import { cn } from '../../lib/utils.js';

export interface ModalAlertProps extends React.HTMLAttributes<HTMLDivElement> {
  /** 错误信息，可为字符串、Error 对象或 null/undefined */
  error?: string | Error | null;
  /** 兼容别名：消息文本 */
  message?: string | Error | null;
  /** 可选关闭/清除回调 */
  onClose?: () => void;
  /** 警示条变体，默认为 destructive */
  variant?: 'destructive' | 'warning';
}

/**
 * 弹窗/抽屉内聚 Alert 报错组件（系统铁律 4）
 * 专用于 Dialog、Sheet 表单内部顶部呈现业务异常或校验失败，严禁回退为边缘 Toast。
 */
export const ModalAlert: React.FC<ModalAlertProps> = ({
  error,
  message: msgProp,
  onClose,
  variant = 'destructive',
  className,
  ...props
}) => {
  const activeError = error || msgProp;
  if (!activeError) {
    return null;
  }

  const message = typeof activeError === 'string' ? activeError : activeError.message || '操作失败，请重试';

  return (
    <div className={cn('mb-4 w-full', className)} {...props}>
      <Alert variant={variant} className="flex items-start gap-2 py-2.5 px-3">
        <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
        <AlertDescription className="text-xs flex-1 break-words leading-relaxed font-normal">
          {message}
        </AlertDescription>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground shrink-0 ml-1 p-0.5 rounded-sm transition-colors"
            aria-label="关闭提示"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </Alert>
    </div>
  );
};

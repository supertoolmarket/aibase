import * as React from 'react';
import { AlertCircle, X } from 'lucide-react';
import { Alert, AlertDescription } from '../ui/alert.js';
import { cn } from '../../lib/utils.js';

export interface ModalAlertProps extends React.HTMLAttributes<HTMLDivElement> {
  error?: string | Error | null;
  message?: string | Error | null;
  onClose?: () => void;
  variant?: 'destructive' | 'warning';
}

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

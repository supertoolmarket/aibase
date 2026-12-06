import { useState, useCallback } from 'react';

export interface UseModalFormOptions<TValues, TResult = unknown> {
  /** 表单初始数据 */
  defaultValues?: TValues;
  /** 兼容别名：初始数据 */
  initialValues?: TValues;
  /** 表单提交异步执行器 */
  onSubmit: (values: TValues) => Promise<TResult>;
  /** 提交成功回调（支持异步等待） */
  onSuccess?: (result: TResult) => void | Promise<void>;
  /** 提交失败回调 */
  onError?: (error: Error | string) => void;
}

export interface UseModalFormReturn<TValues, TResult = unknown> {
  /** 当前表单字段值 */
  values: TValues;
  /** 批量设置表单字段值（自动清除顶部错误态） */
  setValues: React.Dispatch<React.SetStateAction<TValues>>;
  /** 单字段受控更新函数（自动清除顶部错误态） */
  setValue: <K extends keyof TValues>(key: K, value: TValues[K]) => void;
  /** 通用受控 onChange 事件处理器（自动清除顶部错误态） */
  handleChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => void;
  /** 当前弹窗内联报错信息（null 表示无报错） */
  error: string | null;
  /** 手动注入错误信息 */
  setError: (error: string | null) => void;
  /** 主动清除错误提示 */
  clearError: () => void;
  /** 是否正在提交中（用于按钮 Loading 态及防重复提交） */
  isSubmitting: boolean;
  /** 兼容别名：是否正在提交中 */
  submitting: boolean;
  /** 提交处理函数，可直接绑定表单 onSubmit 或按钮 onClick */
  handleSubmit: (e?: React.FormEvent) => Promise<TResult | undefined>;
  /** 表单重置函数 */
  reset: (newValues?: TValues) => void;
}

/**
 * 弹窗/抽屉表单状态管理 Hook（对齐系统铁律 4）
 * 标准化表单输入、提交防抖、报错内聚至弹窗顶部 Alert 以及输入自动清空错误等行为。
 */
export function useModalForm<TValues extends Record<string, any>, TResult = unknown>(
  options: UseModalFormOptions<TValues, TResult>,
): UseModalFormReturn<TValues, TResult> {
  const { defaultValues, initialValues, onSubmit, onSuccess, onError } = options;
  const initialData = (defaultValues || initialValues || {}) as TValues;

  const [values, setValuesInternal] = useState<TValues>(initialData);
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const handleChange = useCallback((e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => {
    const { name, value, type } = e.target;
    setError(null);
    setValuesInternal((prev: any) => ({
      ...prev,
      [name]: type === 'checkbox' ? (e.target as HTMLInputElement).checked : value,
    }));
  }, []);

  const setValues: React.Dispatch<React.SetStateAction<TValues>> = useCallback(
    (action) => {
      setError(null);
      setValuesInternal(action);
    },
    [],
  );

  const setValue = useCallback(<K extends keyof TValues>(key: K, value: TValues[K]) => {
    setError(null);
    setValuesInternal((prev) => ({
      ...prev,
      [key]: value,
    }));
  }, []);

  const reset = useCallback(
    (newValues?: TValues) => {
      if (newValues !== undefined) {
        setValuesInternal(newValues);
      } else {
        setValuesInternal(initialData);
      }
      setError(null);
      setIsSubmitting(false);
    },
    [initialData],
  );

  const handleSubmit = useCallback(
    async (e?: React.FormEvent): Promise<TResult | undefined> => {
      if (e && typeof e.preventDefault === 'function') {
        e.preventDefault();
      }

      // 防重复提交：若正在提交中则物理拦截
      if (isSubmitting) {
        return undefined;
      }

      clearError();
      setIsSubmitting(true);

      try {
        const result = await onSubmit(values);
        if (onSuccess) {
          await onSuccess(result);
        }
        return result;
      } catch (err: any) {
        const message =
          err?.response?.data?.message ||
          err?.message ||
          (typeof err === 'string' ? err : '操作失败，请重试');

        setError(message);
        if (onError) {
          onError(err instanceof Error ? err : new Error(message));
        }
        return undefined;
      } finally {
        setIsSubmitting(false);
      }
    },
    [isSubmitting, clearError, onSubmit, values, onSuccess, onError],
  );

  return {
    values,
    setValues,
    setValue,
    handleChange,
    error,
    setError,
    clearError,
    isSubmitting,
    submitting: isSubmitting,
    handleSubmit,
    reset,
  };
}

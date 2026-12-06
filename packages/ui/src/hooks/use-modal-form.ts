import { useState, useCallback } from 'react';

export interface UseModalFormOptions<TValues, TResult = unknown> {
  defaultValues?: TValues;
  initialValues?: TValues;
  onSubmit: (values: TValues) => Promise<TResult>;
  onSuccess?: (result: TResult) => void | Promise<void>;
  onError?: (error: Error | string) => void;
}

export interface UseModalFormReturn<TValues, TResult = unknown> {
  values: TValues;
  setValues: React.Dispatch<React.SetStateAction<TValues>>;
  setValue: <K extends keyof TValues>(key: K, value: TValues[K]) => void;
  handleChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => void;
  error: string | null;
  setError: (error: string | null) => void;
  clearError: () => void;
  isSubmitting: boolean;
  submitting: boolean;
  handleSubmit: (e?: React.FormEvent) => Promise<TResult | undefined>;
  reset: (newValues?: TValues) => void;
}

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

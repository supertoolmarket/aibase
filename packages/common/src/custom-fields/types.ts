export type CustomFieldType =
  | 'string'
  | 'number'
  | 'boolean'
  | 'datetime'
  | 'select'
  | 'relation'
  | 'json';

export interface CustomFieldValidation {
  min?: number;
  max?: number;
  pattern?: string;
  required?: boolean;
  options?: Array<{ label: string; value: any }>;
  [key: string]: any;
}

export interface CustomFieldConfig {
  name: string;
  type: CustomFieldType;
  label: string;
  description?: string;
  defaultValue?: any;
  validation?: CustomFieldValidation;
  ui?: {
    component?: string;
    placeholder?: string;
    hidden?: boolean;
    readonly?: boolean;
    [key: string]: any;
  };
}


/// <reference types="@stm/admin-vite-plugin/client" />

declare module '*.css' {
  const content: Record<string, string>;
  export default content;
}


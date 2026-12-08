/// <reference types="@supertoolmarket/admin-vite-plugin/client" />

declare module '*.css' {
  const content: Record<string, string>;
  export default content;
}


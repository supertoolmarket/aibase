import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm', 'cjs'],
  dts: true,
  clean: false, // 不清理，避免与 build:css 的 dist/index.css 冲突
  sourcemap: true,
  target: 'es2022',
  splitting: false,
  external: ['react', 'react-dom', 'lucide-react', '@supertoolmarket/ai-agent-core', '@supertoolmarket/ai-agent-react'],
});


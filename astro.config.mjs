import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://david-runs.imcb.dev',
  // Clean URLs like /trends served from trends/index.html with no redirect hop
  // by Workers static assets (html_handling: drop-trailing-slash).
  trailingSlash: 'never',
  output: 'static',
  build: { format: 'directory', inlineStylesheets: 'auto' },
  compressHTML: true,
  // Cross-document view transitions do the page-to-page motion, so no client
  // router; prefetch on hover makes the transition feel instant.
  prefetch: { prefetchAll: false, defaultStrategy: 'hover' },
  devToolbar: { enabled: false },
  // resvg is a native module used only at build time (og.png); bundling it
  // would try to inline the .node binary.
  vite: { ssr: { external: ['@resvg/resvg-js'] } },
});

import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  build: { assetsDir: '' },
  plugins: [
    react(),
    {
      name: 'widget-content-policy',
      apply: 'build',
      transformIndexHtml: {
        order: 'post',
        handler: () => [{
          tag: 'meta',
          injectTo: 'head-prepend',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: [
              "default-src 'self'", "script-src 'self' 'wasm-unsafe-eval'",
              "style-src 'self' 'unsafe-inline'", "connect-src 'self' https://zverevo.bazagon.link",
              "media-src 'self' data: blob:", "img-src 'self' data: blob:",
              "object-src 'none'", "base-uri 'none'", "form-action 'none'",
            ].join('; '),
          },
        }],
      },
    },
  ],
  resolve: { alias: { events: 'events/' } },
});

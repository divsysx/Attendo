/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';
import { version } from './package.json';

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(version) },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'prompt',
      manifest: false, // We serve the handcrafted public/manifest.webmanifest
      injectRegister: false, // Registered explicitly in React for clean update prompt toast
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest,woff2}'],
        // Install the optional shaping engine only when a PDF needs it.
        globIgnores: ['**/pdfDevanagari-*.js'],
        // Never intercept /auth/callback or Supabase endpoints via SPA fallback
        navigateFallback: '/index.html',
        navigateFallbackDenylist: [/^\/auth\/callback/, /^\/api\//],
        runtimeCaching: [
          {
            // Explicitly bypass cache for Supabase APIs & auth callbacks
            urlPattern: ({ url }) =>
              url.hostname.endsWith('.supabase.co') ||
              url.pathname.startsWith('/auth/callback'),
            handler: 'NetworkOnly',
          },
          {
            urlPattern: /\/assets\/pdfDevanagari-[\w-]+\.js$/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'attendo-pdf-font',
              expiration: { maxEntries: 2 },
            },
          },
          {
            // Runtime-cache campus timetable with NetworkFirst + cache fallback
            urlPattern: ({ url }) => url.pathname === '/timetables/latest.json',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'attendo-timetable-cache',
              networkTimeoutSeconds: 4,
              expiration: {
                maxEntries: 4,
                maxAgeSeconds: 60 * 60 * 24 * 30,
              },
              cacheableResponse: {
                statuses: [0, 200],
              },
            },
          },
        ],
      },
    }),
  ],
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
});

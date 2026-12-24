import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {defineConfig} from 'vite';
import {VitePWA} from 'vite-plugin-pwa';

const rootDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));
const pkgJson = JSON.parse(fs.readFileSync(path.resolve(rootDir, 'package.json'), 'utf8')) as {
  version?: string;
};
const appVersion = String(pkgJson.version || '2.5.0');

export default defineConfig(({command}) => {
  const isBuild = command === 'build';
  const appReleasedAt = new Date().toISOString();
  const appBuildId = isBuild ? `${appVersion}-${Date.now().toString(36)}` : '';
  return {
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
      __APP_RELEASED_AT__: JSON.stringify(appReleasedAt),
      __APP_BUILD_ID__: JSON.stringify(appBuildId),
    },
    build: {
      target: ['es2020', 'chrome80', 'safari13.1', 'edge80', 'firefox74'],
      cssTarget: ['chrome61', 'safari12', 'ios12', 'edge79', 'firefox60'],
      chunkSizeWarningLimit: 900,
      rolldownOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/html5-qrcode')) {
              return 'scanner-vendor';
            }
            return undefined;
          },
        },
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: ['ads.txt'],
        manifest: {
          id: '/',
          name: 'Demaadi',
          short_name: 'Demaadi',
          description:
            'Offline-ready phone barcode scanner and internal shop stock catalog for Demaadi.',
          theme_color: '#C8161D',
          background_color: '#F6F7F9',
          display: 'standalone',
          display_override: ['standalone', 'minimal-ui'],
          orientation: 'portrait',
          prefer_related_applications: false,
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/pwa-192x192.png',
              sizes: '192x192',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'any',
            },
            {
              src: '/pwa-maskable-512x512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2,json}'],
          globIgnores: [
            'assets/aistudio/**',
            '**/assets/aistudio/**',
            'guide/**',
            '**/guide/**',
            'demaadi_dept_areas.json',
            'version.json',
          ],
          maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
          clientsClaim: true,
          skipWaiting: true,
          cleanupOutdatedCaches: true,
          navigateFallbackDenylist: [
            /^\/api\//,
            /^\/assets\//,
            /^\/health$/,
            /^\/version\.json$/,
            /^\/sw\.js$/,
            /^\/registerSW\.js$/,
            /^\/workbox-/,
            /^\/manifest\.webmanifest$/,
            /^\/ads\.txt$/,
            /^\/demaadi-user-guide\.pdf$/,
          ],
          runtimeCaching: [
            {
              urlPattern: /\/(demaadi_dept_areas\.json|demaadi-user-guide\.pdf|guide\/.*)$/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'demaadi-on-demand-assets',
                expiration: {
                  maxEntries: 30,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'google-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
            {
              urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
              handler: 'CacheFirst',
              options: {
                cacheName: 'gstatic-fonts-cache',
                expiration: {
                  maxEntries: 10,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
                cacheableResponse: {
                  statuses: [0, 200],
                },
              },
            },
          ],
        },
        devOptions: {
          enabled: false,
          type: 'module',
        },
      }),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, 'dist');
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
          const distAiStudioAssets = path.resolve(distDir, 'assets/aistudio');
          if (fs.existsSync(distAiStudioAssets)) {
            fs.rmSync(distAiStudioAssets, {recursive: true, force: true});
          }
          if (isBuild && fs.existsSync(distDir)) {
            const publicVersionPath = path.resolve(rootDir, 'public/version.json');
            let baseManifest: {
              whatsNew?: string[];
              recommendedAction?: string;
            } = {};
            if (fs.existsSync(publicVersionPath)) {
              try {
                baseManifest = JSON.parse(fs.readFileSync(publicVersionPath, 'utf8')) as typeof baseManifest;
              } catch {
                // Use defaults below
              }
            }
            const generatedManifest = {
              version: appVersion,
              buildId: appBuildId,
              releasedAt: appReleasedAt,
              whatsNew:
                Array.isArray(baseManifest.whatsNew) && baseManifest.whatsNew.length > 0
                  ? baseManifest.whatsNew
                  : ['Latest improvements and stability updates.'],
              recommendedAction:
                baseManifest.recommendedAction ||
                'Upgrading automatically to keep your scanner and reports on the latest release.',
            };
            fs.writeFileSync(
              path.resolve(distDir, 'version.json'),
              `${JSON.stringify(generatedManifest, null, 2)}\n`,
              'utf8',
            );
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(rootDir, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});

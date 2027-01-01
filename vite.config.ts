import { existsSync, readdirSync } from 'node:fs'
import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import tailwind from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { BRAND, FULL_NAME } from './src/brand'

const base = process.env.WIREAPEX_BASE || '/'

export default defineConfig({
  base,
  define: {
    __MASCOT_FILES__: JSON.stringify(
      (existsSync('public/mascot') ? readdirSync('public/mascot') : []).filter((f) =>
        /\.(webp|png|gif)$/.test(f),
      ),
    ),
  },
  plugins: [
    react(),
    tailwind(),
    VitePWA({
      // The desktop app carries its own files and is updated by a new installer.
      disable: !!process.env.WIREAPEX_DESKTOP,
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['THIRD-PARTY-NOTICES.txt'],
      manifest: {
        id: base,
        name: FULL_NAME,
        short_name: BRAND,
        description: '串口与 WebSocket 终端、波形示波器、波特率侦探和 Modbus RTU 调试工具',
        lang: 'zh-CN',
        categories: ['developer', 'utilities'],
        display: 'standalone',
        background_color: '#f6f3ee',
        theme_color: '#fffdfa',
        scope: base,
        start_url: base,
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,svg,woff2,png,webp,gif,webmanifest}'],
        cleanupOutdatedCaches: true,
        navigateFallbackDenylist: [/\/mascot\//],
      },
    }),
  ],
  worker: { format: 'es' },
  // One file on purpose. A page opened before an update could no longer fetch a part it had not used yet.
  build: { chunkSizeWarningLimit: 1000 },
  server: { port: 5173 },
  test: { include: ['tests/**/*.test.ts'], environment: 'node' },
})

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'
import { defineConfig } from 'vite'
import tailwindConfig from './tailwind.config'

const appDir = path.dirname(fileURLToPath(import.meta.url))
const projectRoot = path.resolve(appDir, '../..')
const makeTailwindPlugin = tailwindcss as unknown as (config: unknown) => never
const makeAutoprefixerPlugin = autoprefixer as unknown as () => never

export default defineConfig({
  root: appDir,
  base: './',
  plugins: [react()],
  resolve: {
    alias: {
      '@': projectRoot,
    },
    dedupe: ['react', 'react-dom', 'next-themes'],
  },
  css: {
    postcss: {
      plugins: [
        makeTailwindPlugin({
          ...tailwindConfig,
          content: [
            path.join(appDir, 'index.html'),
            path.join(appDir, 'src/**/*.{ts,tsx}'),
            path.join(projectRoot, 'components/**/*.{ts,tsx}'),
            path.join(projectRoot, 'lib/**/*.{ts,tsx}'),
          ],
        }),
        makeAutoprefixerPlugin(),
      ],
    } as never,
  },
  server: {
    host: '0.0.0.0',
    proxy: {
      '/api': {
        target: 'https://ai-crypto-analyst-xi.vercel.app',
        changeOrigin: true,
        secure: true,
      },
    },
  },
})

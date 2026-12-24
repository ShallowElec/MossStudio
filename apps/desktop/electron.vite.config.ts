import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { feedbackBuildDefines } from './src/shared/feedback'
import { updateBuildDefines } from './src/shared/updateKeys'

const r = (p: string) => resolve(__dirname, p)

function loadDotenvFile(file: string): Record<string, string> {
  if (!existsSync(file)) return {}
  const out: Record<string, string> = {}
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const eq = line.indexOf('=')
    if (eq <= 0) continue
    const key = line
      .slice(0, eq)
      .trim()
      .replace(/^export\s+/, '')
    let value = line.slice(eq + 1).trim()
    if (value.length >= 2 && ((value.startsWith("'") && value.endsWith("'")) || (value.startsWith('"') && value.endsWith('"')))) {
      value = value.slice(1, -1)
    }
    out[key] = value
  }
  return out
}

const buildEnv: Record<string, string | undefined> = {
  ...loadDotenvFile(resolve(__dirname, '..', '..', '.env.local')),
  ...loadDotenvFile(resolve(__dirname, '.env.local')),
  ...process.env,
}

export default defineConfig({
  main: {
    // Test keys and the feed override exist only when the BUILD env sets them (CI integration
    // builds); every other build, release included, gets [] and "".
    define: {
      ...updateBuildDefines(process.env),
      ...feedbackBuildDefines(buildEnv),
    },
    resolve: {
      alias: { '@shared': r('src/shared'), '@main': r('src/main') },
    },
    build: {
      rollupOptions: {
        // Electron's asar-unaware fs (main/install copies app folders that hold app.asar).
        external: ['original-fs'],
        input: {
          index: r('src/main/index.ts'),
          backend: r('src/backend/index.ts'),
        },
      },
    },
    plugins: [externalizeDepsPlugin()],
  },
  preload: {
    resolve: {
      alias: { '@shared': r('src/shared'), '@main': r('src/main') },
    },
    plugins: [externalizeDepsPlugin()],
  },
  renderer: {
    root: r('src/renderer'),
    resolve: {
      alias: { '@renderer': r('src/renderer/src'), '@shared': r('src/shared') },
    },
    plugins: [react(), tailwindcss()],
    build: {
      rollupOptions: {
        input: {
          index: r('src/renderer/index.html'),
          web: r('src/renderer/web.html'),
        },
      },
    },
  },
})

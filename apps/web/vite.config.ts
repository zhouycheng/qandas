import { defineConfig, loadEnv } from 'vite'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'

const miniapp = fileURLToPath(new URL('../miniapp/miniprogram/', import.meta.url))

export default defineConfig(({ mode }) => {
  const target = loadEnv(mode, process.cwd(), '').QANDA_GATEWAY_PROXY_TARGET || 'http://127.0.0.1:8083'
  return {
    plugins: [
      react(),
      {
        name: 'shared-practice-core',
        resolveId(id) { if (id === 'virtual:practice-core') return '\0' + id },
        async load(id) {
          if (id !== '\0virtual:practice-core') return
          // Bundle the pure practice rules shared with the WeChat client.
          const result = await build({
            stdin: {
              contents: [
                "export { gradeBlanks } from './utils/fill-blank.js'",
                "export { summary } from './models/client-result.js'",
                "export { orderedItems } from './models/practice-snapshot.js'",
              ].join('\n'),
              resolveDir: miniapp,
            },
            bundle: true, write: false, format: 'esm', metafile: true,
          })
          Object.keys(result.metafile.inputs).filter(f => f !== '<stdin>').forEach(f => this.addWatchFile(f))
          return result.outputFiles[0].text
        },
      },
    ],
    optimizeDeps: { include: ['@qanda/content-format', 'katex'] },
    build: {
      commonjsOptions: { include: [/node_modules/, /packages\/content-format\/dist/] },
      rollupOptions: { output: { manualChunks: { 'content-format': ['@qanda/content-format'] } } },
    },
    server: {
      port: 5173,
      strictPort: true,
      fs: { allow: ['.', miniapp + 'assets/brand', '../../packages/content-format'] },
      proxy: { '/api': { target, changeOrigin: true, ws: true } },
    },
  }
})

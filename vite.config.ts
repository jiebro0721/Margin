import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'

export default defineConfig({
  base: './',
  plugins: [react(), {
    name: 'local-pdf-decoders', apply: 'build',
    generateBundle() {
      for (const name of ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js', 'LICENSE_JBIG2',
        'LICENSE_OPENJPEG', 'LICENSE_PDFJS_JBIG2', 'LICENSE_PDFJS_OPENJPEG']) {
        this.emitFile({ type: 'asset', fileName: `assets/${name}`, source: readFileSync(`node_modules/pdfjs-dist/wasm/${name}`) })
      }
      for (const [name, file] of [['CMAPS', 'cmaps/LICENSE'], ['FOXIT', 'standard_fonts/LICENSE_FOXIT']]) {
        this.emitFile({type: 'asset', fileName: `assets/LICENSE_${name}`, source: readFileSync(`node_modules/pdfjs-dist/${file}`)})
      }
    },
  }],
  build: {
    target: 'chrome134', assetsInlineLimit: 1024,
    rolldownOptions: {output: {codeSplitting: {groups: [
      {name: 'editor', test: /node_modules[\\/](?:@codemirror|@lezer|style-mod|crelt|w3c-keyname)[\\/]/},
      {name: 'math', test: /node_modules[\\/]katex[\\/]/},
      {name: 'react', test: /node_modules[\\/](?:react|react-dom|scheduler)[\\/]/},
    ]}}},
  },
})

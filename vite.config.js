import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'path'

export default defineConfig({
  base: './',
  plugins: [vue()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src')
    }
  },
  build: {
    target: ['es2020', 'edge88', 'chrome88', 'safari14']
  },
  server: {
    port: 3000,
    strictPort: true,
    fs: {
      strict: false,
      deny: ['.env', '.env.*', '*.{crt,pem}']
    }
  },
  clearScreen: false
})

import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: './',
  build: {
    // 直接构建到后端托管的 public/，省掉手动拷贝
    outDir: '../public',
    emptyOutDir: true,
  },
  server: {
    host: '0.0.0.0',
    port: Number(process.env.PORT) || 5173,
    allowedHosts: true,
    // 本地开发：/api 转发到本地后端；线上同源部署时不需要
    proxy: process.env.VITE_API_BASE ? undefined : {
      '/api': {
        target: `http://127.0.0.1:${process.env.BACKEND_PORT || 3085}`,
        changeOrigin: true,
      },
    },
  },
  preview: {
    host: '0.0.0.0',
    port: Number(process.env.PORT) || 4173,
    allowedHosts: true,
  },
})

import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: '/pdf-narrator/',
  plugins: [react()],
  test: {
    include: ['tests/unit/**/*.test.ts'],
  },
})

import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    globals: true,
    passWithNoTests: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: [
        'src/features/**/schemas/**/*.ts',
        'src/features/**/services/**/*.ts',
        'src/features/**/lib/**/*.ts',
        'src/server/services/**/*.ts',
        'src/server/repositories/**/*.ts',
        'src/server/rbac/**/*.ts',
        'src/server/security/**/*.ts',
        'src/server/migration/**/*.ts',
        'src/lib/**/*.ts',
      ],
      exclude: ['src/**/*.d.ts'],
      thresholds: {
        lines: 80,
      },
    },
    projects: [
      {
        extends: true,
        plugins: [react()],
        test: {
          name: 'components',
          environment: 'jsdom',
          setupFiles: ['tests/setup.ts'],
          include: ['tests/unit/**/*.test.tsx'],
        },
      },
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          setupFiles: ['tests/setup-node.ts'],
          include: ['tests/unit/**/*.test.ts', 'tests/integration/**/*.test.ts'],
          // next-auth (externalized) does `import 'next/server'` which the Node ESM loader
          // cannot resolve (next has no exports map; server.js needs extension inference).
          // Inlining lets Vite's resolver handle it, mirroring Next.js bundling behaviour.
          server: {
            deps: {
              inline: ['next-auth', '@auth/core'],
            },
          },
        },
      },
    ],
  },
})

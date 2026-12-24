import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'
import prettier from 'eslint-config-prettier/flat'

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Disable stylistic rules that conflict with Prettier (must be last of the presets).
  prettier,
  // Override default ignores of eslint-config-next + ignore generated artifacts.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    '.next-perf/**',
    'data/**',
    'backups/**',
    'out/**',
    'build/**',
    'next-env.d.ts',
    // Generated / vendored artifacts:
    'coverage/**',
    'playwright-report/**',
    'test-results/**',
    'src/app/globals.css',
  ]),
  {
    // All logging goes through the central logger (src/lib/logger.ts is the only
    // module allowed to touch console.*).
    files: ['src/**/*.{ts,tsx}', 'scripts/**/*.ts'],
    ignores: ['src/lib/logger.ts'],
    rules: {
      'no-console': 'error',
    },
  },
  {
    files: ['src/server/repositories/**/*.ts'],
    ignores: ['src/server/repositories/base.repository.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportDeclaration[source.value=/server\\/db\\/client/]',
          message:
            'Repositories other than base.repository.ts must not import the db singleton. All mutations run through withAudit()/setAuditContext(tx) in base.repository.ts (phase-1-foundation-spec §3.8 audit contract).',
        },
        {
          selector:
            "CallExpression[callee.object.name='db'][callee.property.name=/^(insert|update|delete|execute)$/]",
          message:
            'Direct db.insert/update/delete/execute is forbidden here: SET @audit_* outside a pinned transaction leaks audit attribution across pooled connections (§3.8).',
        },
      ],
    },
  },
])

export default eslintConfig

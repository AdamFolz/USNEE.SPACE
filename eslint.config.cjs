const globals = require('globals')
const ts = require('@typescript-eslint/eslint-plugin')

module.exports = [
  {
    ignores: [
      'dist/**',
      'build/p1/**',
      'node_modules/**',
      'coverage/**',
      'public/**',
      'landing/**',
      'scripts/**',
      'server/**',
      'supabase/**',
      'tools/**',
      'eslint.config.cjs',
      'tailwind.config.js',
      'postcss.config.js',
      'vite.config.ts'
    ],
  },
  require('@eslint/js').configs.recommended,
  ...ts.configs['flat/recommended'],
  {
    files: ['**/*.{ts,tsx,js,mjs,cjs}'],
    languageOptions: {
      globals: { ...globals.browser, ...globals.es2021, ...globals.vitest }
    },
    plugins: { 'react-hooks': require('eslint-plugin-react-hooks') },
    rules: {
      // react-hooks: rules-of-hooks — ошибка (реальные баги), deps — предупреждение.
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      // легаси-код намеренно широко использует any; отдельная расчистка не этой дорожки.
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrors: 'none' }
      ],
      // пустые catch-блоки здесь — осознанный fail-safe (analytics, storage).
      'no-empty': ['error', { allowEmptyCatch: true }],
      // чат-логи и отладочный вывод легальны в lib-обвязке; держим warn.
      'no-console': 'warn',
      '@typescript-eslint/ban-ts-comment': 'warn'
    },
  },
  {
    files: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'src/test/**'],
    rules: { 'no-global-assign': 'off' }
  }
]

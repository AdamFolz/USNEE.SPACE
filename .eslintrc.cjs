/* eslint-конфиг: brownfield-проход (дорожка CI, 03.12.2026).
   База: eslint:recommended + @typescript-eslint/recommended (v7, eslint 8).
   Правила, тонущие в легаси, понижены до warn; гейт в CI — `npm run lint`
   с зафиксированным --max-warnings (число в package.json, менять только вниз). */
module.exports = {
  root: true,
  env: {
    browser: true,
    es2021: true
  },
  globals: {
    describe: 'readonly',
    it: 'readonly',
    test: 'readonly',
    expect: 'readonly',
    vi: 'readonly',
    beforeEach: 'readonly',
    afterEach: 'readonly',
    beforeAll: 'readonly',
    afterAll: 'readonly'
  },
  parser: '@typescript-eslint/parser',
  parserOptions: {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: { jsx: true }
  },
  plugins: ['@typescript-eslint', 'react-hooks'],
  extends: [
    'eslint:recommended',
    'plugin:@typescript-eslint/recommended'
  ],
  ignorePatterns: [
    'dist/**',
    'node_modules/**',
    'coverage/**',
    'public/**',
    'landing/**',
    'scripts/**',
    'server/**',
    'supabase/**',
    'tools/**',
    '.eslintrc.cjs',
    'tailwind.config.js',
    'postcss.config.js',
    'vite.config.ts'
  ],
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
  overrides: [
    {
      // В тестах намеренно подменяют нативные глобалы (indexedDB) и молчат о
      // TS в моках — идиоматично для jsdom-обвязки, а не баг.
      files: ['src/**/*.test.ts', 'src/**/*.test.tsx', 'src/test/**'],
      rules: {
        'no-global-assign': 'off'
      }
    }
  ]
};

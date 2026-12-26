import js from '@eslint/js'
import tseslint from 'typescript-eslint'
import globals from 'globals'

export default tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.node,
        ...globals.es2022,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
      'prefer-const': 'error',
      'no-console': 'warn',
    },
  },
  // PKG-g (O97): the CAD layers' boundary. The model (@barocss/cad-model) imports no UI, no GPU and no app; the kernel
  // (@barocss/cad) imports nothing of layers above it.
  {
    files: ['packages/barocss-cad-model/**/*.ts'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [
        { group: ['react', 'react/*', 'react-dom', 'react-dom/*'], message: '@barocss/cad-model has no UI: React stays in the app.' },
        { group: ['@barocss/gpu', '@barocss/gpu/*'], message: '@barocss/cad-model has no GPU: rendering stays in the app.' },
        { group: ['**/apps/**', '@barocss/cad-studio-app', '@barocss/cad-studio-app/*'], message: '@barocss/cad-model imports nothing of an app.' },
        { group: ['@barocss/cad-cli', '@barocss/cad-cli/*'], message: '@barocss/cad-model sits below @barocss/cad-cli.' },
        { group: ['@barocss/cad-model', '@barocss/cad-model/*'], message: 'Inside @barocss/cad-model, import its modules by relative path: a package does not import itself by name.' },
      ] }],
    },
  },
  {
    files: ['packages/barocss-cad/**/*.{ts,mjs,js}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [
        { group: ['@barocss/cad-model', '@barocss/cad-model/*'], message: 'The kernel (@barocss/cad) imports nothing of the model above it.' },
        { group: ['@barocss/cad-cae', '@barocss/cad-cae/*'], message: 'The kernel (@barocss/cad) imports nothing of @barocss/cad-cae above it.' },
        { group: ['@barocss/cad-interop', '@barocss/cad-interop/*'], message: 'The kernel (@barocss/cad) imports nothing of @barocss/cad-interop above it.' },
        { group: ['@barocss/cad-parts', '@barocss/cad-parts/*'], message: 'The kernel (@barocss/cad) imports nothing of @barocss/cad-parts above it.' },
      ] }],
    },
  },
  {
    files: ['packages/barocss-cad-cae/**/*.{ts,mjs,js}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [
        { group: ['react', 'react/*', 'react-dom', 'react-dom/*'], message: '@barocss/cad-cae has no UI: React stays in the app.' },
        { group: ['@barocss/gpu', '@barocss/gpu/*'], message: '@barocss/cad-cae has no GPU: rendering stays in the app.' },
        { group: ['**/apps/**', '@barocss/cad-studio-app', '@barocss/cad-studio-app/*'], message: '@barocss/cad-cae imports nothing of an app.' },
        { group: ['@barocss/cad-model', '@barocss/cad-model/*'], message: '@barocss/cad-cae sits below @barocss/cad-model and may only depend on @barocss/cad.' },
      ] }],
    },
  },
  {
    files: ['packages/barocss-cad-frames/**/*.{ts,mjs,js}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [
        { group: ['react', 'react/*', 'react-dom', 'react-dom/*'], message: '@barocss/cad-frames has no UI: React stays in the app.' },
        { group: ['@barocss/gpu', '@barocss/gpu/*'], message: '@barocss/cad-frames has no GPU: rendering stays in the app.' },
        { group: ['**/apps/**', '@barocss/cad-studio-app', '@barocss/cad-studio-app/*'], message: '@barocss/cad-frames imports nothing of an app.' },
        { group: ['@barocss/cad-model', '@barocss/cad-model/*'], message: '@barocss/cad-frames sits below @barocss/cad-model and may only depend on @barocss/cad.' },
      ] }],
    },
  },
  {
    files: ['packages/barocss-cad-sheet/**/*.{ts,mjs,js}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [
        { group: ['react', 'react/*', 'react-dom', 'react-dom/*'], message: '@barocss/cad-sheet has no UI: React stays in the app.' },
        { group: ['@barocss/gpu', '@barocss/gpu/*'], message: '@barocss/cad-sheet has no GPU: rendering stays in the app.' },
        { group: ['**/apps/**', '@barocss/cad-studio-app', '@barocss/cad-studio-app/*'], message: '@barocss/cad-sheet imports nothing of an app.' },
        { group: ['@barocss/cad-model', '@barocss/cad-model/*'], message: '@barocss/cad-sheet sits below @barocss/cad-model and may only depend on @barocss/cad.' },
      ] }],
    },
  },
  {
    files: ['packages/barocss-cad-parts/**/*.{ts,mjs,js}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [
        { group: ['react', 'react/*', 'react-dom', 'react-dom/*'], message: '@barocss/cad-parts has no UI: React stays in the app.' },
        { group: ['@barocss/gpu', '@barocss/gpu/*'], message: '@barocss/cad-parts has no GPU: rendering stays in the app.' },
        { group: ['**/apps/**', '@barocss/cad-studio-app', '@barocss/cad-studio-app/*'], message: '@barocss/cad-parts imports nothing of an app.' },
        { group: ['@barocss/cad-model', '@barocss/cad-model/*'], message: '@barocss/cad-parts sits below @barocss/cad-model and may only depend on @barocss/cad.' },
      ] }],
    },
  },
  {
    files: ['packages/barocss-barocad/**/*.{ts,mjs,js}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [
        { group: ['react', 'react/*', 'react-dom', 'react-dom/*'], message: '@barocss/barocad has no UI: React stays in the app.' },
        { group: ['@barocss/gpu', '@barocss/gpu/*'], message: '@barocss/barocad has no GPU: rendering stays in the app.' },
        { group: ['**/apps/**', '@barocss/cad-studio-app', '@barocss/cad-studio-app/*'], message: '@barocss/barocad imports nothing of an app.' },
        { group: ['@barocss/cad-cli', '@barocss/cad-cli/*'], message: '@barocss/barocad sits below @barocss/cad-cli.' },
        { group: ['@barocss/barocad', '@barocss/barocad/*'], message: 'Inside @barocss/barocad, import its modules by relative path.' },
      ] }],
    },
  },
  // P4 (2026-10-27): in the kernel's hot folders a
  // function made in a loop must not read a variable the loop changes. Bind the value to a const first, or mark a
  // callback that runs at once and gathers into the variable with a reasoned disable comment.
  {
    files: ['packages/barocss-cad/src/{brep,intersect,core,blend,mesh}/**/*.ts'],
    rules: {
      'no-loop-func': 'error',
    },
  },
  {
    files: ['**/*.test.ts', '**/*.test.mjs', '**/*.spec.ts'],
    rules: {
      'no-console': 'off',
    },
  },
  {
    ignores: [
      'dist/**',
      'node_modules/**',
      '*.config.js',
      '*.config.ts',
    ],
  }
)

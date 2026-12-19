import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default [
  { ignores: ['**/dist/**', '**/coverage/**', '**/playwright-report/**', '**/test-results/**', 'skills/*/scripts/*.mjs', '.superpowers/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
];

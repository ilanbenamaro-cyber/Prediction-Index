// eslint.config.mjs — flat config (eslint 9) with eslint-config-next 15.5.31: core-web-vitals (Next + react +
// react-hooks rules) and typescript (@typescript-eslint recommended). CI lints CHANGED files only
// (.github/workflows/ci.yml); there is no repo-wide lint or reformat, so `git blame` on trust code stays intact
// (audit CQ P2-7). `next build` does not lint (next.config.mjs eslint.ignoreDuringBuilds).
import { FlatCompat } from '@eslint/eslintrc';

const compat = new FlatCompat({ baseDirectory: import.meta.dirname });

const eslintConfig = [
  ...compat.config({ extends: ['next/core-web-vitals', 'next/typescript'] }),
  {
    rules: {
      // `any` is used on purpose at untyped JSON / supabase boundaries (records are schema-validated, not typed):
      // reported, not blocking.
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    ignores: ['node_modules/**', '.next/**', 'docs/**', 'notes/**', 'next-env.d.ts', 'test/fixtures/**'],
  },
];

export default eslintConfig;

// scripts/dev/tsx-hooks.mjs — module hooks that let a hermetic `node --test` file import the app's .ts/.tsx
// components and render them with react-dom/server (no Next.js, no network, no env). Test-only: register it with
//   import { register } from 'node:module';
//   register('../scripts/dev/tsx-hooks.mjs', import.meta.url);
// then `await import('../components/…tsx')`. Resolves the tsconfig '@/' alias to the repo root and extensionless
// relative imports to .tsx/.ts/.mjs/.js; transpiles TS/TSX with the project's own typescript (jsx: react-jsx).
// next/* and server-only resolve to inert stubs (next-stub.mjs). Lives outside test/ so `node --test` does not run it as a test file.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';

const ROOT = new URL('../../', import.meta.url);
const EXTS = ['.tsx', '.ts', '.mjs', '.js'];

function tryFile(url) {
  const p = fileURLToPath(url);
  if (existsSync(p) && !p.endsWith('/')) return url.href;
  for (const e of EXTS) if (existsSync(p + e)) return pathToFileURL(p + e).href;
  for (const e of EXTS) if (existsSync(`${p}/index${e}`)) return pathToFileURL(`${p}/index${e}`).href;
  return null;
}

const NEXT_STUB = new URL('./next-stub.mjs', import.meta.url).href;

export async function resolve(specifier, context, next) {
  if (specifier.startsWith('next/') || specifier === 'server-only') return { url: NEXT_STUB, shortCircuit: true };
  if (specifier.startsWith('@/')) {
    const hit = tryFile(new URL(specifier.slice(2), ROOT));
    if (hit) return { url: hit, shortCircuit: true };
  }
  if ((specifier.startsWith('./') || specifier.startsWith('../')) && context.parentURL?.startsWith('file:')) {
    const base = new URL(specifier, context.parentURL);
    if (!/\.[cm]?[jt]sx?$|\.json$/.test(base.pathname)) {
      const hit = tryFile(base);
      if (hit) return { url: hit, shortCircuit: true };
    }
  }
  return next(specifier, context);
}

export async function load(url, context, next) {
  if (/\.tsx?$/.test(new URL(url).pathname)) {
    const src = readFileSync(fileURLToPath(url), 'utf8');
    const out = ts.transpileModule(src, {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
      fileName: fileURLToPath(url),
    });
    return { format: 'module', source: out.outputText, shortCircuit: true };
  }
  // A .tsx may import JSON the bundler way (no `with { type: 'json' }`, e.g. the how-it-works page's calibration
  // config): serve it as a module whose default export is the parsed file, as Next does.
  if (url.startsWith('file:') && new URL(url).pathname.endsWith('.json') && context.importAttributes?.type !== 'json') {
    return { format: 'module', source: `export default ${readFileSync(fileURLToPath(url), 'utf8')};`, shortCircuit: true };
  }
  return next(url, context);
}

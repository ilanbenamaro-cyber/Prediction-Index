// app/(gallery)/dev/gallery/axe/route.ts — axe-core for the gallery's accessibility run (PR 5.9). Serves the dev
// dependency's own axe.min.js so a browser walking the gallery can load it and call axe.run(); nothing in the app
// imports it, so it never reaches a client bundle. 404 unless UI_GALLERY=on (never on Vercel) or when the dev
// dependency is not installed. The path is assembled at request time so file tracing never copies it into a build.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { galleryEnabled } from '@/lib/ui-gallery.mjs';

export const dynamic = 'force-dynamic';

const PARTS = ['node_modules', 'axe-core', 'axe.min.js'];

export async function GET(): Promise<Response> {
  if (!galleryEnabled()) return new Response('Not found', { status: 404 });
  try {
    const src = await readFile(join(process.cwd(), ...PARTS.map((p) => String(p))), 'utf8');
    return new Response(src, { headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' } });
  } catch {
    return new Response('axe-core is not installed (dev dependency)', { status: 404 });
  }
}

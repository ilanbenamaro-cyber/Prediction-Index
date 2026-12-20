// app/opengraph-image.tsx — the share card every page links as og:image (plan 6.1; frontend audit P1-12): the brand mark
// and name from lib/brand.mjs, the landing page's promise, on the --bg surface. Static: rendered once at build (no
// params, no request data). Colours are the design tokens read from app/globals.css (no literal colour here; never a
// kind colour); type is the self-hosted IBM Plex Mono (.woff, which the image renderer reads; it cannot read woff2).
import { ImageResponse } from 'next/og';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NAME, TAGLINE } from '@/lib/brand.mjs';
import { resolveTokens } from '@/lib/design-tokens.mjs';

export const alt = `${NAME}: ${TAGLINE}`;
export const size = { width: 1200, height: 630 };
export const contentType = 'image/png';

const FONT_DIR = 'node_modules/@fontsource/ibm-plex-mono/files';

export default async function OpengraphImage() {
  const root = process.cwd();
  const [css, regular, semibold] = await Promise.all([
    readFile(join(root, 'app/globals.css'), 'utf8'),
    readFile(join(root, FONT_DIR, 'ibm-plex-mono-latin-400-normal.woff')),
    readFile(join(root, FONT_DIR, 'ibm-plex-mono-latin-600-normal.woff')),
  ]);
  const t = resolveTokens(css);
  // the card is 1200px wide: twice the page's type scale, from the same tokens
  const SCALE = 2;
  const px = (name: string) => parseFloat(c(name)) * SCALE;
  function c(name: string) {
    const v = t.get(name);
    if (!v) throw new Error(`opengraph-image: token ${name} missing from app/globals.css`);
    return v;
  }
  return new ImageResponse(
    <div
      style={{
        width: '100%',
        height: '100%',
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        padding: 72,
        background: c('--bg'),
        color: c('--text'),
        fontFamily: 'Plex Mono',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 20 }}>
        <div style={{ display: 'flex', gap: 6 }}>
          <div style={{ width: 14, height: 44, borderRadius: 3, background: c('--text') }} />
          <div style={{ width: 14, height: 44, borderRadius: 3, background: c('--text-3') }} />
        </div>
        <div style={{ fontSize: px('--fs-21'), fontWeight: 600 }}>{NAME}</div>
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 28 }}>
        <div style={{ fontSize: px('--fs-28'), fontWeight: 600, lineHeight: 1.15, maxWidth: 980 }}>
          Polymarket prices that can&apos;t all be right, with the proof attached.
        </div>
        <div style={{ fontSize: px('--fs-15'), color: c('--text-2') }}>{`${TAGLINE}.`}</div>
      </div>
      <div style={{ display: 'flex', height: 4, width: 160, background: c('--info') }} />
    </div>,
    {
      ...size,
      fonts: [
        { name: 'Plex Mono', data: regular, weight: 400, style: 'normal' },
        { name: 'Plex Mono', data: semibold, weight: 600, style: 'normal' },
      ],
    },
  );
}

// app/(public)/layout.tsx — the public pages (ruling R1, plan 6.1): /welcome, /how-it-works, /terms. Static: no session,
// no cookies, no Supabase (test/public-surface.test.js walks their import graph). The middleware serves them to anyone
// (exact paths, lib/public-paths.mjs). The record link appears only while flags.publicTrackRecord is on (read at build).
import { flags } from '@/lib/flags.mjs';
import { PublicShell } from '@/components/public/PublicShell';

export default function PublicLayout({ children }: { children: React.ReactNode }) {
  return <PublicShell recordLink={flags.publicTrackRecord}>{children}</PublicShell>;
}

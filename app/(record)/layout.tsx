// app/(record)/layout.tsx — /track-record's frame (plan 6.1, ruling R1). A member gets the app frame (as every app
// page); a signed-out visitor gets the public shell ONLY while flags.publicTrackRecord is on (owner item O5), and the
// page then renders its public view (settled rows and aggregates; app/(record)/track-record/page.tsx). With the flag
// off the middleware already sent them to /login; the redirect here is defense in depth. Renders per request (the
// session decides the frame); the data underneath is the 5-minute cached read.
import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import { getSessionUser } from '@/lib/auth/session';
import { flags } from '@/lib/flags.mjs';
import { AppFrame } from '@/components/shell/AppFrame';
import { PublicShell } from '@/components/public/PublicShell';
import { AlertBell } from '@/components/ui/AlertBell';
import { AlertBellLive } from '@/components/alerts/AlertBellLive';

export const dynamic = 'force-dynamic';

export default async function RecordLayout({ children }: { children: React.ReactNode }) {
  const user = await getSessionUser();
  if (!user) {
    if (!flags.publicTrackRecord) redirect('/login?next=%2Ftrack-record');
    return (
      <PublicShell recordLink current="/track-record">
        {children}
      </PublicShell>
    );
  }
  return (
    <AppFrame
      userEmail={user.email}
      bell={
        <Suspense fallback={<AlertBell count={null} />}>
          <AlertBellLive />
        </Suspense>
      }
    >
      {children}
    </AppFrame>
  );
}

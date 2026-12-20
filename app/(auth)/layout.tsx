// app/(auth)/layout.tsx — the sign-in and invite pages add the disclaimer footer below their card (plan 6.1: every page).
import { SiteFooter } from '@/components/public/SiteFooter';

export default function AuthGroupLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {children}
      <SiteFooter />
    </>
  );
}

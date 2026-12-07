// components/zones/CommandBar.tsx — the app's top bar (D31): brand, the four primary destinations, market search
// (⌘K, navigates to the market page) and the signed-in user. On narrow screens the nav moves to the bottom bar
// (components/shell/NavLinks) and the user block hides; search stays.
import Link from 'next/link';
import { LogoutButton } from '@/components/LogoutButton';
import { MarketSearch } from '@/components/zones/MarketSearch';
import { NavLinks } from '@/components/shell/NavLinks';

export function CommandBar({ userEmail }: { userEmail: string }) {
  return (
    <header className="topbar">
      <Link href="/" className="topbar-brand" aria-label="Prediction Index home">
        <span className="topbar-mark" aria-hidden="true" />
        Prediction Index
      </Link>
      <NavLinks className="topnav" />
      <div className="topbar-search"><MarketSearch /></div>
      <div className="topbar-user">
        <span title={userEmail}>{userEmail}</span>
        <LogoutButton />
      </div>
    </header>
  );
}

export function BottomBar() {
  return <NavLinks className="bottombar" short />;
}

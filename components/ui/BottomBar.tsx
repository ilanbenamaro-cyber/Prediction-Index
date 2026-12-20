// components/ui/BottomBar.tsx — the phone navigation (below 860px): the same five destinations and labels as the top
// bar, each with a 20px icon, fixed to the bottom with env(safe-area-inset-bottom) padding so it clears the home
// indicator. It follows <main> in the DOM, so the Tab order is skip link → top bar → page → bottom bar.
import { NavLinks } from './NavLinks';

export function BottomBar() {
  return <NavLinks variant="bottom" />;
}

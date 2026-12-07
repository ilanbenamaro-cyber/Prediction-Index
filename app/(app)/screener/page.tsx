// app/(app)/screener/page.tsx — moved: the screener is now the Opportunities home page (D31). Kept as a redirect so
// old links keep working.
import { redirect } from 'next/navigation';

export default function ScreenerRedirect() {
  redirect('/');
}

// app/(app)/screener/calibration/page.tsx — moved: calibration signals are the Statistical section of the
// Opportunities page (D31). Kept as a redirect so old links keep working.
import { redirect } from 'next/navigation';

export default function CalibrationRedirect() {
  redirect('/?type=statistical');
}

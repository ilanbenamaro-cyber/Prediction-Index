// scripts/dev/next-stub.mjs — inert stand-ins for next/* modules when tsx-hooks.mjs renders a component outside
// Next.js (hermetic tests). Server actions / navigation are never invoked by a static render.
import { createElement } from 'react';
const noop = () => {};
export const revalidatePath = noop;
export const revalidateTag = noop;
export const redirect = (u) => { throw new Error(`redirect(${u}) called during a static render`); };
export const notFound = () => { throw new Error('notFound() called during a static render'); };
export const useRouter = () => ({ push: noop, replace: noop, refresh: noop, back: noop, prefetch: noop });
export const usePathname = () => '/';
export const useSearchParams = () => new URLSearchParams();
export const cookies = async () => ({ get: () => undefined, getAll: () => [], set: noop });
export const headers = async () => new Headers();
export const NextResponse = Response;
export const after = noop;
export const NextRequest = Request;
const Link = ({ href, children, ...rest }) => createElement('a', { href: typeof href === 'string' ? href : String(href?.pathname ?? ''), ...rest }, children);
export default Link;

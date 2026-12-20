// lib/ui-gallery.d.mts — types for lib/ui-gallery.mjs.
type Env = Record<string, string | undefined>;
export declare const GALLERY_BASE: '/dev/gallery';
export declare function galleryEnabled(env?: Env): boolean;
export declare function isGalleryPath(pathname: string): boolean;
export declare function galleryBypassesGate(pathname: string, env?: Env): boolean;

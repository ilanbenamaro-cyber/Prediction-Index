// lib/public-paths.d.mts — types for lib/public-paths.mjs.
export declare const PUBLIC_PAGES: readonly string[];
export declare const PUBLIC_METADATA: readonly string[];
export declare const PUBLIC_STATIC_PATHS: readonly string[];
export declare const PUBLIC_RECORD_PATH: string;
export declare const SIGNED_OUT_HOME: string;
export declare const PASSWORD_RESET_PATHS: readonly string[];
export declare function isPublicStaticPath(pathname: unknown): boolean;
export declare function isPublicPath(pathname: unknown, flags?: { publicTrackRecord?: boolean }): boolean;
export declare function indexablePaths(flags?: { publicTrackRecord?: boolean }): string[];
export declare function robotsRules(
  origin: string,
  flags?: { publicTrackRecord?: boolean },
): { rules: { userAgent: string; allow: string[]; disallow: string }[]; sitemap: string };

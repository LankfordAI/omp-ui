/**
 * On-demand session guide URIs (`omp-ui://guide/*`, #1656).
 * Pure constants and path parser — zero Node or Electron imports (ADR-0002).
 */

export const GUIDE_URI_PREFIX = "omp-ui://guide/";
export const GUIDE_RESOURCE_PREFIX = "guide/";

export const GUIDE_SLUGS = ["dispatch", "vault", "browser-pane"] as const;
export type GuideSlug = (typeof GUIDE_SLUGS)[number];

export const DISPATCH_GUIDE_URI = `${GUIDE_URI_PREFIX}dispatch`;
export const VAULT_GUIDE_URI = `${GUIDE_URI_PREFIX}vault`;
export const BROWSER_PANE_GUIDE_URI = `${GUIDE_URI_PREFIX}browser-pane`;

const GUIDE_SLUG_SET: ReadonlySet<string> = new Set(GUIDE_SLUGS);

/**
 * Parses a host-URI resource path (already stripped of query string) for
 * `guide` or `guide/<slug>`. Returns `null` when the path is not under the
 * `guide` namespace. When under `guide`, `known` is the matched `GuideSlug`
 * or `null` for an unknown/empty/nested slug.
 */
export function parseGuideResourcePath(
  resourcePath: string,
): { slug: string; known: GuideSlug | null } | null {
  if (resourcePath === "guide") {
    return { slug: "", known: null };
  }
  if (!resourcePath.startsWith(GUIDE_RESOURCE_PREFIX)) {
    return null;
  }
  const slug = resourcePath.slice(GUIDE_RESOURCE_PREFIX.length);
  const known = GUIDE_SLUG_SET.has(slug) ? (slug as GuideSlug) : null;
  return { slug, known };
}

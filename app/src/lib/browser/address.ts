/**
 * Where words that are not an address are looked up when this deployment has no search page of its own.
 *
 * Escouade : Qwant rather than Chrome's own default. Google, Bing and DuckDuckGo are American companies, the reason
 * Parallel, Exa and Firecrawl are closed in this fork. Qwant is a French company under EU law, does not profile the
 * people who search, and answers partly from a European index of its own; Startpage, Dutch, would only pass the words
 * on to Google. A deployment that runs its own SearXNG replaces this with its page (`searchPage` on /api/me), which
 * the person's browser reaches through its own network policy (`personBrowserEgressPolicy` on the server).
 */
export const FALLBACK_SEARCH = "https://www.qwant.com/?q=";

/** An address that already says how to reach it. `localhost:3000` is not one: its `localhost:` is a host, not a
 * scheme, so only a scheme followed by `//`, or one of the few that never take it, counts. */
const HAS_SCHEME =
  /^(?:[a-z][a-z0-9+.-]*:\/\/|(?:about|data|mailto|view-source):)/i;

/** A host with no spaces (a name with a dot in it, `localhost`, or a bracketed IPv6 address), perhaps with a port and
 * a path. */
const LOOKS_LIKE_HOST =
  /^(?:\[[0-9a-f:.]+\]|[^\s/?#:]+\.[^\s/?#:]+|localhost)(?::\d+)?(?:[/?#]\S*)?$/i;

/** A search page the server gave: an http or https address ending where the typed words go. */
const SEARCH_PAGE = /^https?:\/\/[^\s]+[?&]q=$/i;

/**
 * What the address bar sends for what the person typed, as Chrome's address bar reads it: an address as it is, a
 * bare host as https, and anything else as a search, on `searchPage` when the deployment gave one. `null` for nothing
 * typed.
 */
export function addressFrom(
  typed: string,
  searchPage?: string | null,
): string | null {
  const text = typed.trim();
  if (!text) return null;
  if (HAS_SCHEME.test(text)) return text;
  if (LOOKS_LIKE_HOST.test(text)) return `https://${text}`;
  const search =
    searchPage && SEARCH_PAGE.test(searchPage) ? searchPage : FALLBACK_SEARCH;
  return `${search}${encodeURIComponent(text)}`;
}

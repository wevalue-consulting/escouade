import type { AppAccess } from "@/lib/app-access/queries";
import { type Locale, locale, setLocale } from "@/lib/i18n";

/**
 * One app as `GET /api/plugins/for/:agentId/apps` answers it: Gmail, through Composio, under each
 * person's own account, ready. Each test overrides only the fields its case is about.
 */
export function appAccess(overrides: Partial<AppAccess> = {}): AppAccess {
  return {
    key: "composio-gmail",
    displayName: "Gmail",
    logo: null,
    provider: "composio",
    account: "personal",
    connect: "consent",
    authScheme: "OAUTH2",
    accountMode: "personal",
    state: "ready",
    unavailable: null,
    accountHolder: "you",
    asksFirst: false,
    granted: true,
    ownerGrants: "any",
    givenByOwner: false,
    needsConnect: false,
    connectedAt: null,
    requestKind: null,
    request: null,
    ...overrides,
  };
}

export async function dansLaLangue(langue: Locale, essai: () => Promise<void>) {
  const avant = locale();
  setLocale(langue);
  try {
    await essai();
  } finally {
    setLocale(avant);
  }
}

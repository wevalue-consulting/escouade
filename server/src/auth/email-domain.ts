/**
 * Which addresses this deployment admits, on top of whatever the provider decided.
 *
 * WHY THE PROVIDER IS NOT ENOUGH. Each of the three answers a different question from "is this one
 * of our people". `MICROSOFT_OAUTH_TENANT_ID` defaults to `common`, which is any Microsoft account
 * including personal ones. Okta has no equivalent setting. Google has one, and it is better than
 * this, because Google verifies Workspace domain ownership: a deployment signing people in with
 * Google should narrow it there as well rather than instead.
 *
 * WHAT THIS IS NOT. A filter, not a boundary, and the difference is the address it is given.
 * OpenBot never sets `requireEmailVerification` and never reads `users.emailVerified`, and Entra's
 * `email` claim comes from a directory attribute that the tenant's own administrator writes. So on
 * a multi-tenant deployment this refuses somebody who fills in the form honestly and does not stop
 * somebody who does not. That is why `config.ts` refuses the combination of a list and
 * `tenantId: common` outright: the list is load-bearing there and cannot bear it.
 *
 * UNSET MEANS UNCHANGED. An empty list admits everybody, which is what every deployment running
 * today already does.
 */
import { domainToASCII } from "node:url";
import { productName } from "@openbot/shared/product-name";

/**
 * One domain, in the single spelling both sides of the comparison are reduced to.
 *
 * ONE FUNCTION FOR BOTH SIDES, for the reason `target.ts` gives about its own canonicaliser: "Two
 * copies drift, and the copy that misses an alias is the one that lets a credential endpoint
 * through." The list an operator writes and the address a provider returns go through this, so a
 * rule cannot mean one thing when written and another when matched.
 *
 * `domainToASCII` is IDNA/UTS-46, which is what a browser and a resolver apply. It lower-cases,
 * folds an IDN to punycode so a list may be written either way, maps the codepoints that are
 * defined to be equivalent, and answers "" for a name that is not one. A leading `@` is accepted
 * because `@example.com` is how people quote a domain; a trailing dot goes because it is the same
 * name to DNS.
 */
export function normalizeDomain(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/^@+/, "").replace(/\.+$/, "");
  if (!trimmed) return undefined;
  /*
   * Lower-cased here rather than left to `domainToASCII`, which folds case for the non-ASCII it
   * maps and does NOT promise it for an all-ASCII label. Measured: bun 1.3.14, which the published
   * image ships, returns "EXAMPLE.COM" unchanged, while bun 1.4.2 returns "example.com". Relying on
   * it meant a deployment refused its own people the moment an address arrived with a capital in
   * the domain, on the runtime it actually ships. The answer must not depend on what is underneath.
   */
  const ascii = domainToASCII(trimmed.toLowerCase());
  return ascii.length > 0 ? ascii.toLowerCase() : undefined;
}

/**
 * The domain an address is at, or undefined when it is not an address.
 *
 * Split on the LAST `@`, because a quoted local part may legally contain one
 * (`"a@b"@example.com`). That rule is only true of a quoted one: `a@b@example.com` is not an
 * address at all, and reading it as being at `example.com` would admit
 * `attacker@evil.test@example.com` to a deployment that named `example.com`. So an unquoted local
 * part carrying a second `@` is refused rather than interpreted.
 */
function emailDomain(email: string): string | undefined {
  const at = email.lastIndexOf("@");
  if (at <= 0) return undefined;

  const local = email.slice(0, at);
  if (local.includes("@") && !(local.startsWith('"') && local.endsWith('"'))) {
    return undefined;
  }

  return normalizeDomain(email.slice(at + 1));
}

/**
 * May this address sign in?
 *
 * An empty list is "no opinion" and admits. An address with no readable domain is refused once a
 * list exists, because admitting something the rule cannot be applied to is the case the rule is
 * for.
 *
 * EXACT, NO WILDCARDS, for the reason `AGENT_ENDPOINT_ALLOWED_HOSTS` gives: a pattern that widens
 * by accident is the usual way a host check fails. `example.com` therefore admits neither
 * `sub.example.com` nor `evil-example.com`, and a deployment with subdomains names them.
 *
 * One thing it cannot see: an Entra B2B guest's UPN is `alice_contoso.com#EXT#@yours.onmicrosoft.com`,
 * so a deployment that names its own `onmicrosoft.com` domain admits every guest the tenant has
 * ever invited. Name the domains your staff actually use.
 */
export function emailDomainAllowed(
  email: string | null | undefined,
  allowedDomains: readonly string[],
): boolean {
  if (allowedDomains.length === 0) return true;
  if (typeof email !== "string") return false;

  const domain = emailDomain(email);
  if (!domain) return false;

  return allowedDomains.some((allowed) => normalizeDomain(allowed) === domain);
}

/** What a refused person is told. Names the rule, not the list, which is nobody else's business. */
export function domainRefusalMessage(): string {
  return `${productName()} doesn't accept that email domain. Sign in with your work account, or ask an admin to add your domain.`;
}

/*
 * Escouade (#633, spec 17, question 17) : la liste d'adresses admises à la connexion
 * (`SIGNIN_ALLOWED_EMAILS`), pour une instance qui n'ouvre qu'à un service.
 *
 * Même famille que la liste de domaines ci-dessus, et mêmes limites : un filtre sur l'adresse que
 * rend le fournisseur, pas une frontière plus forte que lui. C'est pourquoi `config.ts` la refuse
 * aussi avec un locataire Microsoft qui ne nomme aucun annuaire.
 *
 * VIDE VEUT DIRE INCHANGÉ. Une liste vide n'a pas d'avis et admet tout le monde, comme aujourd'hui.
 * Quand les deux listes sont posées, une connexion passe les deux.
 */

/**
 * Une adresse, dans l'écriture unique à laquelle les deux côtés de la comparaison sont ramenés :
 * celle que l'exploitant écrit dans la liste, et celle que rend le fournisseur.
 *
 * Minuscules partout, comme `INITIAL_ADMIN_EMAILS` et la liste des accès retirés
 * (`roles.ts`, `people/store.ts`) ; le domaine passe par `normalizeDomain`, pour qu'un domaine
 * écrit en IDN ou en punycode soit le même. Le découpage est celui de `emailDomain` : au dernier
 * `@`, et rien pour une partie locale non citée qui porte un second `@`.
 */
export function normalizeEmailAddress(raw: string): string | undefined {
  const trimmed = raw.trim();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) return undefined;

  const local = trimmed.slice(0, at);
  if (local.includes("@") && !(local.startsWith('"') && local.endsWith('"'))) {
    return undefined;
  }

  const domain = normalizeDomain(trimmed.slice(at + 1));
  if (!domain) return undefined;
  return `${local.toLowerCase()}@${domain}`;
}

/**
 * Cette adresse est-elle dans la liste des adresses admises ?
 *
 * Une liste vide n'a pas d'avis et admet. Une fois la liste posée, une adresse illisible est
 * refusée, pour la raison que donne `emailDomainAllowed`. Correspondance exacte, sans joker ni
 * sous-adresse : `alice+x@exemple.fr` n'est pas `alice@exemple.fr`.
 */
export function emailAddressAllowed(
  email: string | null | undefined,
  allowedEmails: readonly string[],
): boolean {
  if (allowedEmails.length === 0) return true;
  if (typeof email !== "string") return false;

  const address = normalizeEmailAddress(email);
  if (!address) return false;

  return allowedEmails.some(
    (allowed) => normalizeEmailAddress(allowed) === address,
  );
}

/** Ce que lit la personne refusée. Nomme la règle, jamais la liste ni qui y figure. */
export function addressRefusalMessage(): string {
  return `${productName()} doesn't accept that email address. Ask an admin to add it.`;
}

/**
 * Escouade (#645, suite de #633) : la ligne que le serveur écrit au démarrage sur la liste
 * d'adresses admises. Retirer `SIGNIN_ALLOWED_EMAILS` rouvre l'instance à toute adresse des domaines
 * admis, et rien ne le disait : la ligne dit si une liste est posée, et combien d'entrées elle compte.
 *
 * JAMAIS UNE ADRESSE, ni un domaine : le journal du serveur n'a pas à porter qui est admis, comme
 * les refus au démarrage (`config.ts`), qui donnent le rang de l'entrée. Le nombre est celui des
 * adresses retenues, doublons retirés.
 */
export function signInAllowedEmailsLine(allowedEmails: readonly string[]): {
  type: "signin-allowed-emails";
  list: boolean;
  entries: number;
  message: string;
} {
  const entries = allowedEmails.length;
  return {
    type: "signin-allowed-emails",
    list: entries > 0,
    entries,
    message:
      entries > 0
        ? `SIGNIN_ALLOWED_EMAILS admits ${entries} ${entries === 1 ? "address" : "addresses"}: no other address signs in, even from an admitted domain.`
        : "SIGNIN_ALLOWED_EMAILS is not set: every address the identity provider and SIGNIN_ALLOWED_EMAIL_DOMAINS admit may sign in.",
  };
}

// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { jouerLesMutants, type Mutant } from "./support/mutants";

/**
 * #74 : au retour d'un consentement, le compte rendu par le fournisseur doit être celui de la personne
 * d'Escouade. Chaque mutant enfreint une règle de cette vérification ; une suite au moins doit rougir.
 * #313 y ajoute ses suites : la révocation du jeton refusé, la phrase qui nomme le fournisseur, le délai
 * de la lecture Notion et la section Google Drive du guide. #341 : ne révoquer que sur un autre compte,
 * le jeton racheté que le retour ne range pas, la révocation au retrait (Google Drive, Notion),
 * l'affichage du registre et les échecs de la révocation jusqu'au registre. #354 : à une reconnexion,
 * l'ancien jeton révoqué quand cela ne coupe pas la nouvelle connexion, sans retenir la personne.
 *
 * `TEST_DATABASE_URL=… bun server/scripts/mutants-compte-oauth.ts` depuis la racine (des numéros en
 * arguments pour n'en jouer que certains).
 */

const ROUTE_SUITE = "server/tests/oauth-callback-account.test.ts";
const STORE_SUITE = "server/tests/oauth-account-refused.integration.test.ts";
const APP_SUITE = "app/tests/connected-accounts-oneshot-params.test.tsx";
const OUTCOME_SUITE = "app/tests/audit-outcome.test.ts";
const CATALOGUE_SUITE = "server/tests/plugin-catalogue.test.ts";
const REMOVAL_SUITE =
  "server/tests/revocation-retrait-google-notion.integration.test.ts";

const RECONNECT_SUITE =
  "server/tests/reconnexion-revocation.integration.test.ts";

const NEEDS_DATABASE = new Set([STORE_SUITE, REMOVAL_SUITE, RECONNECT_SUITE]);

const CHECK = "server/src/plugins/account-check.ts";
const CALLBACK = "server/src/plugins/route-groups/oauth-callback.ts";
const OAUTH = "server/src/plugins/oauth.ts";
const DOCS = "server/src/plugins/lasuite-docs.ts";
const DRIVE = "server/src/plugins/google-drive-rest.ts";
const MCP = "server/src/plugins/mcp.ts";
const CATALOGUE = "server/src/plugins/catalogue.ts";
const STORE = "server/src/plugins/plugin-store/connections.ts";
const CONTEXT = "server/src/plugins/plugin-store/context.ts";
const SERVERS = "server/src/plugins/plugin-store/servers.ts";
const MODEL = "server/src/plugins/plugin-store/model.ts";
const SCREEN = "app/src/routes/_authed/_app/connections.index.tsx";
const OUTCOME = "app/src/lib/audit/outcome.ts";
const CELLS = "app/src/components/audit/audit-cells.tsx";
const GUIDE = "docs/guide/administrateurs.md";

const MUTANTS: Mutant[] = [
  {
    name: "le compte d'une autre personne est rangé",
    group: "comparaison",
    file: CHECK,
    from: '    ? null\n    : "another_account";\n',
    to: "    ? null\n    : null;\n",
    suites: [ROUTE_SUITE],
  },
  {
    name: "un fournisseur qui ne dit pas le compte laisse ranger le jeton",
    group: "comparaison",
    file: CHECK,
    from: 'if (!addresses || addresses.length === 0) return "account_unknown";',
    to: "if (!addresses || addresses.length === 0) return null;",
    suites: [ROUTE_SUITE],
  },
  {
    name: "sans jeton d'accès ou sans adresse de la personne, le jeton est rangé sans comparer",
    group: "comparaison",
    file: CHECK,
    from: 'if (person === "" || !input.accessToken) return "account_unknown";',
    to: 'if (person === "" || !input.accessToken) return null;',
    suites: [ROUTE_SUITE],
  },
  {
    name: "la casse et les espaces font refuser son propre compte",
    group: "comparaison",
    file: CHECK,
    from: "const comparable = (address: string) => address.trim().toLowerCase();",
    to: "const comparable = (address: string) => address;",
    suites: [ROUTE_SUITE],
  },
  {
    name: "le retour ne vérifie aucun compte",
    group: "retour",
    file: CALLBACK,
    from: "      if (accountChecked(entry)) {",
    to: "      if (false) {",
    suites: [ROUTE_SUITE],
  },
  {
    name: "un refus n'est pas inscrit au registre",
    group: "retour",
    file: CALLBACK,
    from: "          await store.recordAccountRefused({",
    to: "          void ({",
    suites: [ROUTE_SUITE],
  },
  {
    name: "l'échange du code ne rend pas le jeton d'accès",
    group: "retour",
    file: OAUTH,
    from: "      ? { accessToken: body.access_token }",
    to: "      ? {}",
    suites: [ROUTE_SUITE],
  },
  {
    name: "un fournisseur qui lève laisse ranger le jeton",
    group: "comparaison",
    file: CHECK,
    from: '  } catch {\n    return "account_unknown";\n  }',
    to: "  } catch {\n    return null;\n  }",
    suites: [ROUTE_SUITE],
  },
  {
    name: "Docs n'est plus vérifié",
    group: "fournisseurs",
    file: DOCS,
    from: "export async function accountOf(",
    to: "async function accountOfUnused(",
    suites: [ROUTE_SUITE],
  },
  {
    name: "Google Drive n'est plus vérifié",
    group: "fournisseurs",
    file: DRIVE,
    from: "export async function accountOf(",
    to: "async function accountOfUnused(",
    suites: [ROUTE_SUITE],
  },
  {
    name: "la lecture du compte Google suit les redirections",
    group: "fournisseurs",
    file: DRIVE,
    from: '{ fields: "user(emailAddress)" },\n    "manual",',
    to: '{ fields: "user(emailAddress)" },\n    "follow",',
    suites: [ROUTE_SUITE],
  },
  {
    name: "Notion n'est plus vérifié",
    group: "fournisseurs",
    file: CATALOGUE,
    from: '    accountTool: "notion-get-self",',
    to: "    accountTool: undefined,",
    suites: [ROUTE_SUITE],
  },
  {
    name: "un robot Notion est pris pour la personne",
    group: "fournisseurs",
    file: MCP,
    from: '  if (user?.type !== "person") return null;',
    to: "",
    suites: [ROUTE_SUITE],
  },
  {
    name: "un résultat Notion en erreur est cru",
    group: "fournisseurs",
    file: MCP,
    from: "  if (result.isError === true) return null;",
    to: "",
    suites: [ROUTE_SUITE],
  },
  {
    name: "l'adresse comparée n'est pas celle de la personne",
    group: "magasin",
    file: STORE,
    from: "      return row?.email?.trim() ? row.email : null;",
    to: '      return row?.email?.trim() ? row.email : "quelquun@ministere.example";',
    suites: [STORE_SUITE],
  },
  {
    name: "la page ne dit pas quoi faire quand le compte n'est pas le sien",
    group: "app",
    file: SCREEN,
    from: "  return keyedLookup(OTHER_ACCOUNT_NOTICES, outcome)?.() ?? null;",
    to: "  return null;",
    suites: [APP_SUITE],
  },
  {
    name: "la page du registre dit « Autorisé » pour un consentement refusé",
    group: "app",
    file: OUTCOME,
    // #364 : la liste a reçu, après ce type, la variante des anciennes actions de dossier refusées.
    from: '  "mcp.account_refused",\n',
    to: "",
    suites: [OUTCOME_SUITE],
  },
  // #313 : les suites de la PR 309.
  {
    name: "#313 : le retour nomme le même fournisseur pour tous les connecteurs",
    group: "retour",
    file: CHECK,
    from: '  ["google-drive", "other-account-google"],',
    to: '  ["google-drive", "other-account-identity-provider"],',
    suites: [ROUTE_SUITE],
  },
  {
    name: "#313 : la page cite ProConnect pour Google",
    group: "app",
    file: SCREEN,
    from: "Soit une autre personne est restée connectée à Google dans ce navigateur",
    to: "Soit une autre personne est restée connectée à ProConnect dans ce navigateur",
    suites: [APP_SUITE],
  },
  {
    name: "#313 : le jeton refusé n'est pas révoqué",
    group: "révocation",
    file: CALLBACK,
    from: "        ? store.revokeRefusedGrant(grant)",
    to: "        ? Promise.resolve()",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#313 : la redirection attend la révocation",
    group: "révocation",
    file: CALLBACK,
    from: "            settleRefusedGrant(store, {",
    to: "            await store.revokeRefusedGrant({",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#313 : un registre qui n'inscrit pas le refus laisse le jeton valable",
    group: "révocation",
    file: CALLBACK,
    from: "          } finally {\n            settleRefusedGrant(store, {",
    to: "          } finally {\n          }\n          {\n            settleRefusedGrant(store, {",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#313 : la révocation de Docs ignore LASUITE_OIDC_REVOCATION_URL",
    group: "révocation",
    file: CHECK,
    from: "    return laSuiteFor(environment)?.revocationUrl ?? null;",
    to: "    return null;",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#313 : le secret du client part chez Google",
    group: "révocation",
    file: CATALOGUE,
    from: "      revokeTokenOnly: true,\n",
    to: "",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#313 : un jeton resté valable est inscrit comme révoqué",
    group: "révocation",
    file: STORE,
    from: '          : "mcp.refused_grant_left_live",',
    to: '          : "mcp.refused_grant_revoked",',
    suites: [STORE_SUITE],
  },
  {
    name: "#313 : la page du registre dit « Autorisé » pour un jeton resté valable",
    group: "app",
    file: OUTCOME,
    from: '  "mcp.refused_grant_left_live",\n',
    to: "",
    suites: [OUTCOME_SUITE],
  },
  {
    name: "#313 : le délai de la lecture Notion ne borne que l'appel de l'outil",
    group: "fournisseurs",
    file: MCP,
    from: '  deadline?.addEventListener("abort", giveUp, { once: true });\n',
    to: "",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#313 : le guide des administrateurs n'a pas de section Google Drive",
    group: "guide",
    file: GUIDE,
    from: "\n## Brancher Google Drive\n",
    to: "\n## Google Drive\n",
    suites: [CATALOGUE_SUITE],
  },
  // #341, point 1 : ne révoquer que sur un autre compte, jamais sur un compte inconnu.
  {
    name: "#341 : la règle révoque aussi un compte inconnu",
    group: "compte inconnu",
    file: CHECK,
    from: '  return refusal === "another_account";',
    to: "  return true;",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#341 : le retour révoque tout refus, sans lire la règle",
    group: "compte inconnu",
    file: CALLBACK,
    from: "      refusedGrantIsRevoked(refusal)\n",
    to: "      true\n",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#341 : un compte inconnu laissé valable n'est pas inscrit au registre",
    group: "compte inconnu",
    file: CALLBACK,
    from: "        : store.recordRefusedGrantLeftLive({",
    to: "        : Promise.resolve({",
    suites: [ROUTE_SUITE],
  },
  // #341, point 2 : le jeton racheté et ni rangé, ni révoqué, ni inscrit.
  {
    name: "#341 : une adresse illisible sort par le catch du retour, sans rien inscrire",
    group: "rangement",
    file: CALLBACK,
    from: "personEmail: await personEmailOrNull(store, state),",
    to: "personEmail: await store.connectingPersonEmail(state.userId),",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#341 : un rangement manqué n'est pas inscrit au registre",
    group: "rangement",
    file: CALLBACK,
    from: "            store.recordUnrecordedGrant({",
    to: "            Promise.resolve({",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#341 : un rangement manqué est révoqué, au risque de la connexion de la personne",
    group: "rangement",
    file: CALLBACK,
    from: "            store.recordUnrecordedGrant({",
    to: "            store.revokeRefusedGrant({",
    suites: [ROUTE_SUITE],
  },
  // #341, point 3 : la révocation au retrait d'une personne ou du connecteur.
  {
    name: "#341 : le retrait ne révoque rien chez Google ni chez Notion",
    group: "retrait",
    file: CHECK,
    from: "  return entry.auth.revokeUrl ?? null;",
    to: "  return null;",
    suites: [REMOVAL_SUITE],
  },
  {
    name: "#341 : le retrait ne révoque que chez le fournisseur d'identité de La Suite",
    group: "retrait",
    file: CONTEXT,
    from: "    if (!entry) return null;\n    const revocationUrl = grantRevocationUrl(entry);",
    to: '    if (!entry || entry.auth.kind !== "user-oauth" || !entry.auth.issuer) return null;\n    const revocationUrl = grantRevocationUrl(entry);',
    suites: [REMOVAL_SUITE],
  },
  {
    name: "#341 : un client Google illisible empêche la révocation du jeton Google",
    group: "retrait",
    file: CONTEXT,
    from: "      if (!tokenOnly) {",
    to: "      if (true) {",
    suites: [REMOVAL_SUITE],
  },
  {
    name: "#341 : le client de Notion n'est pas lu avant le retrait du connecteur",
    group: "retrait",
    file: SERVERS,
    from: "          ? await storedOAuthClient(serverId).catch(() => null)\n          : null;",
    to: "          ? null\n          : null;",
    suites: [REMOVAL_SUITE],
  },
  {
    name: "#341 : une révocation refusée arrête le retrait du connecteur",
    group: "retrait",
    file: SERVERS,
    // #364 : la réponse du fournisseur passe par `withdrawalRevocationAsSaid`.
    from: "            client: clientForRevocation,\n          }),\n        });\n",
    to: '            client: clientForRevocation,\n          }),\n        });\n        if (revocation?.revocationFailure) throw new Error("révocation refusée");\n',
    suites: [REMOVAL_SUITE],
  },
  // #341, point 4 : l'affichage du registre.
  {
    name: "#341 : une déconnexion dont la révocation a échoué est dite « Autorisé »",
    group: "app",
    file: OUTCOME,
    // #354 : la règle est devenue une variante, lue par `rowIsAuditVariant`.
    // #364 : les variantes « Refusé » ont leur propre liste ; celle-ci est la liste « Non abouti ».
    from: "    DID_NOT_HAPPEN_VARIANTS.some((name) =>\n      rowIsAuditVariant(name, { eventType, payload }),",
    to: "    DID_NOT_HAPPEN_VARIANTS.some((name) =>\n      false && rowIsAuditVariant(name, { eventType, payload }),",
    suites: [OUTCOME_SUITE],
  },
  {
    name: "#341 : un consentement annulé resté valable est dit « Autorisé »",
    group: "app",
    file: OUTCOME,
    from: '  "mcp.cancelled_grant_left_live",\n',
    to: "",
    suites: [OUTCOME_SUITE],
  },
  {
    name: "#341 : un rangement manqué est dit « Autorisé »",
    group: "app",
    file: OUTCOME,
    from: '  "mcp.unrecorded_grant_left_live",\n',
    to: "",
    suites: [OUTCOME_SUITE],
  },
  // #341, point 6 : les échecs de la révocation jusqu'au registre.
  {
    name: "#341 : un délai dépassé est inscrit comme un fournisseur injoignable, et l'inverse",
    group: "révocation",
    file: MODEL,
    from: '          ? "timeout"\n          : "unreachable",',
    to: '          ? "unreachable"\n          : "timeout",',
    suites: [STORE_SUITE],
  },
  // #354, point 1 : à une reconnexion, l'ancien jeton.
  {
    name: "#354 : le même jeton rendu deux fois est révoqué, et la connexion avec",
    group: "reconnexion",
    file: CHECK,
    from: '  if (input.previous === input.current)\n    return { revoke: false, why: "same_token" };\n',
    to: "",
    suites: [ROUTE_SUITE, RECONNECT_SUITE],
  },
  {
    name: "#354 : une reconnexion Google révoque l'ancien jeton, et le nouveau tombe avec",
    group: "reconnexion",
    file: CHECK,
    from: '    case "account":\n      return { revoke: false, why: "same_grant" };',
    to: '    case "account":\n      return { revoke: true };',
    suites: [ROUTE_SUITE, RECONNECT_SUITE],
  },
  {
    name: "#354 : Docs révoque l'ancien jeton de la même session SSO, et le nouveau tombe avec",
    group: "reconnexion",
    file: CHECK,
    from: 'if (before === now) return { revoke: false, why: "same_session" };',
    to: "if (before === now) return { revoke: true };",
    suites: [ROUTE_SUITE, RECONNECT_SUITE],
  },
  {
    name: "#354 : une session qui ne se lit pas est révoquée quand même",
    group: "reconnexion",
    file: CHECK,
    from: '      if (before === null || now === null)\n        return { revoke: false, why: "session_unknown" };\n',
    to: "      if (before === null || now === null) return { revoke: true };\n",
    suites: [ROUTE_SUITE, RECONNECT_SUITE],
  },
  {
    name: "#354 : un connecteur dont la portée n'est pas connue est révoqué quand même",
    group: "reconnexion",
    file: CHECK,
    from: '    default:\n      return { revoke: false, why: "reach_unknown" };',
    to: "    default:\n      return { revoke: true };",
    suites: [ROUTE_SUITE, RECONNECT_SUITE],
  },
  {
    // Arbitrage du pilote : pas de révocation Notion à la reconnexion tant que ce n'est pas vérifié.
    name: "#354 : une reconnexion Notion révoque de nouveau l'ancien jeton, sans que ce soit vérifié",
    group: "reconnexion",
    file: CHECK,
    from: '    case "unverified":\n      return { revoke: false, why: "reach_unverified" };',
    to: '    case "unverified":\n      return { revoke: true };',
    suites: [ROUTE_SUITE, RECONNECT_SUITE],
  },
  {
    name: "#354 : reconnecter Docs coupe Fichiers, connecté depuis la session de l'ancien jeton",
    group: "reconnexion",
    file: CHECK,
    from: '        if (session === before) return { revoke: false, why: "shared_session" };\n',
    to: "",
    suites: [ROUTE_SUITE, RECONNECT_SUITE],
  },
  {
    name: "#354 : un jeton de Fichiers qui ne se lit pas laisse révoquer l'ancien jeton Docs",
    group: "reconnexion",
    file: CHECK,
    from: '        if (session === null) return { revoke: false, why: "session_unknown" };\n',
    to: "        if (session === null) continue;\n",
    suites: [ROUTE_SUITE, RECONNECT_SUITE],
  },
  {
    name: "#354 : la reconnexion ne lit pas les autres connexions de la personne",
    group: "reconnexion",
    file: STORE,
    from: "              sessionSiblingsOf(input.serverId),\n",
    to: "              [],\n",
    suites: [RECONNECT_SUITE],
  },
  {
    name: "#354 : le nouveau jeton est révoqué à la place de l'ancien",
    group: "reconnexion",
    file: STORE,
    // #364 : le rangement porte aussi son identifiant (`settlement`).
    from: "            refreshToken: previousRefreshToken,\n            settlement,",
    to: "            refreshToken: input.refreshToken,\n            settlement,",
    suites: [RECONNECT_SUITE],
  },
  {
    name: "#354 : l'ancien jeton n'est pas relu dans le coffre",
    group: "reconnexion",
    file: CONTEXT,
    // #357 (PR 361) : l'enveloppe voyage avec la ligne d'où elle a été lue, sa place.
    from: "            ? { id: live.id, envelope: previous.encryptedValue }\n            : null,",
    to: "            ? null\n            : null,",
    suites: [RECONNECT_SUITE],
  },
  {
    name: "#354 : un ancien jeton laissé valable n'est pas inscrit au registre",
    group: "reconnexion",
    file: STORE,
    from: "      if (fate && replacedGrantLeftLive(fate)) return { replacedGrant: fate };\n",
    to: "",
    suites: [RECONNECT_SUITE],
  },
  {
    name: "#354 : une révocation refusée de l'ancien jeton n'est pas inscrite",
    group: "reconnexion",
    file: STORE,
    from: "        why = outcome.why;\n",
    to: "        return;\n",
    suites: [RECONNECT_SUITE],
  },
  {
    name: "#354 : le retour ne règle pas l'ancien jeton",
    group: "reconnexion",
    file: CALLBACK,
    from: "      if (replacedGrant)\n        settleReplacedGrant(store, {",
    to: "      if (replacedGrant && false)\n        settleReplacedGrant(store, {",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#354 : le retour attend la révocation de l'ancien jeton pour rediriger la personne",
    group: "reconnexion",
    file: CALLBACK,
    from: "      if (replacedGrant)\n        settleReplacedGrant(store, {",
    to: "      if (replacedGrant)\n        await store.settleReplacedGrant({",
    suites: [ROUTE_SUITE],
  },
  {
    name: "#354 : un ancien jeton resté valable est dit « Autorisé »",
    group: "app",
    file: OUTCOME,
    from: '  "mcp.replaced_grant_left_live",\n',
    to: "",
    suites: [OUTCOME_SUITE],
  },
  // #354, arbitrage du pilote : « Sans suite » ne montre que ce qu'un administrateur peut traiter.
  {
    name: "#354 : un ancien jeton laissé en place par construction va dans « Sans suite »",
    group: "sans suite",
    file: STORE,
    from: '        eventType: replacedGrantKeptOnPurpose(why)\n          ? "mcp.replaced_grant_kept"\n          : "mcp.replaced_grant_left_live",\n',
    to: '        eventType: "mcp.replaced_grant_left_live",\n',
    suites: [RECONNECT_SUITE],
  },
  {
    name: "#354 : une révocation refusée de l'ancien jeton sort de « Sans suite »",
    group: "sans suite",
    file: CHECK,
    from: '    why === "shared_session" ||\n',
    to: "    true ||\n",
    suites: [ROUTE_SUITE, RECONNECT_SUITE],
  },
  {
    name: "#354 : la vue « Sans suite » montre un ancien jeton laissé en place par construction",
    group: "app",
    file: OUTCOME,
    from: '  "mcp.replaced_grant_left_live",\n',
    to: '  "mcp.replaced_grant_left_live",\n  "mcp.replaced_grant_kept",\n',
    suites: [OUTCOME_SUITE, RECONNECT_SUITE],
  },
  {
    name: "#354 : un ancien jeton laissé en place par construction est dit « Autorisé »",
    group: "app",
    file: CELLS,
    from: '  "mcp.replaced_grant_kept": t(\n    "Laissé en place (voulu)",\n    "Left in place on purpose",\n  ),\n',
    to: "",
    suites: [OUTCOME_SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });

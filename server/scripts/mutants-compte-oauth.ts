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
 * #75 : la personne qui se déconnecte elle-même, son seul compte, révoqué chez le fournisseur quand
 * il le permet, effacé du coffre quoi qu'il réponde, et inscrit au registre avec elle pour auteur.
 * #464 : un registre qui échoue ne défait pas la déconnexion ; la révocation sous le verrou du
 * rafraîchissement ; la révocation par un administrateur dans Identifiants, d'abord chez le
 * fournisseur ; la déconnexion depuis la page d'administration du connecteur.
 * #522 : un registre qui échoue n'arrête plus un retrait, et la réponse le compte ; la révocation
 * générique dite faite quand son registre échoue ; l'autre connecteur de La Suite éprouvé après la
 * révocation par un administrateur ; le `held: false` du retrait d'un connecteur ; les noms de la
 * page Identifiants. Revue de la PR 541 : une panne du coffre n'est pas un registre manqué ;
 * l'adresse de l'administrateur hors du journal du serveur ; l'élision devant le nom de la personne.
 * #559 : le nombre que le registre a manqué part avec l'échec d'une autre partie du retrait d'une
 * personne, jusqu'à la réponse et à la page Personnes ; le journal du serveur sans la requête.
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
const DISCONNECT_SUITE =
  "server/tests/deconnexion-personne.integration.test.ts";
const DISCONNECT_APP_SUITE = "app/tests/deconnexion-compte.test.tsx";
const SUITES_SUITE = "server/tests/deconnexion-suites.integration.test.ts";
const RETRAIT_SUITE = "server/tests/retrait-sous-verrou.integration.test.ts";
const IDENTIFIANTS_APP_SUITE = "app/tests/identifiants-revoquer.test.tsx";
const PEOPLE_ROUTES_SUITE = "server/tests/people-routes.test.ts";
const OFFBOARDING_SUITE =
  "server/tests/offboarding-retirement.integration.test.ts";
const IDENTITY_RETIRE_SUITE =
  "server/tests/identity-retire.integration.test.ts";
const PEOPLE_APP_SUITE = "app/tests/personnes-retrait-registre.test.tsx";
const PLUGIN_PAGE_APP_SUITE = "app/tests/personal-app-page.test.tsx";
const RETIRE_FAILED_SUITE = "server/tests/retrait-comptes-non-inscrits.test.ts";

const NEEDS_DATABASE = new Set([
  STORE_SUITE,
  REMOVAL_SUITE,
  RECONNECT_SUITE,
  DISCONNECT_SUITE,
  SUITES_SUITE,
  RETRAIT_SUITE,
  OFFBOARDING_SUITE,
  IDENTITY_RETIRE_SUITE,
]);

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
const ROUTES = "server/src/plugins/route-groups/connections.ts";
const LISTING = "server/src/plugins/route-groups/servers.ts";
const WORDS = "app/src/lib/plugins/disconnect-words.ts";
const DIALOG = "app/src/components/plugins/disconnect-own-account.tsx";
const PLUGIN_PAGE = "app/src/components/manage/plugin-page.tsx";
const APP = "server/src/app.ts";
const FILTERS = "shared/audit-filters.ts";
const CREDENTIALS_PAGE = "app/src/components/manage/credentials-page.tsx";
const REVOKE_WORDS = "app/src/lib/credentials/revoke-words.ts";
const SERVER_WORDS = "app/src/lib/i18n/server-words.ts";
const RECORD_HELD =
  "server/src/plugins/plugin-store/record-without-stopping.ts";
const PEOPLE_STORE = "server/src/people/store.ts";
const RETIRE = "server/src/identity/retire.ts";
const VAULT = "server/src/credentials.ts";
const PEOPLE_PAGE = "app/src/routes/_authed/admin/people.tsx";
const PEOPLE_MUTATIONS = "app/src/lib/people/mutations.ts";
const PLUGIN_MUTATIONS = "app/src/lib/plugins/mutations.ts";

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
    from: "      const client = tokenOnly\n        ? null\n",
    to: "      const client = false\n        ? null\n",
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
    // #494 : qui lit ce que la révocation sous le verrou a rendu (`outcome.revocation`).
    from: "          revocation: outcome.revocation,\n        });\n",
    to: '          revocation: outcome.revocation,\n        });\n        if (revocation?.revocationFailure) throw new Error("révocation refusée");\n',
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
  // #75 : la personne qui se déconnecte elle-même d'un connecteur OAuth personnel.
  {
    name: "#75 : la route prend dans la requête la personne dont elle retire le compte",
    group: "déconnexion",
    file: ROUTES,
    from: "        serverId,\n        userId: context.var.actor.id,\n      });",
    to: '        serverId,\n        userId: context.req.query("userId") ?? context.var.actor.id,\n      });',
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : le coffre est lu pour toutes les personnes du connecteur",
    group: "déconnexion",
    file: STORE,
    from: "            eq(credentialRows.provider, input.serverId),\n            eq(credentialRows.keyId, input.userId),\n            isNull(credentialRows.revokedAt),\n          ),\n        )\n        // Toujours le même ordre",
    to: "            eq(credentialRows.provider, input.serverId),\n            isNull(credentialRows.revokedAt),\n          ),\n        )\n        // Toujours le même ordre",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : la connexion effacée est celle de toutes les personnes du connecteur",
    group: "déconnexion",
    file: STORE,
    from: "              and(\n                eq(mcpUserCredentials.userId, input.userId),\n                eq(mcpUserCredentials.serverId, input.serverId),\n              ),\n            )\n            .returning({ credentialId: mcpUserCredentials.credentialId });\n          return { held,",
    to: "              and(\n                eq(mcpUserCredentials.serverId, input.serverId),\n              ),\n            )\n            .returning({ credentialId: mcpUserCredentials.credentialId });\n          return { held,",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : la connexion effacée est chacune de celles de la personne",
    group: "déconnexion",
    file: STORE,
    from: "              and(\n                eq(mcpUserCredentials.userId, input.userId),\n                eq(mcpUserCredentials.serverId, input.serverId),\n              ),\n            )\n            .returning({ credentialId: mcpUserCredentials.credentialId });\n          return { held,",
    to: "              and(\n                eq(mcpUserCredentials.userId, input.userId),\n              ),\n            )\n            .returning({ credentialId: mcpUserCredentials.credentialId });\n          return { held,",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : une révocation qui échoue empêche la déconnexion",
    group: "déconnexion",
    file: STORE,
    from: "            if (outcome.held)\n              held.push({ id: credential.id, revocation: outcome.revocation });\n",
    to: '            if (outcome.held && outcome.revocation?.vendorRevocationRequested === false)\n              throw new Error("révocation non aboutie");\n            if (outcome.held)\n              held.push({ id: credential.id, revocation: outcome.revocation });\n',
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : le coffre est révoqué avant le verrou, et plus rien n'est demandé au fournisseur",
    group: "déconnexion",
    file: STORE,
    from: "      // 2. Chaque jeton sous le verrou de sa ligne, puis la ligne qui le désigne, ensemble.\n",
    to: "      for (const credential of live) await credentials.revoke(credential.id);\n",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : Notion n'est pas révoqué à la déconnexion, comme à la reconnexion",
    group: "déconnexion",
    file: STORE,
    from: "      const plan =\n        live.length > 0\n          ? await vendorRevocationPlan({ serverId: input.serverId })\n",
    to: '      const plan =\n        live.length > 0 && input.serverId !== "notion"\n          ? await vendorRevocationPlan({ serverId: input.serverId })\n',
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : une connexion qui ne désigne plus qu'un jeton révoqué n'est pas inscrite",
    group: "déconnexion",
    file: STORE,
    from: "      if (held.length === 0 && pointerDeleted)\n        rows.push({",
    to: "      if (held.length === 0 && pointerDeleted && rows.length > 0)\n        rows.push({",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : le registre n'a pas la personne pour auteur",
    group: "déconnexion",
    file: STORE,
    from: '            eventType: "mcp.account_disconnected",\n            targetType: "mcp_server",\n            targetId: input.serverId,\n            actorUserId: input.userId,\n',
    to: '            eventType: "mcp.account_disconnected",\n            targetType: "mcp_server",\n            targetId: input.serverId,\n',
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : le registre dit un retrait par un administrateur",
    group: "déconnexion",
    file: STORE,
    from: '              reason: "self",\n              ...revocation,\n',
    to: '              reason: "person_removed",\n              ...revocation,\n',
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : un fournisseur sans point de révocation est inscrit comme un échec",
    group: "déconnexion",
    file: STORE,
    from: "          })) ?? { vendorRevocationRequested: false }),\n        });\n      }\n",
    to: '          })) ?? {\n            vendorRevocationRequested: false,\n            revocationFailure: "no_revocation_url",\n          }),\n        });\n      }\n',
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : l'appel de révocation n'est pas borné dans le temps",
    group: "déconnexion",
    file: MODEL,
    from: '      redirect: "manual",\n      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),\n',
    to: '      redirect: "manual",\n',
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : la route ne dit pas ce que le fournisseur révoque",
    group: "déconnexion",
    file: ROUTES,
    from: "        disconnect: disconnectRevocation(entry),\n",
    to: "        disconnect: null,\n",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : la liste des applications ne dit pas ce que la déconnexion révoque",
    group: "déconnexion",
    file: LISTING,
    from: "          ? { disconnect: disconnectRevocation(entry) }\n",
    to: "          ? {}\n",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : Docs et Fichiers ne disent pas la session SSO que la révocation retire",
    group: "déconnexion",
    file: CHECK,
    from: '      ? "revoked_session"\n      : "revoked";',
    to: '      ? "revoked"\n      : "revoked";',
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : Microsoft n'envoie pas la personne à « Mes applications »",
    group: "déconnexion",
    file: CHECK,
    from: '  return entry.auth.directory === "microsoft-entra"\n    ? "consent_page"',
    to: '  return false\n    ? "consent_page"',
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#75 : la page déconnecte sans demander confirmation",
    group: "déconnexion",
    file: DIALOG,
    from: "  const keepFocus = useRef<HTMLButtonElement>(null);\n",
    to: "  const keepFocus = useRef<HTMLButtonElement>(null);\n  if (open && disconnect.isIdle) disconnect.mutate(connector.key);\n",
    suites: [DISCONNECT_APP_SUITE],
  },
  {
    name: "#75 : la confirmation promet chez Microsoft une révocation qu'il n'offre pas",
    group: "déconnexion",
    file: WORDS,
    from: '    case "revoked":\n      return t(',
    to: '    case "revoked":\n    case "consent_page":\n      return t(',
    suites: [DISCONNECT_APP_SUITE],
  },
  {
    name: "#75 : une révocation non aboutie est dite faite",
    group: "déconnexion",
    file: WORDS,
    from: "  if (outcome.vendorRevocationRequested) {",
    to: "  if (outcome.vendorRevocationRequested || outcome.revocationFailure) {",
    suites: [DISCONNECT_APP_SUITE],
  },
  // #464 : les suites de la PR 455, relevées par sa revue.
  {
    name: "#464 : un registre qui échoue fait répondre « impossible » après la déconnexion",
    group: "suites de la déconnexion",
    file: STORE,
    from: '        } catch (error) {\n          console.error(\n            JSON.stringify({\n              type: "oauth-disconnect-not-recorded",',
    to: '        } catch (error) {\n          if (error) throw error;\n          console.error(\n            JSON.stringify({\n              type: "oauth-disconnect-not-recorded",',
    suites: [SUITES_SUITE],
  },
  {
    name: "#464 : un registre qui échoue n'est écrit nulle part",
    group: "suites de la déconnexion",
    file: STORE,
    from: '          console.error(\n            JSON.stringify({\n              type: "oauth-disconnect-not-recorded",',
    to: '          [].push(\n            JSON.stringify({\n              type: "oauth-disconnect-not-recorded",',
    suites: [SUITES_SUITE],
  },
  {
    name: "#464 : la déconnexion lit et révoque le jeton sans le verrou du rafraîchissement",
    group: "suites de la déconnexion",
    file: CONTEXT,
    from: '      .where(eq(credentialRows.id, input.credentialId))\n      .for("update");\n',
    to: "      .where(eq(credentialRows.id, input.credentialId));\n",
    suites: [SUITES_SUITE],
  },
  {
    name: "#464 : la révocation par un administrateur n'appelle pas le fournisseur",
    group: "suites de la déconnexion",
    file: APP,
    from: "        const personToken = await pluginStore?.revokePersonTokenAsAdmin({",
    to: "        const personToken = undefined && await pluginStore?.revokePersonTokenAsAdmin({",
    suites: [SUITES_SUITE],
  },
  {
    name: "#464 : le registre de la révocation par un administrateur tait la réponse du fournisseur",
    group: "suites de la déconnexion",
    file: STORE,
    // #494 : le registre est dans un `try`, un cran plus loin.
    from: "            owner: row.keyId,\n            ...revocation,\n",
    to: "            owner: row.keyId,\n",
    suites: [SUITES_SUITE],
  },
  {
    name: "#464 : l'accès d'une messagerie passe par la révocation des connecteurs OAuth",
    group: "suites de la déconnexion",
    file: STORE,
    /*
     * #494 : l'entrée du catalogue est lue avant, pour nommer le connecteur à la page Identifiants,
     * et la garde a deux clauses. Une messagerie (`messagerie`) est au catalogue sans être OAuth :
     * c'est la clause OAuth seule qui l'écarte, et c'est elle que ce mutant retire. Retirer aussi
     * `!entry` ne ferait que planter sur la clé hors catalogue (revue de la PR 513).
     */
    from: '        row.kind !== "mcp_user_token" ||\n        entry.auth.kind !== "user-oauth"\n',
    to: '        row.kind !== "mcp_user_token"\n',
    suites: [SUITES_SUITE],
  },
  {
    name: "#464 : une révocation par un administrateur que le fournisseur a refusée est dite « Autorisé »",
    group: "suites de la déconnexion",
    file: FILTERS,
    from: '      "credential.revoked:revocation_failed",\n      {\n        eventType: "credential.revoked",\n',
    to: '      "credential.revoked:revocation_failed",\n      {\n        eventType: "credential.revoked_elsewhere",\n',
    suites: [SUITES_SUITE],
  },
  {
    name: "#464 : la déconnexion qui suit une révocation au coffre ne dit pas pourquoi rien n'est parti",
    group: "suites de la déconnexion",
    file: STORE,
    from: '          vendorRevocationRequested: false,\n          revocationSkipped: "vault_revoked",\n',
    to: "          vendorRevocationRequested: false,\n",
    suites: [SUITES_SUITE, DISCONNECT_SUITE],
  },
  {
    name: "#464 : sur la page d'administration du connecteur, « Déconnecter » n'ouvre rien",
    group: "suites de la déconnexion",
    file: PLUGIN_PAGE,
    from: "                                setAskingDisconnect(true);\n",
    to: "",
    suites: [DISCONNECT_APP_SUITE],
  },
  {
    name: "#464 : la page d'administration ne dit pas ce que la déconnexion a fait",
    group: "suites de la déconnexion",
    file: PLUGIN_PAGE,
    from: "          onDisconnected={setDisconnectedSaid}\n",
    to: "          onDisconnected={() => {}}\n",
    suites: [DISCONNECT_APP_SUITE],
  },
  {
    name: "#464 : l'autre connecteur de La Suite n'est pas éprouvé après la révocation",
    group: "suites de la déconnexion",
    file: STORE,
    // #522 : l'épreuve dit maintenant qui a révoqué, pour la phrase du journal.
    from: '        ? await sessionSiblingsEndedWith({ ...input, revokedBy: "self" })\n        : [];\n',
    to: "        ? []\n        : [];\n",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#464 : l'autre connecteur de La Suite est éprouvé même quand la révocation a échoué",
    group: "suites de la déconnexion",
    file: STORE,
    from: "      const sessionSiblingsEnded = rows.some(\n        (revocation) => revocation.vendorRevocationRequested === true,\n",
    to: "      const sessionSiblingsEnded = rows.some(\n        (revocation) => revocation !== null,\n",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#464 : un connecteur de La Suite qui répond encore est dit tombé",
    group: "suites de la déconnexion",
    file: STORE,
    from: "        if (!(await credentials.isLive(held.credentialId))) ended.push(sibling);\n",
    to: "        ended.push(sibling);\n",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#464 : la route tait l'autre connecteur de La Suite tombé avec",
    group: "suites de la déconnexion",
    file: ROUTES,
    from: "        ...(outcome.sessionSiblingsEnded\n",
    to: "        ...(false && outcome.sessionSiblingsEnded\n",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#464 : la page tait l'autre connecteur de La Suite tombé avec",
    group: "suites de la déconnexion",
    file: WORDS,
    from: "  if (ended.length === 0) return said;\n",
    to: "  return said;\n",
    suites: [DISCONNECT_APP_SUITE],
  },
  {
    name: "#464 (revue de la PR 474) : un coffre illisible à l'épreuve de l'autre connecteur fait échouer une déconnexion déjà faite",
    group: "suites de la déconnexion",
    file: STORE,
    from: '      } catch (error) {\n        console.warn(\n          JSON.stringify({\n            type: "oauth-session-sibling-unchecked",\n',
    to: '      } catch (error) {\n        throw error;\n        console.warn(\n          JSON.stringify({\n            type: "oauth-session-sibling-unchecked",\n',
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#464 (revue de la PR 474) : l'épreuve qui n'a pas pu lire le coffre ne laisse rien au journal",
    group: "suites de la déconnexion",
    file: STORE,
    from: '        console.warn(\n          JSON.stringify({\n            type: "oauth-session-sibling-unchecked",\n',
    to: '        [].push(\n          JSON.stringify({\n            type: "oauth-session-sibling-unchecked",\n',
    suites: [DISCONNECT_SUITE],
  },
  // #494 : les suites de la PR 474. Ajoutés à la fin, pour ne pas renuméroter ceux d'avant.
  {
    name: "#494 : le retrait d'une personne ou du connecteur lit le jeton sans le verrou du rafraîchissement",
    group: "suites de la PR 474",
    file: CONTEXT,
    from: '      .where(eq(credentialRows.id, input.credentialId))\n      .for("update");\n',
    to: "      .where(eq(credentialRows.id, input.credentialId));\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#494 : le retrait d'une personne inscrit encore un jeton qu'une déconnexion vient de révoquer",
    group: "suites de la PR 474",
    file: STORE,
    from: "        if (!outcome.held) continue;\n",
    to: "",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#494 : un registre qui échoue fait répondre 500 à une révocation par un administrateur déjà faite",
    group: "suites de la PR 474",
    file: STORE,
    // #522 : le `catch` compte aussi l'échec pour la page (`notRecorded`), avant d'écrire au journal.
    from: "        notRecorded = true;\n        console.error(\n",
    to: "        throw error;\n        console.error(\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#494 : l'échec du registre d'une révocation par un administrateur n'est écrit nulle part",
    group: "suites de la PR 474",
    file: STORE,
    from: '        console.error(\n          JSON.stringify({\n            type: "oauth-admin-revoke-not-recorded",\n',
    to: '        [].push(\n          JSON.stringify({\n            type: "oauth-admin-revoke-not-recorded",\n',
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#494 : la route ne nomme pas le connecteur à la page Identifiants",
    group: "suites de la PR 474",
    file: APP,
    // #522 : la réponse porte aussi `alsoEnded` et `notRecorded` ; seuls le connecteur et son mot partent.
    from: "            vendorRevocation,\n            connector,\n            disconnect,\n            // Escouade (#522)",
    to: "            vendorRevocation,\n            // Escouade (#522)",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#494 : « Révoquer » sur la page Identifiants n'ouvre pas la confirmation",
    group: "suites de la PR 474",
    file: CREDENTIALS_PAGE,
    from: "                        setAskingOpen(true);\n",
    to: "",
    suites: [IDENTIFIANTS_APP_SUITE],
  },
  {
    name: "#494 : la page Identifiants tait ce que la révocation a fait",
    group: "suites de la PR 474",
    file: CREDENTIALS_PAGE,
    from: "        onRevoked={setRevokedSaid}\n",
    to: "        onRevoked={() => {}}\n",
    suites: [IDENTIFIANTS_APP_SUITE],
  },
  {
    name: "#494 : un fournisseur qui n'a pas confirmé la révocation est dit l'avoir faite",
    group: "suites de la PR 474",
    file: REVOKE_WORDS,
    from: "  if (vendorRevocation.revocationFailure) {\n",
    to: "  if (false) {\n",
    suites: [IDENTIFIANTS_APP_SUITE],
  },
  {
    name: "#494 : le refus d'un second clic sur « Révoquer » reste en anglais",
    group: "suites de la PR 474",
    file: SERVER_WORDS,
    from: '    "Cet identifiant n\'existe plus, ou il est déjà révoqué.",\n',
    to: '    "Credential was not found or already revoked",\n',
    suites: [IDENTIFIANTS_APP_SUITE],
  },
  {
    name: "#522 : un registre qui échoue arrête de nouveau le retrait",
    group: "suites de la PR 513",
    file: RECORD_HELD,
    from: "    return false;\n",
    to: "    throw error;\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#522 : le retrait d'une personne tait ce que le registre n'a pas inscrit",
    group: "suites de la PR 513",
    file: STORE,
    from: "      return { retired, ...(notRecorded > 0 ? { notRecorded } : {}) };\n",
    to: "      return { retired };\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#522 : le retrait d'un connecteur tait ce que le registre n'a pas inscrit",
    group: "suites de la PR 513",
    file: SERVERS,
    from: "      return notRecorded > 0 ? { notRecorded } : {};\n",
    to: "      return {};\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#522 : la route du retrait d'un connecteur tait ce que le registre n'a pas inscrit",
    group: "suites de la PR 513",
    file: LISTING,
    from: "    return context.json({ ok: true, ...(notRecorded ? { notRecorded } : {}) });\n",
    to: "    return context.json({ ok: true });\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#522 : la route des personnes tait ce que le registre n'a pas inscrit",
    group: "suites de la PR 513",
    file: APP,
    from: "      person: await peopleStore.find(userId),\n      ...(notRecorded ? { notRecorded } : {}),\n",
    to: "      person: await peopleStore.find(userId),\n",
    suites: [PEOPLE_ROUTES_SUITE, OFFBOARDING_SUITE],
  },
  {
    name: "#522 : le magasin des personnes perd ce que le registre n'a pas inscrit",
    group: "suites de la PR 513",
    file: PEOPLE_STORE,
    from: "      return retirement?.notRecorded\n",
    to: "      return false\n",
    suites: [OFFBOARDING_SUITE],
  },
  {
    name: "#522 : le retrait des comptes d'une personne perd ce que le registre n'a pas inscrit",
    group: "suites de la PR 513",
    file: RETIRE,
    from: "    notRecorded += plugins.notRecorded ?? 0;\n",
    to: "",
    suites: [IDENTITY_RETIRE_SUITE],
  },
  {
    name: "#522 : la révocation générique dont le registre échoue répond de nouveau 500",
    group: "suites de la PR 513",
    file: VAULT,
    from: "    return { id: credentialId, revokedAt, notRecorded: true };\n",
    to: "    throw error;\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#522 : la route de la révocation générique tait le registre en échec",
    group: "suites de la PR 513",
    file: APP,
    from: "          credential,\n          ...(notRecorded ? { notRecorded } : {}),\n",
    to: "          credential,\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#522 : la révocation du jeton d'une personne tait le registre en échec",
    group: "suites de la PR 513",
    file: STORE,
    from: "        ...(notRecorded ? { notRecorded: true as const } : {}),\n",
    to: "",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#522 : la révocation par un administrateur n'éprouve pas l'autre connecteur de La Suite",
    group: "suites de la PR 513",
    file: STORE,
    from: "        revocation.vendorRevocationRequested === true\n          ? await sessionSiblingsEndedWith({\n",
    to: "        false\n          ? await sessionSiblingsEndedWith({\n",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#522 : le registre de la révocation par un administrateur tait l'autre connecteur tombé",
    group: "suites de la PR 513",
    file: STORE,
    from: "            ...(sessionSiblingsEnded.length > 0\n              ? { sessionSiblingsEnded }\n              : {}),\n          },\n",
    to: "          },\n",
    suites: [DISCONNECT_SUITE],
  },
  {
    name: "#522 : la page Identifiants tait l'autre connecteur de La Suite tombé",
    group: "suites de la PR 513",
    file: REVOKE_WORDS,
    from: "    const ended = (outcome.alsoEnded ?? []).map((sibling) => sibling.title);\n",
    to: "    const ended: string[] = [];\n",
    suites: [IDENTIFIANTS_APP_SUITE],
  },
  {
    name: "#522 : la page Identifiants tait le registre en échec",
    group: "suites de la PR 513",
    file: REVOKE_WORDS,
    from: "  return outcome.notRecorded ?",
    to: "  return false ?",
    suites: [IDENTIFIANTS_APP_SUITE],
  },
  {
    name: "#522 : le retrait d'un connecteur présente de nouveau un jeton qu'une déconnexion vient de révoquer",
    group: "suites de la PR 513",
    file: SERVERS,
    from: "        if (!outcome.held) continue;\n",
    to: "",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#522 : la page Identifiants ne nomme plus le connecteur",
    group: "suites de la PR 513",
    file: CREDENTIALS_PAGE,
    from: "                      {credential.providerName ?? credential.provider}\n",
    to: "                      {credential.provider}\n",
    suites: [IDENTIFIANTS_APP_SUITE],
  },
  {
    name: "#522 : la page Identifiants ne nomme plus la personne",
    group: "suites de la PR 513",
    file: CREDENTIALS_PAGE,
    from: '                      {credential.ownerName ?? credential.keyId} ·{" "}\n',
    to: '                      {credential.keyId} ·{" "}\n',
    suites: [IDENTIFIANTS_APP_SUITE],
  },
  {
    name: "#522 : la confirmation ne nomme plus la personne",
    group: "suites de la PR 513",
    file: REVOKE_WORDS,
    from: "    const owner = credential.ownerName;\n",
    to: "    const owner = undefined as string | undefined;\n",
    suites: [IDENTIFIANTS_APP_SUITE],
  },
  {
    name: "#522 : la liste des identifiants ne nomme plus la personne",
    group: "suites de la PR 513",
    file: VAULT,
    from: "        ...(ownerName ? { ownerName } : {}),\n",
    to: "",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#522 : la liste des identifiants ne nomme plus le connecteur",
    group: "suites de la PR 513",
    file: VAULT,
    from: "        ...(providerName ? { providerName } : {}),\n",
    to: "",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#522 : le service des identifiants ne passe plus par les noms",
    group: "suites de la PR 513",
    file: VAULT,
    from: "      return names ? names(rows) : rows;\n",
    to: "      return rows;\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "#522 : la page Personnes tait le registre en échec d'un retrait",
    group: "suites de la PR 513",
    file: PEOPLE_PAGE,
    // #559 : le nombre se lit désormais par `notRecordedOf`, que le retrait ait réussi ou échoué.
    from: "        {accessNotRecorded ? (\n",
    to: "        {false ? (\n",
    suites: [PEOPLE_APP_SUITE],
  },
  {
    name: "#522 : la page Personnes ne lit plus que la personne de la réponse",
    group: "suites de la PR 513",
    file: PEOPLE_MUTATIONS,
    from: "      return body as PersonAccessChange;\n",
    to: "      return { person: (body as PersonAccessChange).person };\n",
    suites: [PEOPLE_APP_SUITE],
  },
  {
    name: "#522 : la page du connecteur tait le registre en échec de son retrait",
    group: "suites de la PR 513",
    file: PLUGIN_PAGE,
    from: "        setRemovalNotRecorded(stepsNotRecorded(removal.notRecorded));\n",
    to: "",
    suites: [PLUGIN_PAGE_APP_SUITE],
  },
  {
    name: "#522 : le retrait d'un connecteur jette la réponse du serveur",
    group: "suites de la PR 513",
    file: PLUGIN_MUTATIONS,
    from: "        ? { notRecorded: body.notRecorded }\n",
    to: "        ? {}\n",
    suites: [PLUGIN_PAGE_APP_SUITE],
  },
  // --- Revue de la PR 541 -------------------------------------------------------------------------
  {
    name: "PR 541 : le retrait d'une personne compte une panne du coffre comme un registre manqué",
    group: "revue de la PR 541",
    file: STORE,
    from: "          }),\n        );\n        // Révoqué entre la lecture et le verrou (la personne s'est déconnectée, un administrateur\n        // l'a révoqué) : comme un jeton déjà révoqué, rien à dire de plus.\n",
    to: "          }),\n        ).catch(() => null);\n        if (!outcome) {\n          notRecorded += 1;\n          continue;\n        }\n        // Révoqué entre la lecture et le verrou (la personne s'est déconnectée, un administrateur\n        // l'a révoqué) : comme un jeton déjà révoqué, rien à dire de plus.\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "PR 541 : le retrait d'un connecteur compte une panne du coffre sur un jeton comme un registre manqué",
    group: "revue de la PR 541",
    file: SERVERS,
    from: "          }),\n        );\n        // Révoqué entre la lecture et le verrou (la personne s'est déconnectée, un administrateur\n        // l'a révoqué) : ce retrait n'a plus rien à en dire.\n",
    to: "          }),\n        ).catch(() => null);\n        if (!outcome) {\n          notRecorded += 1;\n          continue;\n        }\n        // Révoqué entre la lecture et le verrou (la personne s'est déconnectée, un administrateur\n        // l'a révoqué) : ce retrait n'a plus rien à en dire.\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "PR 541 : le retrait d'un connecteur compte une panne du coffre sur son identifiant comme un registre manqué",
    group: "revue de la PR 541",
    file: SERVERS,
    from: "        await credentials.revoke(live.id);\n",
    to: "        await credentials.revoke(live.id).catch(() => {\n          notRecorded += 1;\n        });\n",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "PR 541 : le journal du retrait d'un connecteur écrit l'adresse de l'administrateur",
    group: "revue de la PR 541",
    file: SERVERS,
    from: '        leaveOut: ["actor"],\n',
    to: "",
    suites: [RETRAIT_SUITE],
  },
  {
    name: "PR 541 : la confirmation n'élide plus « de » devant le nom de la personne",
    group: "revue de la PR 541",
    file: REVOKE_WORDS,
    from: 'owner ? de(owner) : "d\'une personne"',
    to: 'owner ? "de " + owner : "d\'une personne"',
    suites: [IDENTIFIANTS_APP_SUITE],
  },
  // --- #559 : le nombre que le registre a manqué, quand une autre partie du retrait échoue --------
  {
    name: "#559 : le retrait des comptes d'une personne perd ce que le registre a manqué quand une autre partie échoue",
    group: "#559",
    file: RETIRE,
    from: "  if (notRecorded > 0)\n    throw new RetirementNotRecordedError(failure, notRecorded);\n",
    to: "",
    suites: [RETIRE_FAILED_SUITE, OFFBOARDING_SUITE],
  },
  {
    name: "#559 : le message de l'échec porte la requête et ses valeurs",
    group: "#559",
    file: RETIRE,
    from: "const messageOf = (error: unknown) => reasonWithoutStatement(error);\n",
    to: "const messageOf = (error: unknown) =>\n  error instanceof Error ? error.message : String(error);\n",
    suites: [RETIRE_FAILED_SUITE],
  },
  {
    name: "#559 : la route des personnes laisse l'échec du retrait sans code ni nombre",
    group: "#559",
    file: APP,
    from: "        const missed =\n          (error instanceof RetirementNotRecordedError\n            ? error.notRecorded\n            : 0) + ligneManquee;\n",
    to: "        if (error) throw error;\n        const missed =\n          (error instanceof RetirementNotRecordedError\n            ? error.notRecorded\n            : 0) + ligneManquee;\n",
    suites: [PEOPLE_ROUTES_SUITE, OFFBOARDING_SUITE],
  },
  {
    name: "#559 : la réponse d'un retrait en échec tait ce que le registre a manqué",
    group: "#559",
    file: APP,
    from: '            ...personError("people.retire_failed"),\n            ...(missed ? { notRecorded: missed } : {}),\n',
    to: '            ...personError("people.retire_failed"),\n',
    suites: [PEOPLE_ROUTES_SUITE, OFFBOARDING_SUITE],
  },
  {
    name: "#559 : le journal du serveur tait ce que le registre a manqué d'un retrait en échec",
    group: "#559",
    file: APP,
    from: "            error: reasonWithoutStatement(error),\n            ...(missed ? { notRecorded: missed } : {}),\n",
    to: "            error: reasonWithoutStatement(error),\n",
    suites: [PEOPLE_ROUTES_SUITE],
  },
  {
    name: "#559 : la page Personnes perd le nombre d'un retrait en échec",
    group: "#559",
    file: PEOPLE_MUTATIONS,
    from: "        throw new PersonAccessError(failure.message, notRecordedIn(said));\n",
    to: "        throw new PersonAccessError(failure.message);\n",
    suites: [PEOPLE_APP_SUITE],
  },
  {
    name: "#559 : la page Personnes ne lit plus le nombre dans l'échec",
    group: "#559",
    file: PEOPLE_MUTATIONS,
    from: "    (change.error instanceof PersonAccessError\n",
    to: "    (change.error instanceof TypeError\n",
    suites: [PEOPLE_APP_SUITE],
  },
  {
    name: "#559 : la page Personnes remplace la phrase du serveur par la sienne",
    group: "#559",
    file: PEOPLE_MUTATIONS,
    from: "        const failure = await failureOf(response, FALLBACK);\n",
    to: "        const failure = new Error(FALLBACK);\n",
    suites: [PEOPLE_APP_SUITE],
  },
];

await jouerLesMutants(MUTANTS, { needsDatabase: NEEDS_DATABASE });

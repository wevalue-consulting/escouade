import {
  IconApps,
  IconBrandGoogleDrive,
  IconBrandNotion,
  IconCheck,
  IconChevronRight,
  IconKey,
  IconLock,
  IconPlug,
  IconSearch,
} from "@tabler/icons-react";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, Link } from "@tanstack/react-router";
import * as React from "react";
import {
  PageEmpty,
  PageRows,
  PageSection,
  PageShell,
} from "@/components/layout/page-shell";
import { RowMark } from "@/components/layout/row-mark";
import {
  OpenSuiteLink,
  type SuiteApp,
  SuiteFirstConnection,
  suiteFirstVisit,
  suiteOrigin,
} from "@/components/plugins/suite-first-connection";
import { AppInitial, PluginLogo } from "@/components/plugins/plugin-logo";
import { providerIcon } from "@/components/settings/linked-accounts";
import {
  linkedNotice,
  visibleLinkedNotice,
} from "@/components/settings/linked-notice";
import { Button } from "@/components/ui/button";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useConnectApp } from "@/lib/connections/connect-app";
import { takeConversationTab } from "@/lib/connections/conversation-tab";
import {
  type ConnectionRow,
  connectionRows,
  personalAppsNeedingSetup,
  personalConnectionRows,
} from "@/lib/connections/rows";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { locale, plural, t } from "@/lib/i18n";
import {
  identityProvidersQueryOptions,
  linkedAccountsQueryOptions,
} from "@/lib/identity/queries";
import { keyedLookup } from "@/lib/lookup";
import { useManagePaths } from "@/lib/manage-paths";
import {
  appsWithoutAccount,
  brokeredAccountsListedOn,
  serversListedFor,
  sharedAccountsListedOn,
} from "@/lib/plugins/listed";
import { moreAppsRow } from "@/lib/plugins/provider-vocabulary";
import {
  connectionsQueryOptions,
  personalConnections,
  pluginsPageQueryOptions,
  pluginsProvider,
} from "@/lib/plugins/queries";
import { deProduit, PRODUCT } from "@/lib/product-name";
import { searchTextEntry } from "@/lib/search-text";

/**
 * The services a Bot reads as you.
 *
 * Yours, not the deployment's. An administrator decides which vendors this deployment may reach at
 * all; this is the other half of that decision, and it is one nobody can make for you — there is no
 * endpoint for an administrator to connect an account on somebody's behalf. A Bot calling one of
 * these runs on your own grant, so it sees exactly what you can see and nothing else.
 */
export const Route = createFileRoute("/_authed/_app/connections/")({
  component: RouteComponent,
  /*
   * `?connected=` is how the OAuth callback reports back, carrying a server key on success and
   * `failed` otherwise. `?linked=` is the same for the GitHub account-link callback: `github` on
   * success, `github-taken` when that GitHub account belongs to another OpenBot user, `failed`
   * otherwise (see linked-notice.ts). Each is the only channel available: the callback is a
   * redirect from another company's server, so there is no response body to read.
   *
   * The key is omitted rather than set to undefined. Present-but-undefined makes `search` a required
   * prop on every Link to this route, which is a lot of ripple for a parameter only the callback sets.
   *
   * EACH IS READ AS TEXT WHATEVER THE ROUTER PARSED IT INTO (`searchText`): the router JSON-parses
   * search values, so a server key or reason code that happens to be digits or JSON-shaped arrives
   * as a number or an object, and a `typeof` guard would quietly turn the callback's report into
   * no report at all.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { connected?: string; authorized?: string; linked?: string } => ({
    ...searchTextEntry("connected", search.connected),
    /*
     * A CHANNEL OF ITS OWN, BESIDE `?connected=` AND NEVER FOLDED INTO IT. That one is the Composio
     * OAuth callback's and carries a server key or `failed`; this one is the brokered per-action
     * verifier's and carries a reason code. Two senders answering different questions on one
     * parameter is how a notice comes to be drawn for the wrong thing.
     */
    ...searchTextEntry("authorized", search.authorized),
    ...searchTextEntry("linked", search.linked),
  }),
});

/**
 * WHAT THE VERIFIER REFUSED, IN WORDS — AND THE WORDS LIVE HERE AND NOWHERE ELSE.
 *
 * THE SENTENCE NEVER TRAVELS IN THE URL. A message rendered from a query string is a message
 * anybody can author on this deployment's own origin: a link could be sent around carrying whatever
 * sentence its author liked, shown in this page's own voice under this deployment's own address.
 * What travels is an opaque code the server chose from a closed set, and this map is the only place
 * it becomes something a person reads — which is also what keeps one sentence from being maintained
 * in two places that drift apart.
 *
 * AN UNRECOGNISED CODE DRAWS NOTHING, deliberately. A code this build does not know is either
 * somebody probing the parameter or a deployment mid-upgrade, and a generic "something went wrong"
 * for both would be a sentence that tells a person nothing and an invitation to keep trying.
 *
 * A MAP, NOT AN OBJECT, BECAUSE THE KEY COMES OUT OF A URL. An object literal inherits from
 * `Object.prototype`, so an object lookup answers `toString`, `constructor` and `__proto__` with
 * members nobody put here — none of them nullish, so no `?? null` turns them back into "draws
 * nothing", and `Record<string, string>` says they cannot happen so the compiler never asks. What
 * reached the page was a function (an alert with nothing in it) or, for `__proto__`, an object,
 * which React refuses to draw: "Objects are not valid as a React child" took the whole Connected
 * accounts screen down for whoever opened the link. A `Map` holds only what was put in it, so the
 * unrecognised code and the borrowed member are once again the same case, by construction rather
 * than by a list of names to keep out.
 */
export const AUTHORIZATION_NOTICES: ReadonlyMap<string, string> = new Map([
  [
    "no-broker",
    t(
      "La connexion des applications n'est pas encore configurée : rien n'a été enregistré. Demandez à l'administrateur de la configurer.",
      "Connecting apps isn't set up yet, so nothing was recorded. Ask an admin to set it up.",
    ),
  ],
  [
    "not-supported",
    t(
      "Ici, une application se connecte une seule fois, avec Connecter sur sa page. Elle ne s'autorise pas action par action.",
      "Apps here connect once, with Connect on the app's page. They aren't authorized one action at a time.",
    ),
  ],
  [
    "missing-handle",
    t(
      "Ce lien n'indique pas quelle autorisation il termine : rien n'a été fait. Recommencez depuis la page de l'application.",
      "That link doesn't say which authorization it finishes, so nothing was done. Start again from the app's page.",
    ),
  ],
  [
    "no-attempt",
    t(
      "Aucune autorisation n'est en cours pour vous. Elle a peut-être expiré, ou commencé dans une autre session. Recommencez depuis la page de l'application.",
      "There's no authorization in progress for you to finish. It may have expired, or started in another session. Start again from the app's page.",
    ),
  ],
  [
    "vendor-unavailable",
    t(
      `L'application n'a pas répondu quand ${PRODUCT} a voulu terminer cette autorisation : rien n'a été enregistré. Réessayez le lien dans un instant.`,
      `The app didn't answer when ${PRODUCT} tried to finish that authorization, so nothing was recorded. Try the link again in a moment.`,
    ),
  ],
  [
    "not-your-authorization",
    t(
      "Ce lien ne correspond pas à l'autorisation que vous avez en cours : rien n'a été enregistré. Terminez-la dans l'onglet où vous l'avez commencée, ou recommencez depuis la page de l'application.",
      "That link doesn't match the authorization you have in progress, so nothing was recorded. Finish it in the tab you started it in, or start again from the app's page.",
    ),
  ],
  [
    "not-finished",
    t(
      "Cette autorisation n'est pas encore terminée : rien n'a été enregistré. Terminez-la dans l'application, puis rouvrez le lien.",
      "That authorization hasn't finished yet, so nothing was recorded. Finish it at the app, then open the link again.",
    ),
  ],
  [
    "authorization-failed",
    t(
      "L'application n'a pas terminé cette autorisation : rien n'a été enregistré. Recommencez depuis la page de l'application.",
      "The app didn't complete that authorization, so nothing was recorded. Start again from the app's page.",
    ),
  ],
  [
    "context-changed",
    t(
      "Le compte de cette application a changé pendant l'autorisation : rien n'a été enregistré. L'accès donné à l'ancien compte a été retiré. Recommencez depuis la page de l'application.",
      "That app's account changed while the authorization was open, so nothing was recorded. Access given to the old account was removed. Start again from the app's page.",
    ),
  ],
  [
    "name-changed",
    t(
      `Cette autorisation a commencé avant une mise à jour qui a changé la façon dont ${PRODUCT} vous connecte à l'application : rien n'a été enregistré. Appuyez sur Connecter sur la page de l'application pour recommencer.`,
      `That authorization was started before an update changed how ${PRODUCT} signs you in to the app, so nothing was recorded. Press Connect on the app's page to start again.`,
    ),
  ],
  [
    "not-permitted",
    t(
      "Vous ne pouvez plus connecter le compte de cette application : rien n'a été enregistré. Votre accès ou la configuration de l'application a changé pendant l'autorisation. Demandez à l'administrateur si vous pensiez pouvoir la terminer.",
      "You can't connect that app's account anymore, so nothing was recorded. Your access or the app's setup changed while the authorization was open. Ask an admin if you expected to finish it.",
    ),
  ],
  [
    "cancelled",
    t(
      "Cette autorisation a été annulée pendant qu'elle se terminait : rien n'a été enregistré. L'accès qu'elle donnait a été retiré.",
      "That authorization was cancelled while it was being finished, so nothing was recorded. The access it gave was removed.",
    ),
  ],
  [
    "cancelled-left-live",
    t(
      "Cette autorisation a été annulée pendant qu'elle se terminait : rien n'a été enregistré. L'accès qu'elle donnait n'a pas pu être retiré, l'application peut donc encore permettre l'action annulée. Pour le retirer, déconnectez l'application depuis sa page, puis reconnectez-la en n'autorisant que ce que vous voulez.",
      "That authorization was cancelled while it was being finished, so nothing was recorded. The access it gave couldn't be removed, so the app may still allow the action you cancelled. To remove it, disconnect the app from its page, then connect again and authorize only what you want.",
    ),
  ],
  [
    "not-recorded",
    t(
      "Impossible d'enregistrer cette autorisation : rien n'a été sauvegardé. Recommencez depuis la page de l'application, ou prévenez l'administrateur si cela se reproduit.",
      "Couldn't record that authorization, so nothing was saved. Start again from the app's page, or ask an admin if it keeps happening.",
    ),
  ],
]);

/**
 * The personal edition's words for the codes whose team sentence sends somebody to an admin. It has
 * one person and no admin: they set connecting apps up themselves (Settings, Setup), and nobody else
 * changes what they can reach. Every other code reads the same in both editions.
 */
export const PERSONAL_AUTHORIZATION_NOTICES: ReadonlyMap<string, string> =
  new Map([
    [
      "no-broker",
      t(
        "La connexion des applications n'est pas encore configurée : rien n'a été enregistré. Configurez-la dans Paramètres, rubrique Configuration.",
        "Connecting apps isn't set up yet, so nothing was recorded. Set it up in Settings under Setup.",
      ),
    ],
    [
      "not-permitted",
      t(
        "Vous ne pouvez plus connecter le compte de cette application : rien n'a été enregistré. La configuration de l'application a changé pendant l'autorisation. Recommencez depuis la page de l'application.",
        "You can't connect that app's account anymore, so nothing was recorded. The app's setup changed while the authorization was open. Start again from the app's page.",
      ),
    ],
    [
      "not-recorded",
      t(
        `Impossible d'enregistrer cette autorisation : rien n'a été sauvegardé. Recommencez depuis la page de l'application, ou consultez les journaux ${deProduit()} si cela se reproduit.`,
        `Couldn't record that authorization, so nothing was saved. Start again from the app's page, or check ${PRODUCT}'s logs if it keeps happening.`,
      ),
    ],
  ]);

/** The sentence for a code the verifier sent back, or null for one this build does not know. */
export function authorizationNoticeFor(
  authorized: string | undefined,
  edition: "team" | "personal" = "team",
): string | null {
  if (!authorized) return null;
  const team = keyedLookup(AUTHORIZATION_NOTICES, authorized) ?? null;
  if (team === null || edition !== "personal") return team;
  return keyedLookup(PERSONAL_AUTHORIZATION_NOTICES, authorized) ?? team;
}

/**
 * Escouade (#74, #313) : le fournisseur a rendu un compte qui n'est pas à l'adresse de la personne
 * (`account-check.ts` côté serveur). Le code nomme le fournisseur chez qui vit ce compte, parce que
 * c'est là qu'il faut agir : Google, Notion, ou le fournisseur d'identité de l'administration pour
 * Docs et Fichiers. `other-account` seul ne nomme personne. La phrase donne les deux causes : une
 * autre personne restée connectée chez ce fournisseur dans ce navigateur, ou son propre compte ouvert
 * à une autre adresse (un alias, un compte personnel), que la comparaison refuse aussi.
 *
 * Comme {@link AUTHORIZATION_NOTICES} : une liste fermée de codes, lue par `keyedLookup` ; un code
 * inconnu ne dessine rien, et jamais un mot de l'adresse n'est affiché. Chaque phrase est écrite au
 * moment où la page la dessine, dans la langue de l'interface à ce moment ({@link
 * otherAccountNoticeFor}).
 */
const OTHER_ACCOUNT_NOTICES: ReadonlyMap<string, () => string> = new Map([
  [
    "other-account-google",
    () =>
      t(
        `Ce compte Google n'est pas à votre adresse dans ${PRODUCT} : rien n'a été enregistré. Soit une autre personne est restée connectée à Google dans ce navigateur : déconnectez son compte chez Google, puis connectez de nouveau l'application. Soit c'est votre compte Google, mais à une autre adresse (un compte personnel, ou un compte dont votre adresse n'est qu'un alias) : connectez le compte Google qui porte votre adresse dans ${PRODUCT}, ou demandez à l'administrateur.`,
        `That Google account isn't at your ${PRODUCT} address, so nothing was saved. Either someone else is still signed in to Google in this browser: sign their account out at Google, then connect the app again. Or it's your own Google account under another address (a personal account, or one your address is only an alias of): connect the Google account at your ${PRODUCT} address, or ask an admin.`,
      ),
  ],
  [
    "other-account-notion",
    () =>
      t(
        `Ce compte Notion n'est pas à votre adresse dans ${PRODUCT} : rien n'a été enregistré. Soit une autre personne est restée connectée à Notion dans ce navigateur : déconnectez son compte chez Notion, puis connectez de nouveau l'application. Soit c'est votre compte Notion, mais à une autre adresse (un compte personnel, par exemple) : connectez le compte Notion qui porte votre adresse dans ${PRODUCT}, ou demandez à l'administrateur.`,
        `That Notion account isn't at your ${PRODUCT} address, so nothing was saved. Either someone else is still signed in to Notion in this browser: sign their account out at Notion, then connect the app again. Or it's your own Notion account under another address (a personal account, for instance): connect the Notion account at your ${PRODUCT} address, or ask an admin.`,
      ),
  ],
  [
    "other-account-identity-provider",
    () =>
      t(
        `Le compte rendu par votre fournisseur d'identité n'est pas à votre adresse dans ${PRODUCT} : rien n'a été enregistré. Soit une autre personne est restée connectée à ce fournisseur (ProConnect, par exemple) dans ce navigateur : déconnectez son compte, puis connectez de nouveau l'application. Soit c'est votre compte, mais à une autre adresse : demandez à l'administrateur.`,
        `The account your identity provider returned isn't at your ${PRODUCT} address, so nothing was saved. Either someone else is still signed in to that provider (ProConnect, for instance) in this browser: sign their account out, then connect the app again. Or it's your own account under another address: ask an admin.`,
      ),
  ],
  [
    "other-account",
    () =>
      t(
        `Ce compte n'est pas à votre adresse dans ${PRODUCT} : rien n'a été enregistré. Soit une autre personne est restée connectée chez le fournisseur de l'application dans ce navigateur : déconnectez son compte, puis connectez de nouveau l'application. Soit c'est votre compte, mais à une autre adresse (un alias, un compte personnel) : connectez celui qui porte votre adresse dans ${PRODUCT}, ou demandez à l'administrateur.`,
        `That account isn't at your ${PRODUCT} address, so nothing was saved. Either someone else is still signed in at the app's provider in this browser: sign their account out, then connect the app again. Or it's your own account under another address (an alias, a personal account): connect the one at your ${PRODUCT} address, or ask an admin.`,
      ),
  ],
]);

/** La phrase pour un code de compte refusé que le retour a envoyé, ou null pour un code inconnu. */
export function otherAccountNoticeFor(
  outcome: string | undefined,
): string | null {
  if (!outcome) return null;
  return keyedLookup(OTHER_ACCOUNT_NOTICES, outcome)?.() ?? null;
}

/**
 * Escouade (#1415, #1431) : le retour d'un consentement que le fournisseur a refusé parce qu'il ne
 * connaît pas encore la personne (Docs ou Fichiers, avant sa première visite ; `firstVisitUrlFor`
 * côté serveur). Comme {@link OTHER_ACCOUNT_NOTICES} : une liste fermée de codes, lue par
 * `keyedLookup` ; un code inconnu ne dessine rien.
 */
const FIRST_VISIT_APPS: ReadonlyMap<string, FirstVisitApp> = new Map([
  ["first-visit-lasuite-docs", "lasuite-docs"],
  ["first-visit-lasuite-drive", "lasuite-drive"],
]);

/** Les applications dont le retour sait dire qu'elles ne connaissent pas encore la personne. */
type FirstVisitApp = SuiteApp;

/** L'application à ouvrir une première fois, pour un code que le retour a envoyé, ou null. */
export function firstVisitAppFor(
  outcome: string | undefined,
): FirstVisitApp | null {
  if (!outcome) return null;
  return keyedLookup(FIRST_VISIT_APPS, outcome) ?? null;
}

/** La phrase du retour de Docs ou de Fichiers, écrite au moment où la page la dessine. */
export function firstVisitNotice(app: FirstVisitApp): string {
  return app === "lasuite-docs"
    ? t(
        `Docs n'a pas reconnu votre compte : rien n'a été enregistré. Si vous n'avez jamais utilisé Docs, ouvrez-le une fois avec votre compte de travail, puis revenez dans ${PRODUCT} et connectez de nouveau Docs. Si le message revient, prévenez l'administrateur.`,
        `Docs didn't recognize your account, so nothing was saved. If you haven't used Docs before, open it once with your work account, then return to ${PRODUCT} and connect Docs again. If this keeps happening, ask an admin.`,
      )
    : t(
        `Fichiers n'a pas reconnu votre compte : rien n'a été enregistré. Si vous n'avez jamais utilisé Fichiers, ouvrez-le une fois avec votre compte de travail, puis revenez dans ${PRODUCT} et connectez de nouveau Fichiers. Si le message revient, prévenez l'administrateur.`,
        `Drive didn't recognize your account, so nothing was saved. If you haven't used Drive before, open it once with your work account, then return to ${PRODUCT} and connect Drive again. If this keeps happening, ask an admin.`,
      );
}

/** The same marks the admin connector list uses: these are the same vendors seen from your side. */
const MARKS: ReadonlyMap<
  string,
  React.ComponentType<{ className?: string }>
> = new Map([
  ["google-drive", IconBrandGoogleDrive],
  ["notion", IconBrandNotion],
]);

/* A Map for the same reason the notices above are one: a lookup answers with what was put in it and
 * nothing a plain object would have inherited, so a catalogue key called `toString` draws the
 * fallback mark rather than handing React `Object.prototype.toString` to render as a component.
 * The read goes through `keyedLookup` so the rule has one home rather than one comment per page;
 * see `app/src/lib/lookup.ts`. A missing key draws the app's initial, in `ConnectionMark`. */
const markFor = (key: string) => keyedLookup(MARKS, key);

/**
 * Escouade (#2077) : ce que dit la page des applications activées sans compte à connecter ici. Elle ne
 * promet pas qu'elles sont prêtes : l'accès de la personne à la messagerie est posé à part, et un collègue
 * IA n'utilise que celles qu'on lui a données.
 */
function withoutAccountNotice(titles: string[]): string | null {
  if (titles.length === 0) return null;
  const list = new Intl.ListFormat(locale(), { type: "conjunction" }).format(
    titles,
  );
  return titles.length === 1
    ? t(
        `Application activée, sans compte à connecter ici : ${list}. La page de chaque collègue IA dit s'il peut l'utiliser.`,
        `Turned on, with no account to connect here: ${list}. Each Bot's page says whether it can use it.`,
      )
    : t(
        `Applications activées, sans compte à connecter ici : ${list}. La page de chaque collègue IA dit lesquelles il peut utiliser.`,
        `Turned on, with no account to connect here: ${list}. Each Bot's page says which ones it can use.`,
      );
}

function RouteComponent() {
  const { connected: outcome, authorized, linked } = Route.useSearch();
  // #1046 : un refus arrive sur la liste. Une visite ultérieure de la fiche
  // depuis cette liste ne doit pas proposer de fermer l'onglet.
  React.useEffect(() => {
    takeConversationTab();
  }, []);
  /*
   * ALL THREE READ ONCE HERE, AND ALL THREE DROPPED FROM THE URL BELOW — not just `?linked=`.
   *
   * Every parameter this screen accepts is a report of something that has already happened: the
   * Composio callback's `?connected=`, the brokered verifier's `?authorized=` and the GitHub
   * account-link callback's `?linked=`. A report is news exactly once. Left in the address bar it
   * is read again on every reload and on every back-navigation, so a failure that is minutes old
   * is redrawn as though it had just happened — somebody is told again that their account could
   * not be connected, or that there is no authorization in progress, about an attempt they have
   * since finished successfully. Only `?linked=` was ever cleaned, which is how the other two came
   * to replay.
   *
   * THE SNAPSHOT IS WHAT THE PAGE DRAWS FROM, and it is why the strip can be unconditional. Read
   * live off the search, the notice would vanish the instant the parameter did; held here, the
   * sentence outlives the URL it arrived in. That is what `?linked=` was already doing, and the
   * other two now do it for the same reason rather than by accident.
   */
  /*
   * The verifier's CODE is what is held, not its sentence: the sentence depends on the edition, and
   * the edition may not have been read yet on the first render.
   */
  const [arrival] = React.useState(() => ({
    outcome,
    authorized,
    linked: linkedNotice(linked),
  }));
  /* The same cached list the Linked accounts section reads, so a Disconnect there retracts a success here. */
  const links = useQuery(linkedAccountsQueryOptions());
  const providers = useQuery(identityProvidersQueryOptions());
  const notice = visibleLinkedNotice(arrival.linked, links.data);
  const navigate = Route.useNavigate();
  /*
   * ONE NAVIGATE FOR ALL THREE, never one per parameter. `search` replaces the whole object, so two
   * effects each dropping their own key race: whichever lands second rebuilds from a snapshot taken
   * before the first, and puts the key the first had just removed back.
   */
  React.useEffect(() => {
    if (
      outcome === undefined &&
      authorized === undefined &&
      linked === undefined
    ) {
      return;
    }
    navigate({
      search: ({ connected: _c, authorized: _a, linked: _l, ...rest }) => rest,
      replace: true,
    });
  }, [outcome, authorized, linked, navigate]);
  const [search, setSearch] = React.useState("");
  const plugins = useQuery(pluginsPageQueryOptions());
  const connections = useQuery(connectionsQueryOptions());

  /*
   * ONLY THE PERSON'S OWN. A Shared app's row is the deployment's, not this person's, and the
   * "Connected" badge this set feeds would otherwise tell them they hold an account they don't.
   */
  const own = personalConnections(connections.data?.connections ?? []);
  const connected = new Set(own.map((row) => row.serverId));
  /*
   * Escouade (#1462) : UNE LIGNE N'EST PAS UN ACCÈS. Un jeton que le fournisseur a refusé, ou qui a
   * été retiré, laisse sa ligne en place : l'application se lit « Reconnecter », jamais
   * « Connectée », sauf si une autre ligne de la personne pour elle garde un jeton valable.
   */
  const usable = new Set(
    own.filter((row) => row.revoked !== true).map((row) => row.serverId),
  );
  const revoked = new Set(
    [...connected].filter((serverId) => !usable.has(serverId)),
  );
  const added = new Set((plugins.data?.servers ?? []).map((s) => s.id));

  /*
   * Only vendors reached as a person, and only ones an administrator has enabled.
   *
   * A vendor with a shared token has nothing for you to decide: it answers the same for everybody,
   * so listing it here would offer a choice you do not have. And a vendor nobody has enabled cannot
   * be connected at all, because there is no OAuth client to consent against.
   */
  const yours = (plugins.data?.catalogue ?? []).filter(
    (entry) => entry.auth === "user-oauth" && added.has(entry.key),
  );

  /*
   * Brokered apps belong here for the same reason the OAuth ones do: they answer as you.
   *
   * The filter above names the catalogue's `user-oauth` kind, which a brokered row cannot have
   * because it has no catalogue entry at all — so the one connector that is nothing but per-person
   * accounts was the one this page never listed.
   *
   * EXCEPT THE ONES THAT NEED NO ACCOUNT, WHICH IS THE SAME RULE THE `user-oauth` FILTER ABOVE IS.
   * That one keeps out a vendor with a shared token because it "has nothing for you to decide"; a
   * Composio `NO_AUTH` app has exactly as little, one layer further in. There is no account to make:
   * `/servers/:id/connect` refuses to create one and the call gate lets it through with no row, so
   * a row for it here can never turn green. What an admin enabling Hacker News put on every
   * person's page was a permanently grey "Not connected" that reads as an unfinished task, opening
   * a page that says the app needs no account and draws no button — the list and the page it opens
   * contradicting each other, with the list the more believable of the two.
   *
   * ASKED OF THE RECORDED SCHEME, which this read already carries and the detail route already
   * consumes. Anything that is not the vendor's `NO_AUTH` is an app somebody connects, an
   * unrecorded scheme included: a row whose column was never written is far likelier to be a key or
   * consent app, and dropping it here would hide a connection somebody does have.
   */
  const listed = plugins.data ? serversListedFor(plugins.data) : [];
  /*
   * THE PERSONAL EDITION LISTS EVERY APP HERE, added or not, because the one person is the one who
   * adds it: a tile's press adds the app and connects it in one go (`useConnectApp`).
   */
  const personal =
    useQuery(deploymentCapabilitiesQueryOptions()).data?.edition === "personal";
  const connectApp = useConnectApp();
  const paths = useManagePaths();
  // The broker's directory of more apps, as one more tile, where a broker is set up.
  const provider = pluginsProvider(plugins.data);
  const moreApps = moreAppsRow(
    provider,
    plugins.data?.composioConfigured ?? false,
    paths.edition,
  );
  const browse = personal && moreApps.linked ? moreApps : null;
  const authorizationNotice = authorizationNoticeFor(
    arrival.authorized,
    paths.edition,
  );
  const otherAccountNotice = otherAccountNoticeFor(arrival.outcome);
  const firstVisitApp = firstVisitAppFor(arrival.outcome);
  const firstVisitEntry = plugins.data?.catalogue.find(
    (item) => item.key === firstVisitApp,
  );
  /*
   * Apps that need a key or an OAuth client typed first stay out of the personal grid until asked
   * for, or searched for by name. See `personalConnectionRows`.
   */
  const [showSetup, setShowSetup] = React.useState(false);
  const query = search.trim().toLocaleLowerCase();
  const needingSetup = personal
    ? personalAppsNeedingSetup({
        catalogue: plugins.data?.catalogue ?? [],
        added,
        connected,
      })
    : 0;
  const rows = personal
    ? personalConnectionRows({
        everything: showSetup || query !== "",
        catalogue: plugins.data?.catalogue ?? [],
        added,
        brokered: brokeredAccountsListedOn(listed),
        connected,
        revoked,
        links: links.data ?? [],
        providers: providers.data,
      })
    : connectionRows({
        catalogue: yours,
        brokered: brokeredAccountsListedOn(listed),
        shared: sharedAccountsListedOn(listed),
        connected,
        revoked,
        links: links.data ?? [],
        providers: providers.data,
      });
  // Escouade (#2077) : l'édition personnelle liste déjà chaque application, avec ou sans compte.
  const withoutAccount =
    personal || !plugins.data
      ? null
      : withoutAccountNotice(
          appsWithoutAccount(plugins.data).map((server) => server.title),
        );
  const matching = rows.filter((row) =>
    `${row.title} ${row.summary}`.toLocaleLowerCase().includes(query),
  );
  const inUse = rows.filter((row) => row.state !== "available").length;
  /*
   * The apps decide whether there is a list at all, and the account links only add to it: a failed
   * links read costs the GitHub and Slack rows and says so, not the whole page.
   */
  const loading =
    plugins.isPending ||
    connections.isPending ||
    links.isPending ||
    providers.isPending;

  return (
    <PageShell
      className="@container"
      description={
        personal
          ? t(
              "Ajoutez des applications et connectez vos comptes pour que vos collègues IA puissent les utiliser.",
              "Add apps and connect your accounts so your Bots can use them.",
            )
          : t(
              "Connectez vos comptes pour que les collègues IA puissent utiliser des applications en votre nom.",
              "Connect your accounts so Bots can use apps on your behalf.",
            )
      }
      title={t("Connexions", "Connections")}
    >
      {/*
       * For `?connected=` only the failure is worth saying. A success needs no sentence: the row it
       * came back to now reads "Connected", which is the same news told by the thing it is news
       * about. `?linked=` is different and says both outcomes, through `linkedNotice` below.
       */}
      {arrival.outcome === "failed" ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {t(
            "Impossible de connecter ce compte. Rien n'a été enregistré. Réessayez.",
            "Couldn't connect that account. Nothing was saved. Try again.",
          )}
        </p>
      ) : null}
      {/*
       * Escouade (#74, #313) : le fournisseur a rendu un compte qui n'est pas à l'adresse de la
       * personne (`account-check.ts` côté serveur). Un code fixe, traduit ici par
       * {@link OTHER_ACCOUNT_NOTICES} ; jamais une phrase venue de l'adresse.
       */}
      {otherAccountNotice ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {otherAccountNotice}
        </p>
      ) : null}
      {/*
       * Escouade (#1415) : le fournisseur ne connaît pas encore la personne. Le lien mène à
       * l'instance de la configuration, que le catalogue rend ; sans elle, la phrase seule.
       */}
      {firstVisitApp ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {firstVisitNotice(firstVisitApp)}{" "}
          <OpenSuiteLink
            app={firstVisitApp}
            origin={
              firstVisitEntry
                ? suiteOrigin(firstVisitApp, firstVisitEntry)
                : undefined
            }
          />
        </p>
      ) : null}
      {notice ? (
        notice.tone === "error" ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {notice.text}
          </p>
        ) : (
          <p className="mt-4 text-sm text-muted-foreground" role="status">
            {notice.text}
          </p>
        )
      ) : null}
      {/*
       * The brokered per-action verifier's own channel. It lands here rather than on an app's page
       * because three of its refusals have no app to name, and a notice that sometimes appears one
       * level in and sometimes here would be a notice people learn to look for in two places.
       */}
      {authorizationNotice ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {authorizationNotice}
        </p>
      ) : null}
      {connectApp.error ? (
        <p className="mt-4 text-destructive text-sm" role="alert">
          {connectApp.error}
        </p>
      ) : null}
      {/*
       * One section, so it carries no heading of its own: "Your connections" under "Connections"
       * said the same thing twice, 48px apart, and the description now sits under the page title.
       */}
      <PageSection>
        {/*
         * BOTH APP READS DECIDE THIS. A `/api/plugins` that succeeded beside a
         * `/api/plugins/connections` that failed would leave the `connected` set empty and every row
         * asserting "Connect" over accounts somebody already has, so either failure is one sentence:
         * nothing is listed rather than a list that may be wrong.
         */}
        {loading ? null : plugins.error || connections.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t(
              "Impossible de charger vos connexions. Rechargez la page, ou prévenez l'administrateur si cela se reproduit.",
              "Couldn't load your connections. Reload the page, or ask an admin if it keeps happening.",
            )}
          </p>
        ) : rows.length === 0 && withoutAccount ? (
          <PageEmpty
            icon={IconPlug}
            title={t("Aucun compte à connecter", "No accounts to connect")}
          >
            {withoutAccount}
          </PageEmpty>
        ) : rows.length === 0 ? (
          <PageEmpty
            icon={IconPlug}
            title={t("Aucune application pour l'instant", "No apps yet")}
          >
            {t(
              "Les applications apparaissent ici une fois activées par l'administrateur.",
              "Apps show up here once an admin turns them on.",
            )}
          </PageEmpty>
        ) : (
          <>
            <div className="flex items-center gap-3">
              <InputGroup className="h-9 flex-1 border-transparent bg-muted/60 shadow-none dark:bg-muted/60">
                <InputGroupAddon>
                  <IconSearch aria-hidden="true" className="size-4" />
                </InputGroupAddon>
                <InputGroupInput
                  aria-label={t(
                    "Rechercher une connexion",
                    "Search connections",
                  )}
                  placeholder={t(
                    "Rechercher une connexion",
                    "Search connections",
                  )}
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </InputGroup>
              <p className="shrink-0 text-xs text-muted-foreground">
                {t(
                  `${inUse} ${plural(inUse, "utilisée", "utilisées")} · ${rows.length} au total`,
                  `${inUse} in use · ${rows.length} in all`,
                )}
              </p>
            </div>
            {matching.length === 0 ? (
              <p className="mt-4 text-sm text-muted-foreground" role="status">
                {t(
                  `Aucun résultat pour « ${search.trim()} ».`,
                  `Nothing matches “${search.trim()}”.`,
                )}
              </p>
            ) : (
              /*
               * A grid of separate cards, where every other list is one `PageRows` card of divided
               * rows. The accepted exception: connections are apps you pick out by their mark, so
               * they are laid out as tiles two across rather than read down as a list.
               */
              <div className="mt-4 grid grid-cols-1 gap-3 @min-[36rem]:grid-cols-2">
                {matching.map((row) => (
                  <ConnectionItem
                    key={row.key}
                    onPress={
                      row.state === "available" &&
                      (row.action === "connect" || row.action === "add")
                        ? () =>
                            void connectApp.run(
                              row.key,
                              row.action as "connect" | "add",
                            )
                        : undefined
                    }
                    pending={connectApp.pending === row.key}
                    row={row}
                  />
                ))}
                {browse ? (
                  <Item
                    className="min-h-14 min-w-0 flex-nowrap gap-3 bg-card px-3 py-1.5"
                    data-testid="account-browse"
                    render={<Link {...paths.brokerDirectory(provider)} />}
                    size="sm"
                    variant="outline"
                  >
                    <RowMark className="size-9">
                      <IconApps className="size-4" />
                    </RowMark>
                    <ItemContent className="min-w-0 gap-0.5">
                      <ItemTitle className="block w-auto truncate">
                        {browse.title}
                      </ItemTitle>
                      <ItemDescription className="line-clamp-1 text-xs">
                        {browse.description}
                      </ItemDescription>
                    </ItemContent>
                  </Item>
                ) : null}
              </div>
            )}
            {needingSetup > 0 && !showSetup && query === "" ? (
              <Button
                className="mt-3"
                onClick={() => setShowSetup(true)}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t(
                  needingSetup === 1
                    ? "Afficher 1 application à configurer"
                    : `Afficher ${needingSetup} applications à configurer`,
                  `Show ${needingSetup === 1 ? "1 app" : `${needingSetup} apps`} that need setup`,
                )}
              </Button>
            ) : null}
            {withoutAccount && query === "" ? (
              <p className="mt-4 text-muted-foreground text-sm">
                {withoutAccount}
              </p>
            ) : null}
          </>
        )}
        {links.error || providers.error ? (
          <p className="mt-4 text-destructive text-sm" role="alert">
            {t(
              "Impossible de charger GitHub et Slack : ils ne sont pas listés. Rechargez la page.",
              "Couldn't load GitHub and Slack, so they aren't listed. Reload the page.",
            )}
          </p>
        ) : null}
      </PageSection>
      {/*
       * The rest of what a Bot signs in with. Saved logins and keys live under Settings; these rows
       * are a way in from beside the apps that use them, in the personal edition.
       */}
      {personal ? (
        <PageSection title={t("Identifiants et clés", "Sign-ins and keys")}>
          <PageRows>
            <Item render={<Link to="/settings/passwords" />} size="sm">
              <ItemMedia variant="icon">
                <IconLock />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>
                  {t("Identifiants enregistrés", "Saved logins")}
                </ItemTitle>
                <ItemDescription>
                  {t(
                    "Les identifiants de sites web enregistrés en connectant un collègue IA.",
                    "Website logins you saved when signing a Bot in.",
                  )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </ItemActions>
            </Item>
            <Separator />
            <Item render={<Link {...paths.credentials()} />} size="sm">
              <ItemMedia variant="icon">
                <IconKey />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{t("Clés", "Keys")}</ItemTitle>
                <ItemDescription>
                  {t(
                    "Les clés d'API et jetons utilisés par vos applications et vos modèles.",
                    "API keys and tokens your apps and models use.",
                  )}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <IconChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </ItemActions>
            </Item>
          </PageRows>
        </PageSection>
      ) : null}
    </PageShell>
  );
}

/**
 * One connection: its mark, its name, one line, and where it stands. Opens its own page, or, given
 * `onPress`, is the press that connects it (the personal edition's Connect and Add).
 */
function ConnectionItem({
  row,
  onPress,
  pending = false,
}: {
  row: ConnectionRow;
  onPress?: () => void;
  pending?: boolean;
}) {
  const tile = (
    <Item
      className="min-h-14 min-w-0 flex-nowrap gap-3 bg-card px-3 py-1.5 text-left"
      data-testid={`account-${row.key}`}
      render={
        onPress ? (
          <button disabled={pending} onClick={onPress} type="button" />
        ) : (
          <Link params={{ key: row.key }} to="/connections/$key" />
        )
      }
      size="sm"
      variant="outline"
    >
      <RowMark className="size-9">
        <ConnectionMark mark={row.mark} name={row.title} />
      </RowMark>
      <ItemContent className="min-w-0 gap-0.5">
        <ItemTitle className="block w-auto truncate">{row.title}</ItemTitle>
        {row.summary ? (
          <ItemDescription
            className="line-clamp-1 break-all text-xs"
            title={row.summary}
          >
            {row.summary}
          </ItemDescription>
        ) : null}
      </ItemContent>
      <ItemActions className="shrink-0">
        <ConnectionStateLabel pending={pending} row={row} />
      </ItemActions>
    </Item>
  );
  // Le lien vers Docs ou Fichiers reste hors de la tuile cliquable.
  const suite =
    row.state === "available" && row.mark.kind === "catalogue"
      ? suiteFirstVisit(row.key)
      : null;
  if (suite)
    return (
      <div className="flex min-w-0 flex-col gap-2">
        {tile}
        <SuiteFirstConnection app={suite} origin={suiteOrigin(suite, row)} />
      </div>
    );
  return tile;
}

function ConnectionMark({
  mark,
  name,
}: {
  mark: ConnectionRow["mark"];
  name: string;
}) {
  if (mark.kind === "logo") return <PluginLogo logo={mark.logo} name={name} />;
  const Mark =
    mark.kind === "provider" ? providerIcon(mark.provider) : markFor(mark.key);
  if (!Mark) return <AppInitial name={name} />;
  return <Mark className="size-4" />;
}

/** Where a tile stands, or the word for what pressing it does. */
const ACTION_LABEL = {
  connect: t("Connecter", "Connect"),
  add: t("Ajouter", "Add"),
  setup: t("Configurer", "Set up"),
};

function ConnectionStateLabel({
  row,
  pending,
}: {
  row: ConnectionRow;
  pending: boolean;
}) {
  const { state } = row;
  if (state === "connected") {
    return (
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        <IconCheck aria-hidden="true" className="size-3.5 text-success" />
        {row.noAccount ? t("Activée", "On") : t("Connectée", "Connected")}
      </span>
    );
  }
  if (state === "team") {
    return (
      <span className="text-xs text-muted-foreground">
        {t("Compte d'équipe", "Team account")}
      </span>
    );
  }
  const pill = (
    <span className="rounded-full bg-muted px-3 py-1 text-xs font-medium">
      {pending
        ? row.action === "add"
          ? t("Ajout…", "Adding…")
          : t("Connexion…", "Connecting…")
        : state === "needs_reconnect"
          ? t("Reconnecter", "Reconnect")
          : ACTION_LABEL[row.action ?? "connect"]}
    </span>
  );
  // Added and not signed in to: said in words, beside the press that connects it.
  if (state === "available" && row.notConnected && !pending) {
    return (
      <span className="flex items-center gap-2">
        <span
          className="text-xs text-muted-foreground"
          data-testid="tile-not-connected"
        >
          {t("Non connectée", "Not connected")}
        </span>
        {pill}
      </span>
    );
  }
  return pill;
}

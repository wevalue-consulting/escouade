import { deleteCookie, getCookie } from "hono/cookie";
import { reasonWithoutStatement } from "../../db/query-failure";
import {
  type AccountRefusal,
  accountChecked,
  accountRefusal,
  firstVisitUrlFor,
  otherAccountUrlFor,
  type ReplacedGrant,
  refusalOf,
  refusedGrantIsRevoked,
} from "../account-check";
import {
  catalogueAppRefusal,
  catalogueEntry,
  oauthEndpointsFor,
} from "../catalogue";
import {
  bindingCookieName,
  bindingCookiePath,
  bindingMatches,
  connectedAccountsUrlFor,
  readConnectState,
  redeemAuthorizationCode,
  redirectUriFor,
} from "../oauth";
import type { OAuthClient } from "../plugin-store/model";
import type { PluginStore } from "../store";
import type { PluginRouteContext } from "./context";

/**
 * Escouade (#313, #341) : ce que le retour fait d'un jeton qu'il ne range pas, SANS L'ATTENDRE.
 *
 * Lancé avant la redirection et jamais attendu : il part en parallèle de l'envoi de la réponse, pas
 * strictement après elle. La personne revient d'un écran de consentement et a déjà attendu la lecture
 * du compte : un fournisseur lent ou muet à la révocation (10 s au plus), ou un registre lent, ne doit
 * pas la retenir sur la redirection, ni changer ce qu'on lui dit, qui est décidé avant.
 *
 * Un échec (le registre qui refuse d'écrire, une exception levée avant même que la tâche ne démarre)
 * est écrit au journal, sans le jeton : `reasonWithoutStatement` ne garde que la plainte du pilote de
 * la base, jamais la requête et ses paramètres.
 */
function withoutWaiting(
  log: { type: string; serverId: string; note: string },
  task: () => Promise<unknown>,
): void {
  void Promise.resolve()
    .then(task)
    .catch((error: unknown) => {
      console.error(
        JSON.stringify({ ...log, error: reasonWithoutStatement(error) }),
      );
    });
}

/**
 * Escouade (#313, #341) : le jeton d'un consentement refusé. Révoqué chez le fournisseur seulement
 * quand celui-ci a nommé un autre compte (`refusedGrantIsRevoked`) : `store.revokeRefusedGrant`
 * révoque et inscrit l'issue (`mcp.refused_grant_revoked` ou `mcp.refused_grant_left_live`). Sur un
 * compte inconnu, ni rangé ni révoqué : le registre le dit (`mcp.refused_grant_left_live`,
 * `why: account_unknown`), parce que ce compte peut être celui de la personne elle-même.
 */
function settleRefusedGrant(
  store: PluginStore,
  input: {
    serverId: string;
    userId: string;
    refusal: AccountRefusal;
    refreshToken: string;
    client: OAuthClient;
  },
): void {
  const { refusal, ...grant } = input;
  withoutWaiting(
    {
      type: "oauth-refused-grant-not-settled",
      serverId: input.serverId,
      note: "A consent was refused at the callback, and revoking its token at the vendor, or recording what came of it, failed. The refusal stands and nothing was stored; the token may stay valid at the vendor until it expires.",
    },
    () =>
      refusedGrantIsRevoked(refusal)
        ? store.revokeRefusedGrant(grant)
        : store.recordRefusedGrantLeftLive({
            serverId: input.serverId,
            userId: input.userId,
            why: refusal,
          }),
  );
}

/**
 * Escouade (#354) : le jeton qu'une reconnexion vient de remplacer. `store.settleReplacedGrant` le
 * révoque, ou inscrit pourquoi il reste valable, sans que la personne l'attende : sa connexion est
 * déjà rangée, et rien de ce qui suit ne la change. Même règle que le retrait d'une personne : un
 * échec est inscrit au registre, rien n'est bloqué.
 */
function settleReplacedGrant(
  store: PluginStore,
  input: {
    serverId: string;
    userId: string;
    replacedGrant: ReplacedGrant;
    client: OAuthClient;
  },
): void {
  withoutWaiting(
    {
      type: "oauth-replaced-grant-not-settled",
      serverId: input.serverId,
      note: "A person reconnected and the new grant was stored, but revoking the grant it replaced, or recording what came of it, failed. The new connection stands; the old token may stay valid at the vendor until it expires.",
    },
    () => store.settleReplacedGrant(input),
  );
}

/**
 * Escouade (#341) : l'adresse de la personne qui a commencé, ou null quand elle ne se lit pas.
 *
 * Une lecture qui lève (la base qui ne répond pas) vaut une adresse absente : le compte n'est pas
 * comparé, la connexion est refusée comme compte inconnu (`account_unknown`), et le registre le dit.
 * Avant, l'exception remontait jusqu'au `catch` du retour : le jeton racheté n'était ni rangé, ni
 * révoqué, ni inscrit nulle part. Il n'est pas révoqué pour autant : le compte rendu peut être celui de
 * la personne. Le journal dit la plainte de la base, sans l'adresse ni l'identifiant.
 */
async function personEmailOrNull(
  store: PluginStore,
  state: { serverId: string; userId: string },
): Promise<string | null> {
  try {
    return await store.connectingPersonEmail(state.userId);
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "oauth-person-email-unreadable",
        serverId: state.serverId,
        note: "The address of the person who started a consent could not be read, so the account the vendor returned was not compared. The connection is refused as an unknown account, and its token is neither stored nor revoked.",
        error: reasonWithoutStatement(error),
      }),
    );
    return null;
  }
}

/** Where a vendor sends a person back after consent. */
export function mountOAuthCallbackRoute({
  routes,
  store,
  connect,
}: PluginRouteContext) {
  /**
   * Where the vendor sends somebody back.
   *
   * Deliberately not behind `requireUser`. The person arrives on a redirect from another company's
   * server, and whose connection this is comes from the sealed state rather than from whatever
   * session the browser happens to be carrying — which is what stops a callback delivered to the
   * wrong browser from attaching one person's Google account to another person's row.
   *
   * Escouade : l'état seul ne suffisait pas. Il dit qui a commencé, pas quel navigateur termine ; le
   * cookie de lien (`ConnectState.binding`) le dit, et il est exigé plus bas.
   *
   * Having no session is what makes the access check below necessary. Every other route asks the
   * question by being behind a guard; this one has to ask it out loud.
   *
   * Every failure ends the same way: back at Settings with a word about what happened, and nothing
   * written. There is no useful distinction here for the person between a forged state and an expired
   * one, and spelling out which is which tells anybody probing this endpoint how far they got.
   */
  routes.get("/oauth/callback", async (context) => {
    const failed = connectedAccountsUrlFor(connect?.appUrl, {
      failed: true,
    });
    if (!connect?.publicUrl) return context.redirect(failed);

    /*
     * EVERY WAY OUT OF THIS HANDLER IS A REDIRECT, AND THE `try` IS WHAT MAKES THAT TRUE.
     *
     * CRITERION. No request to this endpoint ends without a `Location`.
     *
     * REASON. The header above says every failure ends the same way, and that was true of
     * every failure this handler ASKED for and of none of the failures its questions could
     * raise. `personHasAccess` reaches the people store and `oauthClientFor` reaches the
     * vault, and either of them throwing put somebody who had just consented at another
     * company on a bodyless 500 with no `Location` at all — no page, no notice, nothing to
     * press, and a browser left on this API's origin, which locally serves no pages at all.
     * It is the exact answer this route exists to make impossible: `redeemAuthorizationCode`
     * guards its own `fetch` against it in as many words, and the vault write below was given
     * a `catch` for it — one call at a time, which is the shape that keeps leaving one out.
     *
     * SO IT IS THE WHOLE BODY RATHER THAN EACH CALL. A blanket `catch` is a promise about the
     * route; a per-call one is a promise about the calls somebody remembered. Nothing is
     * written before the vault, so a failure anywhere above it leaves the same nothing behind
     * as an unreadable state does, and the person is told the same sentence either way.
     *
     * THE PERSON LEARNS NOTHING NEW FROM IT, deliberately, for the reason the header gives:
     * there is no useful distinction here between a forged state and a store that would not
     * answer, and spelling out which is which tells anybody probing this endpoint how far they
     * got. The console is where the difference survives, and it carries the error stringified
     * and nothing else — not the state, which names a person, and not the code, which is one
     * redemption away from a refresh token.
     */
    try {
      const code = context.req.query("code");
      const state = await readConnectState(
        context.req.query("state") ?? "",
        connect.encryptionKey,
      );
      if (!code || !state) return context.redirect(failed);

      /*
       * Escouade : le navigateur qui revient est-il celui qui a commencé ?
       *
       * L'état dit qui a COMMENCÉ le parcours ; seul le cookie posé par `/connect` dit que c'est ce
       * navigateur qui le TERMINE. Sans ce contrôle, Alice copiait le lien de consentement qu'on lui
       * donnait, l'envoyait à Bruno, et si Bruno cliquait (sans écran à valider, son consentement
       * étant déjà donné), son compte était rangé sous le nom d'Alice. Vérifié avant de racheter le
       * code : un retour refusé n'a jamais rien tenu du fournisseur.
       *
       * Le cookie est effacé à chaque sortie, réussie ou non : il ne sert qu'une fois. Sa valeur n'est
       * jamais journalisée. Exigé aussi en mode mono-utilisateur (`OPENBOT_SINGLE_USER`) : il n'y a
       * là qu'une identité, celle de quiconque atteint le serveur, et un lien ouvert par une autre
       * personne du réseau y rangerait son compte.
       */
      const cookieName = bindingCookieName(state.serverId);
      const cookiePath = bindingCookiePath(connect.publicUrl);
      const presented = getCookie(context, cookieName);
      deleteCookie(context, cookieName, {
        path: cookiePath,
        secure: connect.publicUrl.startsWith("https:"),
        httpOnly: true,
        sameSite: "Lax",
      });
      if (!bindingMatches(presented, state.binding)) {
        return context.redirect(failed);
      }

      /*
       * Is the person in the state still somebody here?
       *
       * Asked here, before the code is redeemed and before anything is written, because a state is
       * good for ten minutes and access can end inside them. Removing somebody deny-lists their
       * address, deletes their sessions and retires the credentials they had already granted — and
       * none of that reaches a consent already in flight at the vendor. Without this, that consent
       * comes back and writes a fresh, live refresh token belonging to somebody who no longer has
       * access, which nothing downstream will ever revoke because nothing knows it was created.
       *
       * The same anonymous failure as an unreadable state. Whether an address is deny-listed is not a
       * fact this endpoint owes an unauthenticated caller.
       */
      if (!(await connect.personHasAccess(state.userId))) {
        return context.redirect(failed);
      }

      const entry = catalogueEntry(state.serverId);
      if (entry?.auth.kind !== "user-oauth") return context.redirect(failed);
      // Escouade (#205) : l'exploitant a pu fermer l'application depuis le début du parcours. Le
      // code n'est pas échangé : rien ne part chez le fournisseur, rien n'est rangé.
      if (catalogueAppRefusal(entry)) return context.redirect(failed);

      const client = await store.oauthClientFor(state.serverId);
      if (!client) return context.redirect(failed);

      // L'annuaire a pu disparaître de la configuration depuis le début du parcours.
      const endpoints = oauthEndpointsFor(entry.auth);
      if (!endpoints) return context.redirect(failed);

      const grant = await redeemAuthorizationCode({
        tokenUrl: endpoints.tokenUrl,
        clientId: client.clientId,
        clientSecret: client.clientSecret,
        code,
        redirectUri: redirectUriFor(connect.publicUrl),
        verifier: state.verifier,
      });
      if (!grant) return context.redirect(failed);

      /*
       * Escouade (#74) : le compte rendu doit être celui de la personne qui a commencé. Demandé au
       * fournisseur avec le jeton d'accès, AVANT de ranger quoi que ce soit : refusé, rien n'est
       * écrit dans le coffre, et le registre le dit. Docs, Google Drive et Notion sont vérifiés ;
       * Microsoft 365 ne l'est pas, par décision (`account-check.ts` dit pourquoi).
       *
       * Escouade (#313, #341) : le jeton refusé est ensuite révoqué chez le fournisseur quand celui-ci
       * a nommé un autre compte, et seulement alors. Sur un compte inconnu, il n'est ni rangé ni
       * révoqué : ce compte peut être celui de la personne, qui reconnecte, et la révocation ferait
       * tomber sa propre connexion (`refusedGrantIsRevoked` dit pourquoi). Le registre dit lequel des
       * deux. Lancé dans le `finally`, pour qu'un registre qui refuse d'écrire le refus ne laisse pas
       * le jeton d'un autre compte valable ; jamais attendu, pour que la personne ne soit pas retenue
       * sur la redirection (voir {@link settleRefusedGrant}).
       */
      if (accountChecked(entry)) {
        const check = await accountRefusal({
          entry,
          accessToken: grant.accessToken,
          personEmail: await personEmailOrNull(store, state),
        });
        if (check) {
          /*
           * Escouade (#1415, #1431) : un compte que le fournisseur ne connaît pas encore (Docs ou
           * Fichiers, avant la première visite) est inscrit et réglé comme un compte inconnu. Seule la page où revient
           * la personne change : elle y lit d'ouvrir le service une fois, puis de reconnecter.
           */
          const refusal = refusalOf(check);
          try {
            await store.recordAccountRefused({
              serverId: state.serverId,
              userId: state.userId,
              reason: refusal,
            });
          } finally {
            settleRefusedGrant(store, {
              serverId: state.serverId,
              userId: state.userId,
              refusal,
              refreshToken: grant.refreshToken,
              client,
            });
          }
          return context.redirect(
            refusal === "another_account"
              ? otherAccountUrlFor(connect.appUrl, state.serverId)
              : check === "unknown_to_vendor"
                ? firstVisitUrlFor(connect.appUrl, state.serverId)
                : failed,
          );
        }
      }

      /*
       * The last thing that can fail, answered the same way as everything before it.
       *
       * A vault that will not take the grant is this deployment's problem, not the person's, and they
       * have already done their part at the vendor. Unhandled, this threw past the handler and gave
       * them the bare 500 that every other failure on this route was written to avoid, on the one
       * path where they had most reason to think it had worked.
       *
       * Told, because unlike the refusals above this one is nobody's fault but ours, and the person's
       * sentence deliberately says nothing about which failure it was. The refresh token is not
       * logged: it is the one thing here worth stealing, and the row it belonged to was never written.
       */
      let replacedGrant: ReplacedGrant | null;
      try {
        ({ replacedGrant } = await store.recordConnection({
          serverId: state.serverId,
          userId: state.userId,
          refreshToken: grant.refreshToken,
          scope: grant.scope,
        }));
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "oauth-connection-not-recorded",
            serverId: state.serverId,
            note: "A person consented and the grant could not be stored. They were sent back to Settings with a failure and will have to connect again.",
            /*
             * READ THROUGH {@link reasonWithoutStatement}, BECAUSE THE FAILURE THIS LINE EXISTS FOR
             * IS THE ONE WHOSE MESSAGE CARRIES THE REFRESH TOKEN.
             *
             * `recordConnection` runs `swapUserCredential` → `credentials.create/rotate`, whose
             * bound parameters include `encryptedValue: await encryptSecret(key, refreshToken)`.
             * drizzle wraps a driver failure as a `DrizzleQueryError` whose own message is
             * `Failed query: insert into "credentials" … params: …, <the envelope>, …`, so
             * `String(error)` here put the envelope on this deployment's stdout and into whatever
             * sink collects it — for a person who was correctly told nothing was saved. Two consent
             * callbacks for one `(serverId, userId)` landing together, or a statement timeout on
             * the insert, is all it takes.
             *
             * The helper answers the driver's own complaint instead — `duplicate key value violates
             * unique constraint`, `canceling statement due to statement timeout` — which is the
             * useful half and names nothing anybody sent.
             */
            error: reasonWithoutStatement(error),
          }),
        );
        /*
         * Escouade (#341) : et au registre, sans attendre. Le jeton racheté n'est pas révoqué : le
         * compte rendu était celui de la personne (ou n'est pas vérifié, Microsoft 365), et révoquer
         * ferait tomber chez Google la connexion qu'elle avait déjà rangée, ou celle qu'un second
         * retour concurrent vient de ranger (`refusedGrantIsRevoked` dit la règle). Le registre dit
         * seulement ce qui est sûr : rangement non confirmé, jeton non révoqué.
         */
        withoutWaiting(
          {
            type: "oauth-unrecorded-grant-not-recorded",
            serverId: state.serverId,
            note: "A grant the vault did not confirm storing could not be written to the audit trail either. It was not revoked and may stay valid at the vendor until it expires.",
          },
          () =>
            store.recordUnrecordedGrant({
              serverId: state.serverId,
              userId: state.userId,
            }),
        );
        return context.redirect(failed);
      }

      /*
       * Escouade (#354) : une reconnexion remplace l'ancien jeton dans le coffre ; chez le
       * fournisseur, il restait valable. Le nouveau est rangé : l'ancien est maintenant révoqué quand
       * cela ne coupe pas la nouvelle connexion (`replacedGrantFate` dit quand), sans l'attendre, et
       * le registre dit ce qu'il en est advenu.
       */
      if (replacedGrant)
        settleReplacedGrant(store, {
          serverId: state.serverId,
          userId: state.userId,
          replacedGrant,
          client,
        });

      /*
       * WHAT THE APP OFFERS, asked as the person who just connected it.
       *
       * An app whose tools can only be listed as a person holds none until somebody has connected,
       * and this is the first moment anybody has. Awaited, so the page the person lands on already
       * lists them and the next Bot run is offered them. See `discoverToolsOnConnect`.
       *
       * The connection is already recorded, so nothing here turns it into a failure. A vendor that
       * would not answer lands in the app's `lastError` inside the refresh; a fault of ours is
       * logged, and Refresh tools is still there to ask again.
       */
      try {
        await store.discoverToolsOnConnect(state.serverId, state.userId);
      } catch (error) {
        console.error(
          JSON.stringify({
            type: "oauth-connection-tools-not-listed",
            serverId: state.serverId,
            note: "A person connected and their account was recorded, but asking the app what it offers failed. Refresh tools on the app's page asks again.",
            error: reasonWithoutStatement(error),
          }),
        );
      }

      return context.redirect(
        connectedAccountsUrlFor(
          connect.appUrl,
          { serverId: state.serverId },
          // From the sealed state, so the destination is one this deployment chose, not the browser.
          state.returnTo,
        ),
      );
    } catch (error) {
      console.error(
        JSON.stringify({
          type: "oauth-callback-failed",
          note: "A person came back from a consent screen and a check on this route raised instead of answering. They were sent back to Settings with a failure, nothing was written, and they will have to connect again.",
          // The outer catch of the branch above, so it stands over the same write and needs the
          // same door. See the note on `oauth-connection-not-recorded`.
          error: reasonWithoutStatement(error),
        }),
      );
      return context.redirect(failed);
    }
  });
}

import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import { scim } from "@better-auth/scim";
import { sso } from "@better-auth/sso";
import { productName } from "@openbot/shared/product-name";
import { SIGN_IN_REFUSAL_CODES } from "@openbot/shared/sign-in-refusals";
import { SSO_PROVIDERS_LIMIT } from "@openbot/shared/sso-providers-limit";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { genericOAuth, okta } from "better-auth/plugins";
import { eq, sql } from "drizzle-orm";
import { createEnterpriseStore } from "../admin/settings-store";
import type { AuditEventInput, AuditStore } from "../audit";
import { recordAuditEvent } from "../audit";
import type { DeploymentConfig } from "../config";
import type { Database } from "../db/client";
import { reasonWithoutStatement } from "../db/query-failure";
import {
  accounts,
  auditEvents,
  scimConnectionBindings,
  scimGroupMembers,
  scimGroups,
  scimIdentityTombstones,
  scimProjectionGrants,
  scimSubjects,
  scimUsers,
  sessions,
  ssoProviders,
  users,
  verifications,
} from "../db/schema";
import {
  ACCOUNT_ISSUER_CONFLICT,
  ACCOUNT_ISSUER_CONFLICT_MESSAGE,
  type AccountKey,
  findIssuerConflict,
  forgetUserCreatedByThisRequest,
  noteCreatingUser,
  refusedEmail,
} from "./account-issuer";
import {
  addressRefusalMessage,
  domainRefusalMessage,
  emailAddressAllowed,
  emailDomainAllowed,
} from "./email-domain";
import { encryptSsoConfig } from "./encrypt-sso-config";
import {
  decryptIdTokensOnRead,
  sealIdToken,
  type TokenContext,
} from "./id-token";
import { SIGN_OUT_UNFINISHED } from "./organization";
import {
  logoutState,
  noteProConnectSignIn,
  proconnectOAuthConfig,
  proconnectSignInAudit,
} from "./proconnect";
import { applyConfiguredAdmin, isConfiguredAdmin, seedRole } from "./roles";
import { recordProvisioned, scimAuditSchema, scimOptions } from "./scim";
import {
  closingSession,
  logoutAddressOrigin,
  noteClosingSession,
  noteSignInProvider,
  proconnectOrigin,
  providerLogoutDecision,
  signInProviderFor,
} from "./sign-in-provider";

/** What a person sees when SSO is required and they tried another way in. */
export const SSO_REQUIRED_MESSAGE =
  "This deployment requires signing in through your company's identity provider. Enter your work email to continue.";

/**
 * Escouade (#324) : ce que le navigateur oublie à la déconnexion, par l'en-tête `Clear-Site-Data`.
 *
 * - `"cache"` : les réponses gardées en cache pour cette origine. Chrome peut retenir la réponse
 *   quelques secondes pour cela (bug Chromium 40233601) : c'est le prix, accepté, d'un cache vidé
 *   sur un poste partagé. Firefox ne l'applique qu'à partir de 138.
 * - `"storage"` : le stockage local de cette origine (`localStorage`, `sessionStorage`, IndexedDB,
 *   service workers). Ce que l'application y garde part avec : thème, langue, barre latérale, fil de
 *   la conversation directe avec un Bot, Bot choisi, appel vocal pas encore enregistré, etc.
 * - Pas `"cookies"` : il efface les cookies de tout le domaine enregistré (par exemple
 *   `ministere.gouv.fr`), donc la session de chaque service voisin, sur ses autres sous-domaines.
 *   Better Auth efface déjà le sien.
 *
 * Le navigateur ne l'applique que sur une connexion sûre (https, ou `localhost`).
 */
export const SIGN_OUT_CLEAR_SITE_DATA = '"cache", "storage"';

/**
 * SSO-required mode, decided on every sign-in, account link and account creation.
 *
 * Better Auth's `validateUserInfo` is told how the identity arrived (`oauth` for Google, Microsoft
 * and Okta-by-OAuth; `sso-oidc` / `sso-saml` for a registered enterprise provider; `scim` for a
 * directory). While `sso_required` is on, only the last three are admitted.
 *
 * BREAK-GLASS: an address in INITIAL_ADMIN_EMAILS may still sign in another way, so a broken or
 * misconfigured identity provider cannot lock every administrator out. Each such sign-in is written
 * as `session.break_glass`. Fails closed: settings that cannot be read refuse the sign-in.
 */
export async function decideSignInMethod(input: {
  method: string;
  email: string | undefined;
  ssoRequired: () => Promise<boolean>;
  initialAdminEmails: readonly string[];
}): Promise<"allow" | "break_glass" | "refuse"> {
  if (["sso-oidc", "sso-saml", "scim"].includes(input.method)) return "allow";
  let required: boolean;
  try {
    required = await input.ssoRequired();
  } catch {
    required = true;
  }
  if (!required) return "allow";
  if (input.email && isConfiguredAdmin(input.email, input.initialAdminEmails)) {
    return "break_glass";
  }
  return "refuse";
}

/**
 * Write a row about a sign-in, and never let the writing of it stop one.
 *
 * These run inside Better Auth's own hooks, where a thrown error becomes a refused sign-in. A trail
 * that is briefly unavailable must not lock everybody out of the deployment, so the failure is
 * logged where an operator will see it and the sign-in continues.
 */
async function record(
  auditStore: AuditStore | undefined,
  event: AuditEventInput,
): Promise<void> {
  if (!auditStore) return;
  try {
    await recordAuditEvent(auditStore, event);
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "sign-in-audit-write-failed",
        eventType: event.eventType,
        // Escouade (#549) : la raison, sans la requête ni ses valeurs (l'adresse de la personne).
        error: reasonWithoutStatement(error),
      }),
    );
  }
}

/*
 * Escouade (#469) : les deux refus que les hooks de la connexion lèvent, chacun avec son code.
 *
 * Pendant le retour d'un fournisseur (`/callback/<id>`, `/sso/callback/<id>`, l'ACS SAML), Better
 * Auth et le plugin SSO ne renvoient vers la page de connexion qu'une erreur qui porte un code
 * (`redirectOnError(e.body.code, …)`). Sans code, l'erreur sortait telle quelle : la personne
 * recevait un 403 en JSON au lieu de la page de connexion. Le code va dans l'adresse
 * (`/sign?error=<code>`), et la page écrit sa phrase (`shared/sign-in-refusals.ts`). Le message
 * reste pour les routes qui répondent en JSON.
 */
function domainRefusal(): APIError {
  return new APIError("FORBIDDEN", {
    code: SIGN_IN_REFUSAL_CODES.emailDomainNotAdmitted,
    message: domainRefusalMessage(),
  });
}

/**
 * Escouade (#2026) : les connexions qu'une même adresse IP peut commencer, par chemin. La fenêtre
 * glisse : Better Auth remet le compte à zéro après `window` secondes sans demande acceptée.
 */
export const SIGN_IN_START_LIMIT = { window: 10, max: 100 };

/** Escouade (#633) : une adresse hors de `SIGNIN_ALLOWED_EMAILS`, même d'un domaine admis. */
function addressRefusal(): APIError {
  return new APIError("FORBIDDEN", {
    code: SIGN_IN_REFUSAL_CODES.emailAddressNotAdmitted,
    message: addressRefusalMessage(),
  });
}

function accessRemovedRefusal(): APIError {
  return new APIError("FORBIDDEN", {
    code: SIGN_IN_REFUSAL_CODES.accessRemoved,
    message: `Your access to ${productName()} has been removed.`,
  });
}

export async function stampSignIn(
  database: Database,
  userId: string,
  at: Date,
): Promise<void> {
  try {
    await database
      .update(users)
      .set({
        lastSignedInAt: sql`greatest(coalesce(${users.lastSignedInAt}, ${at}), ${at})`,
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId));
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "sign-in-stamp-write-failed",
        userId,
        // Escouade (#984) : la raison, sans la requête ni ses valeurs.
        error: reasonWithoutStatement(error),
      }),
    );
  }
}

/**
 * An address for somebody arriving from Entra, whatever claim it turned up in.
 *
 * Entra does not always send `email`. Microsoft return it only when the profile carries an email
 * attribute, and for a multi-tenant application optional claims may not arrive at all, because an
 * external user's token is minted by their own tenant and does not inherit this application's claim
 * configuration. `common`, the default tenant here, is multi-tenant.
 *
 * Better Auth maps `email` straight through with no fallback, so on those deployments it is
 * undefined. That matters more here than in most products: every authorization decision OpenBot
 * makes about a person is keyed on their address. `INITIAL_ADMIN_EMAILS`, the role, the deny list
 * and the People screen all read it, so an absent address is not a cosmetic gap. Somebody would
 * sign in successfully, match no administrator, and land as a plain user with nothing on any screen
 * explaining why.
 *
 * `upn` first because it is the directory's own name for the account, then `preferred_username`,
 * which the OIDC spec explicitly does not promise is an address but which Entra populates with the
 * UPN in practice. Returning nothing when neither is present is deliberate: Better Auth then
 * refuses the sign-in, and being refused is a far better answer than being quietly admitted as
 * somebody the deployment cannot recognise.
 */
export function mapEntraProfile(profile: Record<string, unknown>) {
  const claim = (name: string) => {
    const value = profile[name];
    return typeof value === "string" && value.includes("@") ? value : undefined;
  };

  const email = claim("email") ?? claim("upn") ?? claim("preferred_username");
  if (!email) {
    console.error(
      JSON.stringify({
        type: "entra-profile-missing-email",
        note: "Entra returned no email, upn or preferred_username claim, so this person cannot be identified. Add `email` as an optional claim on the app registration, or use a single-tenant MICROSOFT_OAUTH_TENANT_ID.",
        claims: Object.keys(profile),
      }),
    );
    return {};
  }

  return { email };
}

export function createAuth(
  config: DeploymentConfig,
  database: Database,
  /**
   * Whether an administrator has removed this address.
   *
   * Checked here rather than only in the request guard, because a removed person whose sign-in
   * still succeeds gets a session, a user row and a place in the list: the removal would read as
   * having worked while quietly not having.
   */
  isRevoked?: (email: string) => Promise<boolean>,
  /**
   * Where getting in, and being turned away, are written down.
   *
   * Sign-in was the one thing this deployment did that left no trace. Two questions could not be
   * answered at all: who granted themselves the administrator role by editing the configuration, and
   * whether a person somebody has just removed had ever been here, because removing them deletes the
   * sessions that were the only evidence.
   *
   * Optional and never fatal. A trail that is unavailable must not stop somebody signing in, so every
   * write below is guarded and its failure is logged rather than raised.
   */
  auditStore?: AuditStore,
  options: {
    /**
     * Ends what else a person is signed in with here (their Recorder connections, index.ts) whenever their sign-in ends:
     * before a sign-out, and before any live session of theirs is deleted. Throws when it could not, and then the
     * session is not ended either: see `endRecordersOrRefuse`. What it resolves to (the rows the trail missed, #909) is
     * not read here: each is in the server's log.
     */
    signOutRecorders?: (userId: string, ending: string) => Promise<unknown>;
    /**
     * Whether `auth/entra.ts` has just verified this Entra token, for the one sign-in it starts with
     * one: somebody arriving from their app's token whom OpenBot has not seen before.
     *
     * Better Auth's own check of a Microsoft token cannot pass against Entra's real keys, which
     * publish no `alg`, so its id-token sign-in is answered here instead. Only a token verified a
     * moment ago on that path passes: `/sign-in/social` with a token from anywhere else is refused,
     * as it always has been.
     */
    vouchesForMicrosoftToken?: (token: string) => boolean;
  } = {},
) {
  const authConfig = config.auth;
  if (!authConfig) {
    throw new Error("No identity provider is configured.");
  }

  /*
   * Okta goes through the generic OAuth plugin, the other two do not.
   *
   * Google and Entra are named providers that Better Auth knows the endpoints of. Okta is not one
   * place: every customer has their own issuer, so it is OIDC discovery against a URL rather than a
   * provider with a fixed address. The plugin is only registered when Okta is configured, so a
   * deployment that does not use it carries no extra routes.
   *
   * They converge again at the browser: `signIn.social({ provider })` starts all three, so the
   * sign-in screen has one code path and does not need to know which kind each provider is.
   */
  const scimDeps = {
    services: config.services,
    database,
    initialAdminEmails: authConfig.initialAdminEmails,
    ...(auditStore ? { auditStore } : {}),
  };
  const scimPluginOptions = scimOptions(scimDeps);
  const enterpriseStore = createEnterpriseStore(database);

  /*
   * Escouade : ni l'application de bureau ni l'application mobile ne se connectent ici (#183, spec 09
   * §3). Les plugins `electron` (échange de code vers `openbot-desktop`) et `expo` (cookie de session
   * ajouté à une redirection vers `openbotmobile://`) ne sont plus enregistrés, et ce schéma n'est
   * plus une origine de confiance, quelles que soient les variables posées. Seul le navigateur se
   * connecte.
   */
  const plugins = [
    /*
     * SCIM 2.0 at /api/auth/scim/v2, only when SCIM_BEARER_TOKEN is set. See scim.ts.
     */
    ...(scimPluginOptions ? [scim(scimPluginOptions), scimAuditSchema] : []),
    ...(authConfig.okta || authConfig.proconnect
      ? [
          genericOAuth({
            config: [
              ...(authConfig.proconnect
                ? [proconnectOAuthConfig(authConfig.proconnect)]
                : []),
              ...(authConfig.okta
                ? [
                    okta({
                      clientId: authConfig.okta.clientId,
                      clientSecret: authConfig.okta.clientSecret,
                      issuer: authConfig.okta.issuer,
                      /*
                       * Escouade (#4) : la déconnexion ne mène qu'à ProConnect. Okta ne change pas :
                       * sa session reste ouverte, comme avant, quand l'application suit l'adresse
                       * de déconnexion d'un fournisseur.
                       */
                      disableProviderLogout: true,
                    }),
                  ]
                : []),
            ],
          }),
        ]
      : []),
    /*
     * Identity providers a company registers while this is running, by SAML or OIDC.
     *
     * Always on, unlike the three above, because it has nothing to configure: what it can do
     * depends entirely on what an administrator has registered, and an empty table means it offers
     * nothing. Turning it on and off would only mean a deployment could hold a registered IdP that
     * silently stopped working.
     *
     * `provisionUser` runs when somebody arrives through one of them. Their role has to be written
     * here or they land with no role at all and the request guard refuses them with a 403, which
     * reads as a broken deployment rather than a first sign-in.
     */
    sso({
      /*
       * Escouade (#469) : le nombre par défaut du plugin, posé ici pour que l'écran d'administration,
       * qui le dit quand le plugin refuse, dise le bon (`shared/sso-providers-limit.ts`).
       */
      providersLimit: SSO_PROVIDERS_LIMIT,
      provisionUser: async ({ user }) => {
        await seedRole(
          database,
          user.id,
          user.email,
          authConfig.initialAdminEmails,
        );
      },
    }),
  ];

  /*
   * A person's sessions and their Recorder connections end together or not at all. They are one sign-in, and ending
   * access here is never reported done while half of it stands: a removal ends sessions and deny-lists in one
   * transaction (people/store.ts), and a removed person's linked accounts are retired in one transaction
   * (identity/retire.ts). So when the Recorders cannot be ended (signOutRecorders has retried and written
   * `recorder.sign_out_failed`), the session is left as it is and whoever was ending it is told: the person stays
   * signed in and can sign out again. Answering success would have left a Recorder recording as somebody who believes
   * they signed out, for as long as it is used.
   *
   * Escouade (#909) : seule la base qui refuse de finir les connexions mène à ce refus. Leurs lignes,
   * comme celles des comptes reliés, s'écrivent après, au mieux (recorder/connections.ts,
   * identity/retire.ts) : un registre en panne ne laisse pas un Recorder enregistrer, et n'empêche
   * personne de se déconnecter.
   */
  const endRecordersOrRefuse = async (userId: string, ending: string) => {
    if (!options.signOutRecorders) return;
    try {
      await options.signOutRecorders(userId, ending);
    } catch {
      throw new APIError("SERVICE_UNAVAILABLE", {
        message: SIGN_OUT_UNFINISHED,
      });
    }
  };

  /*
   * Escouade (#459) : un compte refusé avant d'être écrit, quand un autre émetteur tient déjà son
   * identité sous le même identifiant de fournisseur (account-issuer.ts). Sans ce refus, l'index
   * `accounts_provider_account_idx` refusait l'écriture : un 500 avec SCIM, et sans SCIM une
   * personne créée et laissée sans compte. Le refus est inscrit au registre, comme `sso_required`.
   */
  const refuseIssuerConflict = async (
    account: AccountKey & { userId: string },
    context: Parameters<typeof refusedEmail>[1],
  ) => {
    const conflict = await findIssuerConflict(database, account);
    if (!conflict) return;
    const email = await refusedEmail(database, context, account.userId);
    const forgotten = await forgetUserCreatedByThisRequest(
      database,
      context,
      account.userId,
    );
    await record(auditStore, {
      eventType: "session.refused",
      targetType: "person",
      payload: {
        email,
        provider: account.providerId,
        issuer: account.issuer ?? null,
        heldBy: conflict.heldBy,
        // La personne créée par cette connexion, retirée avec le refus (sans SCIM ; avec SCIM, la
        // transaction l'annule).
        personRemoved: forgotten,
        reason:
          "another issuer already holds this identifier under the same provider id",
      },
    });
    throw new APIError("FORBIDDEN", {
      code: ACCOUNT_ISSUER_CONFLICT,
      message: ACCOUNT_ISSUER_CONFLICT_MESSAGE,
    });
  };

  /*
   * Escouade (#324) : le contexte de Better Auth, pour chiffrer et lire l'id_token des comptes
   * (`id-token.ts`). Posé dès que l'instance existe ; les hooks et l'adaptateur ne le lisent qu'après.
   */
  let authContext: Promise<TokenContext> | undefined;
  const tokenContext = () => {
    if (!authContext) throw new Error("Better Auth is not created yet.");
    return authContext;
  };

  /*
   * Escouade (#324) : la seule origine vers laquelle une déconnexion peut renvoyer le navigateur,
   * celle de ProConnect. Sans ProConnect configuré, aucune.
   */
  const logoutOrigin = proconnectOrigin(authConfig.proconnect?.domain);

  const auth = betterAuth({
    /*
     * Escouade (#324) : routes de Better Auth fermées, qui répondent 404.
     *
     * `/get-access-token` et `/refresh-token` rendent à la personne connectée les jetons de son compte
     * chez le fournisseur : jeton d'accès, id_token, et pour la seconde le jeton de rafraîchissement
     * en clair. Ni l'application, ni l'application de bureau, ni les agents ne les appellent : le
     * serveur lit ces jetons lui-même, par l'adaptateur (`auth/entra.ts`). Fermées pour le navigateur
     * seulement : `auth.api.*`, côté serveur, les garde.
     *
     * Escouade (#345) : `/account-info` aussi. Elle ne rend pas de jeton, mais rafraîchit le jeton
     * d'accès et appelle le UserInfo du fournisseur à la demande de la personne connectée. Rien ne
     * l'appelle, ni dans `app/`, ni dans `extension/`, ni dans les `agent-*`.
     */
    disabledPaths: ["/get-access-token", "/refresh-token", "/account-info"],
    /*
     * A sign-out ends the Recorders before Better Auth ends the session, here rather than in the session's delete hook
     * below: the sign-out route goes on when deleting the session throws (it logs, clears the cookie and answers
     * success), so only a refusal made before it starts reaches the person. The session is the one the route itself
     * would end, found the way it finds it (the signed cookie, then the row, expired or not).
     */
    hooks: {
      before: createAuthMiddleware(async (context) => {
        if (context.path !== "/sign-out") return;
        /*
         * Escouade (#324) : la session est lue à chaque déconnexion, Recorders ou non. Better Auth
         * la supprime avant de calculer l'adresse de déconnexion du fournisseur ; le hook `after`
         * a besoin de savoir par quel fournisseur elle avait été ouverte (sign-in-provider.ts).
         */
        const token = await context.getSignedCookie(
          context.context.authCookies.sessionToken.name,
          context.context.secret,
        );
        const found = token
          ? await context.context.internalAdapter.findSession(token)
          : null;
        if (found) {
          noteClosingSession(context, {
            signInProvider: (
              found.session as { signInProvider?: string | null }
            ).signInProvider,
          });
          await endRecordersOrRefuse(found.session.userId, "/sign-out");
        }
        /*
         * Escouade (#4) : ce que l'adresse de `end_session_endpoint` emporte, fixé ici et jamais
         * repris du navigateur.
         * - `state`, que ProConnect exige, tiré à chaque déconnexion.
         * - `callbackURL` vidé : Better Auth 1.7.1 en ferait la `post_logout_redirect_uri` à la
         *   place de celle de la configuration (`<adresse de l'application>/sign`, que ProConnect
         *   compare au caractère près). Vide, il est ignoré. Le retirer, ou le mettre à `undefined`
         *   ou `null`, ne suffirait pas : Better Auth fusionne ce corps avec celui du navigateur
         *   (`defu`), qui garde alors la valeur envoyée.
         */
        return {
          context: {
            body: {
              ...(context.body ?? {}),
              state: logoutState(),
              callbackURL: "",
            },
          },
        };
      }),
      /*
       * Escouade (#324) : une déconnexion acceptée demande au navigateur d'oublier ce que cette
       * adresse lui a laissé (`Clear-Site-Data`, voir `SIGN_OUT_CLEAR_SITE_DATA`), qu'elle ait eu une
       * session à fermer ou non. Celle que le hook d'avant refuse ne vient jamais ici : la personne
       * reste connectée. Sur la seule route `/sign-out` : ailleurs, `/get-session` compris, que
       * l'application appelle à chaque chargement, l'en-tête viderait le navigateur à chaque page.
       */
      after: createAuthMiddleware(async (context) => {
        if (context.path !== "/sign-out") return;
        context.setHeader("Clear-Site-Data", SIGN_OUT_CLEAR_SITE_DATA);
        /*
         * Escouade (#324) : l'adresse de déconnexion que Better Auth a rendue n'est suivie que pour
         * une session ouverte par ProConnect (ou d'avant la colonne), et seulement si elle est chez
         * ProConnect (`providerLogoutDecision`). Sinon la réponse est celle d'une déconnexion sans
         * fournisseur : `{ success: true }`, et pas de `Location` quand le navigateur n'a pas
         * envoyé `disableRedirect`.
         */
        const returned = context.context.returned as
          | { url?: unknown }
          | null
          | undefined;
        const url =
          returned &&
          typeof returned === "object" &&
          typeof returned.url === "string"
            ? returned.url
            : undefined;
        if (!url) return;
        const decision = providerLogoutDecision({
          session: closingSession(context),
          url,
          proconnectOrigin: logoutOrigin,
        });
        if (decision === "follow") return;
        if (decision === "outside-proconnect") {
          /*
           * Une session qui aurait dû partir chez ProConnect, retenue parce que l'adresse n'y est
           * pas : la session ProConnect de la personne reste ouverte. Écrit pour que l'exploitant le
           * voie (un `end_session_endpoint` sur un autre hôte que `PROCONNECT_DOMAIN`, par exemple).
           * L'origine seule : l'adresse entière porte l'id_token.
           */
          console.error(
            JSON.stringify({
              type: "provider-logout-outside-proconnect",
              origin: logoutAddressOrigin(url),
              expected: logoutOrigin ?? null,
              note: "A provider logout address outside ProConnect's origin was not followed; the person's session at that provider stays open.",
            }),
          );
        }
        context.context.responseHeaders?.delete("location");
        return context.json({ success: true });
      }),
    },
    user: {
      additionalFields: {
        preferences: {
          type: "json",
          required: false,
          // Settings validates and patches this field for both SSO and single-user mode.
          input: false,
        },
        /*
         * Directory groups, written by SCIM's projection (scim.ts) and read by the per-group
         * capability switches and network policies. Never accepted from a sign-in request.
         */
        groups: {
          type: "string[]",
          required: false,
          input: false,
        },
      },
      validateUserInfo: async ({ user, source }, endpoint) => {
        // Escouade (#4) : le siret et l'idp_id de ProConnect, pour la ligne `session.signed_in`.
        noteProConnectSignIn(source, endpoint);
        // Escouade (#324) : le fournisseur, écrit sur la session que cette connexion va créer.
        noteSignInProvider(source, endpoint);
        const verdict = await decideSignInMethod({
          method: source.method,
          email: typeof user.email === "string" ? user.email : undefined,
          ssoRequired: async () =>
            (await enterpriseStore.settings()).ssoRequired,
          initialAdminEmails: authConfig.initialAdminEmails,
        });
        if (verdict === "allow") return;
        const provider = source.oauth?.providerId ?? source.method;
        if (verdict === "break_glass") {
          await record(auditStore, {
            eventType: "session.break_glass",
            targetType: "person",
            payload: {
              email: user.email,
              provider,
              action: source.action,
              reason:
                "SSO is required, and this address is named in INITIAL_ADMIN_EMAILS, so it was let in another way",
            },
          });
          return;
        }
        await record(auditStore, {
          eventType: "session.refused",
          targetType: "person",
          payload: {
            email: user.email,
            provider,
            reason: "SSO is required on this deployment",
          },
        });
        return {
          error: SIGN_IN_REFUSAL_CODES.ssoRequired,
          errorDescription: SSO_REQUIRED_MESSAGE,
        };
      },
    },
    session: {
      additionalFields: {
        /*
         * Escouade (#324) : par quel fournisseur la session a été ouverte (sign-in-provider.ts),
         * colonne `sessions.sign_in_provider`. Écrit par le hook de création de la session, jamais
         * pris dans une requête : `/update-session` refuse ce champ.
         */
        signInProvider: {
          type: "string",
          required: false,
          input: false,
        },
      },
    },
    baseURL: authConfig.baseUrl,
    /*
     * Escouade (#469) : un refus pendant le retour d'un fournisseur revient à la page de connexion
     * de l'application, avec son code (`/sign?error=<code>`), et non plus à la page d'erreur de
     * Better Auth : en production (`NODE_ENV=production`), celle-ci renvoyait à `/?error=…`, que rien
     * ne lisait, et la personne revoyait la page de connexion sans un mot.
     *
     * L'adresse vient de la configuration (`appUrl`), jamais de la requête : ce réglage n'ouvre
     * aucune redirection. Une adresse d'erreur envoyée par le navigateur (`errorCallbackURL`) reste
     * contrôlée par Better Auth contre `trustedOrigins`, comme avant.
     */
    ...(config.appUrl
      ? { onAPIError: { errorURL: `${config.appUrl}/sign` } }
      : {}),
    secret: authConfig.secret,
    trustedOrigins: [...authConfig.trustedOrigins],
    /*
     * Escouade (#2026) : combien de connexions une même adresse IP peut commencer.
     *
     * En production, Better Auth refuse la quatrième demande en dix secondes sous `/sign-in`, une
     * règle faite pour les mots de passe. Aucun mot de passe ni code à deviner ne passe par ces deux
     * chemins. Or les agents d'un même bâtiment sortent souvent par une seule adresse, et toute
     * l'instance partage le même compte quand l'adresse n'est pas lisible. Le quatrième d'une salle de
     * formation était refusé.
     *
     * Une limite demeure, celle des autres routes de Better Auth. Tout autre chemin sous `/sign-in`
     * garde la règle stricte.
     */
    rateLimit: {
      customRules: {
        "/sign-in/social": SIGN_IN_START_LIMIT,
        "/sign-in/sso": SIGN_IN_START_LIMIT,
      },
    },
    /*
     * Wrapped, so a company's client secret is ciphertext in the column.
     *
     * The SSO plugin writes `oidc_config` and `saml_config` as plaintext JSON, and the client secret
     * for a customer's directory is inside them. Every other secret this deployment keeps goes
     * through `KEY_ENCRYPTION_KEY`; these two were the exception. See encrypt-sso-config.ts.
     *
     * Escouade (#324) : et l'id_token des comptes rendu en clair à la lecture (id-token.ts), chiffré
     * à l'écriture par les hooks `account` plus bas.
     */
    database: decryptIdTokensOnRead(
      encryptSsoConfig(
        drizzleAdapter(database, {
          provider: "pg",
          usePlural: true,
          schema: {
            users,
            sessions,
            accounts,
            verifications,
            ssoProviders,
            auditEvents,
            scimConnectionBindings,
            scimIdentityTombstones,
            scimSubjects,
            scimUsers,
            scimProjectionGrants,
            scimGroups,
            scimGroupMembers,
          },
          // The SCIM plugin needs interactive transactions; nothing else here asked for them.
          transaction: Boolean(scimPluginOptions),
        }),
        config.keyEncryptionKey,
      ),
      tokenContext,
    ),
    account: {
      /*
       * The provider's access and refresh tokens, encrypted at rest.
       *
       * Better Auth's own mechanism, which uses `BETTER_AUTH_SECRET` rather than
       * `KEY_ENCRYPTION_KEY`. Deliberately theirs: it encrypts on the way into storage and decrypts
       * on the way out, in the one place that knows every path a token takes, and hand-rolling that
       * inside somebody else's storage layer is how rows become permanently unreadable. It also
       * tolerates the plaintext already in the column, so switching it on does not invalidate the
       * accounts of everybody who has already signed in.
       *
       * Escouade (#324) : l'id_token, que cette option laisse en clair, est chiffré de la même façon
       * par les hooks `account` plus bas (id-token.ts).
       */
      encryptOAuthTokens: true,
    },
    plugins,
    socialProviders: {
      ...(authConfig.google ? { google: authConfig.google } : {}),
      ...(authConfig.microsoft
        ? {
            microsoft: {
              clientId: authConfig.microsoft.clientId,
              clientSecret: authConfig.microsoft.clientSecret,
              tenantId: authConfig.microsoft.tenantId,
              mapProfileToUser: mapEntraProfile,
              verifyIdToken: async (token: string) =>
                options.vouchesForMicrosoftToken?.(token) ?? false,
            },
          }
        : {}),
    },
    databaseHooks: {
      /*
       * Escouade (#324) : l'id_token chiffré avant d'atteindre la base, à chaque écriture d'un compte
       * (id-token.ts). Ici plutôt que dans l'adaptateur : la première connexion d'une personne crée
       * son compte dans une transaction, qui passe à côté de l'adaptateur enveloppé, pas de ces hooks.
       */
      account: {
        create: {
          before: async (account, context) => {
            await refuseIssuerConflict(account, context);
            const data = await sealIdToken(account, tokenContext);
            return data ? { data } : undefined;
          },
        },
        update: {
          before: async (account) => {
            const data = await sealIdToken(account, tokenContext);
            return data ? { data } : undefined;
          },
        },
      },
      user: {
        create: {
          /*
           * Refuse before the account exists.
           *
           * Somebody removed and then signing in again would otherwise arrive as a brand-new person
           * with a fresh id, no role and no memory of having been removed, which is why the deny
           * list is keyed on the address rather than the id.
           */
          before: async (user, context) => {
            /*
             * Asked before the deny list because it needs no query, and before the account exists
             * because an address this deployment does not admit must not leave a user row behind.
             */
            if (
              !emailDomainAllowed(user.email, authConfig.allowedEmailDomains)
            ) {
              await record(auditStore, {
                eventType: "session.refused",
                targetType: "person",
                payload: {
                  email: user.email,
                  reason: "email domain not admitted by this deployment",
                },
              });
              throw domainRefusal();
            }
            /*
             * Escouade (#633) : la liste d'adresses, au même moment et pour la même raison : une
             * adresse hors de la liste ne laisse aucune ligne derrière elle.
             */
            if (!emailAddressAllowed(user.email, authConfig.allowedEmails)) {
              await record(auditStore, {
                eventType: "session.refused",
                targetType: "person",
                payload: {
                  email: user.email,
                  reason: "email address not admitted by this deployment",
                },
              });
              throw addressRefusal();
            }
            if (await isRevoked?.(user.email)) {
              // The row a removed person coming back produces. Nothing else records the attempt:
              // no user row is written and no session exists to look at afterwards.
              await record(auditStore, {
                eventType: "session.refused",
                targetType: "person",
                payload: {
                  email: user.email,
                  reason: "access removed by an administrator",
                },
              });
              throw accessRemovedRefusal();
            }
            /*
             * Escouade (#459) : cette requête crée cette personne. Si son compte est ensuite refusé
             * (`refuseIssuerConflict`), sa ligne ne reste pas sans compte.
             */
            noteCreatingUser(context, user.email);
            return { data: user };
          },
          after: async (user, context) => {
            /*
             * Who is an administrator is decided by email, not by which provider signed them in. A
             * deployment mid-migration has the same person arriving through Entra one week and
             * Okta the next, and they are the same person to this list.
             */
            await seedRole(
              database,
              user.id,
              user.email,
              authConfig.initialAdminEmails,
            );
            if (context?.path?.startsWith("/scim")) {
              await recordProvisioned(scimDeps, user);
            }
          },
        },
      },
      session: {
        create: {
          /*
           * And again for somebody who already has an account. The user hook above only fires for a
           * new one, so without this a removed person signs straight back in.
           */
          before: async (session, context) => {
            const [user] = await database
              .select({ email: users.email })
              .from(users)
              .where(eq(users.id, session.userId))
              .limit(1);
            /*
             * And again for an account that already exists, for the reason the deny list is checked
             * twice: the user hook fires only for a new one, so a domain later removed from the
             * list would otherwise keep admitting everybody who had already signed in once.
             */
            if (
              user &&
              !emailDomainAllowed(user.email, authConfig.allowedEmailDomains)
            ) {
              await record(auditStore, {
                eventType: "session.refused",
                targetType: "person",
                targetId: session.userId,
                actorUserId: session.userId,
                payload: {
                  email: user.email,
                  reason: "email domain not admitted by this deployment",
                },
              });
              throw domainRefusal();
            }
            /*
             * Escouade (#633) : et la liste d'adresses, pour une personne déjà venue. Retirée de la
             * liste puis le serveur redémarré, elle est refusée ici à sa connexion suivante ; une
             * session ouverte avant reste ouverte, jusqu'au retrait de son accès.
             */
            if (
              user &&
              !emailAddressAllowed(user.email, authConfig.allowedEmails)
            ) {
              await record(auditStore, {
                eventType: "session.refused",
                targetType: "person",
                targetId: session.userId,
                actorUserId: session.userId,
                payload: {
                  email: user.email,
                  reason: "email address not admitted by this deployment",
                },
              });
              throw addressRefusal();
            }
            if (user && (await isRevoked?.(user.email))) {
              await record(auditStore, {
                eventType: "session.refused",
                targetType: "person",
                targetId: session.userId,
                actorUserId: session.userId,
                payload: {
                  email: user.email,
                  reason: "access removed by an administrator",
                },
              });
              throw accessRemovedRefusal();
            }
            /*
             * Escouade (#324) : le fournisseur de la connexion, retenu par `validateUserInfo` dans
             * la même requête. Une session ouverte par un chemin qui n'y passerait pas garderait la
             * colonne vide.
             */
            const signInProvider = signInProviderFor(context);
            return {
              data: signInProvider ? { ...session, signInProvider } : session,
            };
          },
          after: async (session, context) => {
            await stampSignIn(database, session.userId, session.createdAt);

            /*
             * The configured floor, re-applied on every sign-in. Editing the list has to mean
             * something for people already in the table, or adding yourself after you first signed
             * in silently does nothing. Only promotes, and only addresses the list names: everybody
             * else's role belongs to the admin screen.
             */
            const promoted = await applyConfiguredAdmin(
              database,
              session.userId,
              authConfig.initialAdminEmails,
            );

            const [user] = await database
              .select({ email: users.email })
              .from(users)
              .where(eq(users.id, session.userId))
              .limit(1);

            /*
             * The promotion, on the trail.
             *
             * The floor is applied silently by design, which meant anybody who could edit
             * `INITIAL_ADMIN_EMAILS` made themselves an administrator and nothing anywhere said so.
             * Written only when the role actually changed, so a returning administrator does not
             * produce one of these on every sign-in.
             */
            if (promoted) {
              await record(auditStore, {
                eventType: "person.admin_by_configuration",
                targetType: "person",
                targetId: session.userId,
                actorUserId: session.userId,
                payload: {
                  email: user?.email,
                  reason:
                    "this address is named in INITIAL_ADMIN_EMAILS, so the configuration granted it",
                },
              });
            }

            await record(auditStore, {
              eventType: "session.signed_in",
              targetType: "person",
              targetId: session.userId,
              actorUserId: session.userId,
              /*
               * Escouade (#4) : par ProConnect, la structure (`siret`) et le fournisseur d'identité
               * (`idp_id`) par lesquels l'agent est arrivé, tels que ProConnect les a rendus.
               */
              payload: {
                email: user?.email,
                ...proconnectSignInAudit(context),
              },
            });
          },
        },
        delete: {
          /*
           * Every other way a live session ends: signing out everywhere (`/revoke-sessions`), ending one session or
           * all the others (`/revoke-session`, `/revoke-other-sessions`), a password reset or change that signs out
           * other sessions, the directory deactivating the person (SCIM), the identity provider's single logout,
           * another account proving the address. Better Auth deletes sessions through this hook on every one of them.
           * Before the delete, so a refusal leaves the session where it was and the caller is told. Not a sign-out,
           * whose Recorders ended in the hook above, and not a session Better Auth finds expired and tidies away:
           * nobody ended that one, and a Recorder lasts its own lifetime.
           */
          before: async (session, context) => {
            if (context?.path === "/sign-out") return;
            if (new Date(session.expiresAt).getTime() <= Date.now()) return;
            await endRecordersOrRefuse(
              session.userId,
              context?.path ?? "sessions-ended",
            );
          },
        },
      },
    },
  });
  authContext = auth.$context as unknown as Promise<TokenContext>;
  return auth;
}

/**
 * How long a session here lasts unused, in milliseconds: Better Auth's `session.expiresIn` as this instance resolved it.
 * OpenBot sets none, so it is Better Auth's own default, and it is read rather than restated so the two cannot drift.
 * Better Auth moves a session's expiry to this long from now whenever it is used (at most once per `updateAge`).
 */
export async function sessionLifetimeMs(
  auth: ReturnType<typeof createAuth>,
): Promise<number> {
  return (await auth.$context).sessionConfig.expiresIn * 1_000;
}

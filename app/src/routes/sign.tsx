import { de } from "@openbot/shared/elision";
import { SIGN_IN_REFUSAL_CODES } from "@openbot/shared/sign-in-refusals";
import { useQuery } from "@tanstack/react-query";
import { createFileRoute, redirect } from "@tanstack/react-router";
import { motion, useReducedMotion } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import { ProviderLogo } from "@/components/auth/provider-logo";
import { EscouadeLogo } from "@/components/layout/escouade-logo";
import { Button } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  providerName,
  signInWith,
  signInWithEmailDomain,
} from "@/lib/auth/client";
import {
  resumeUrlFor,
  searchWithoutRefusal,
  signPageUrlFor,
  verifierPathFor,
} from "@/lib/auth/resume";
import { sessionJustEnded } from "@/lib/auth/return-page";
import { appConfig } from "@/lib/generated/application-config";
import { t } from "@/lib/i18n";
import {
  signInRefusalForPerson,
  signInRefusalIs,
} from "@/lib/i18n/sign-in-refusals";
import { searchTextEntry } from "@/lib/search-text";
import {
  type AuthProviderId,
  authProvidersQueryOptions,
  currentUserQueryOptions,
} from "../lib/auth/queries";

const EASE_OUT = [0.23, 1, 0.32, 1] as const;

const ENTRANCE_SECONDS = 0.4;
const ENTRANCE_STAGGER_SECONDS = 0.08;
const ENTRANCE_OFFSET = "translateY(12px)";

/**
 * Escouade (#943) : ce qui empêche d'envoyer l'adresse du compte professionnel, lu dans la validité
 * que le navigateur tient du champ (`required`, `type="email"`) : vide, ou pas une adresse.
 */
type EmailProblem = "missing" | "format";

function emailProblemOf(validity: ValidityState): EmailProblem | null {
  if (validity.valueMissing) return "missing";
  if (validity.typeMismatch) return "format";
  return null;
}

function emailProblemText(problem: EmailProblem): string {
  return problem === "missing"
    ? t(
        "Erreur : saisissez votre adresse de courriel professionnelle.",
        "Error: enter your work email.",
      )
    : t(
        "Erreur : ce n'est pas une adresse de courriel. Écrivez-la en entier, par exemple vous@administration.exemple.fr.",
        "Error: this isn't an email address. Write it in full, for example you@company.com.",
      );
}

export const Route = createFileRoute("/sign")({
  /*
   * `?flow_id=` is the handle a brokered authorization arrived with, sent here when its session had
   * lapsed. It is a value to carry back, never a place to go: see `resumeUrlFor`.
   *
   * READ AS TEXT WHATEVER THE ROUTER PARSED IT INTO, which is what `searchText` is for: a handle
   * made of digits arrives here as a number and a JSON-shaped one as an object, so a `typeof`
   * guard would drop the correlation for whichever handles the vendor's generator happens to emit
   * — working in testing and losing the return leg's binding in production.
   *
   * The key is omitted rather than set to undefined, for the reason the connected-accounts screen
   * gives for `?connected=`: present-but-undefined makes `search` a required prop on every Link to
   * this route, which is a lot of ripple for a parameter only the verifier sets.
   *
   * Escouade (#469) : `?error=` est le code d'une connexion refusée, posé par le serveur au retour du
   * fournisseur (`onAPIError.errorURL`, `server/src/auth/index.ts`). Lu comme du texte pour la même
   * raison, et seulement pour choisir une phrase de `signInRefusalForPerson` : jamais écrit à l'écran,
   * pas plus que `error_description`.
   */
  validateSearch: (
    search: Record<string, unknown>,
  ): { flow_id?: string; error?: string } => ({
    ...searchTextEntry("flow_id", search.flow_id),
    ...searchTextEntry("error", search.error),
  }),
  beforeLoad: async ({ context, search }) => {
    const user = await context.queryClient.ensureQueryData(
      currentUserQueryOptions(),
    );
    if (user) {
      /*
       * Signed in already, so the handle has nowhere to be lost between here and the verifier.
       *
       * `href` rather than `to` because the verifier is an API path, not a router route — and
       * `reloadDocument` because of what follows from that. A redirect the router is left to
       * handle is a navigation INSIDE the app: it resolves the href against the route tree, finds
       * nothing (there is no route for `/api/…`, and there cannot be — the verifier is served by
       * the server, not this build), and `__root.tsx` sends an address it does not know home. The
       * person who was part-way through connecting an app would be dropped on the home screen with
       * the authorization they started abandoned and nothing said about it, because no request for
       * the verifier was ever made. `reloadDocument` makes this a document navigation, which is
       * the only kind that leaves the app and therefore the only kind that arrives.
       */
      const verifier = verifierPathFor(search.flow_id);
      throw verifier
        ? redirect({ href: verifier, reloadDocument: true })
        : redirect({ to: "/" });
    }
    // Loaded here so the screen paints with its buttons rather than painting empty and then
    // growing them, which reads as "no providers" for exactly as long as the request takes.
    await context.queryClient.ensureQueryData(authProvidersQueryOptions());
  },
  component: SignScreen,
});

function SignScreen() {
  const { flow_id: flowId, error: refusal } = Route.useSearch();
  // Which provider is being opened, rather than whether one is: with three buttons, a single
  // boolean would put "Opening…" on all of them.
  const [opening, setOpening] = useState<AuthProviderId | "sso" | null>(null);
  // Escouade (#469) : revenue d'un refus, la personne lit pourquoi, jusqu'à sa prochaine tentative.
  const [error, setError] = useState<string | null>(() =>
    signInRefusalForPerson(refusal),
  );
  /*
   * Escouade (#510, revue de la PR 515) : le code du refus lu à l'ouverture, tant que sa phrase est
   * affichée. Gardé ici, et non relu dans `refusal` : `@tanstack/history` prévient le routeur de
   * chaque `history.replaceState`, et le routeur relit l'adresse. Une fois `error` retiré (plus bas),
   * `refusal` redevient vide, alors que la phrase reste affichée. La prochaine tentative remplace la
   * phrase, et ce code avec elle.
   */
  const [shownRefusal, setShownRefusal] = useState(refusal);
  // Escouade (#2029) : lu à l'ouverture. Un refus au retour du fournisseur a sa propre phrase.
  const [sessionEnded] = useState(sessionJustEnded);
  const { data: options } = useQuery(authProvidersQueryOptions());
  const providers = options?.providers ?? [];
  const [email, setEmail] = useState("");
  const emailId = useId();
  /*
   * Escouade (#943) : le bouton du compte professionnel reste actif, champ vide compris (Modern Web
   * Guidance, `forms` et `required-field-feedback`). Un bouton grisé ne disait pas pourquoi, un
   * lecteur d'écran pouvait le sauter, et la personne ne lisait aucune erreur. L'envoi d'un champ vide
   * ou d'une adresse mal formée est refusé ici, et l'erreur se dit sous le champ : `aria-invalid`, et
   * le lien `aria-describedby` vers la phrase tant qu'elle est affichée. `noValidate` sur le
   * formulaire : la phrase est celle de l'interface, dans sa langue, et pas la bulle du navigateur.
   * L'erreur reste tant que le problème qu'elle nomme demeure : elle part à la frappe qui le règle
   * (`forms` : on efface à la saisie, on n'accuse pas pendant la frappe).
   */
  const emailRef = useRef<HTMLInputElement>(null);
  const emailErrorId = useId();
  const [emailProblem, setEmailProblem] = useState<EmailProblem | null>(null);
  /*
   * L'erreur se fait entendre par le focus : renvoyé au champ après un envoi refusé, il lit son nom,
   * « invalide » et la phrase. Envoyé par Entrée depuis le champ, le focus y est déjà et ne relit rien :
   * la phrase passe alors par cette région polie, vidée puis remplie un instant après, pour qu'un
   * deuxième essai se fasse entendre lui aussi.
   */
  const [emailAnnounced, setEmailAnnounced] = useState("");
  const announceTimer = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  useEffect(() => () => clearTimeout(announceTimer.current), []);

  function showEmailProblem(field: HTMLInputElement, problem: EmailProblem) {
    setEmailProblem(problem);
    clearTimeout(announceTimer.current);
    setEmailAnnounced("");
    if (field.ownerDocument.activeElement !== field) {
      field.focus();
      return;
    }
    announceTimer.current = setTimeout(
      () => setEmailAnnounced(emailProblemText(problem)),
      500,
    );
  }

  function clearEmailProblem() {
    setEmailProblem(null);
    clearTimeout(announceTimer.current);
    setEmailAnnounced("");
  }

  function changeEmail(field: HTMLInputElement) {
    setEmail(field.value);
    if (emailProblem === null) return;
    if (emailProblemOf(field.validity) === emailProblem) return;
    clearEmailProblem();
  }

  /*
   * Escouade (#510) : la phrase lue, le refus quitte l'adresse, sans recharger la page. Recharger la
   * page ou la garder en favori ne fait plus relire un refus passé. Seuls `error` et
   * `error_description` partent ; `flow_id` et les autres paramètres restent tels qu'ils étaient
   * écrits (`searchWithoutRefusal`). L'état de l'historique est gardé : le routeur y tient sa place.
   * La phrase, elle, reste affichée jusqu'à la prochaine tentative.
   */
  useEffect(() => {
    if (refusal === undefined) return;
    const { pathname, search, hash } = window.location;
    const kept = searchWithoutRefusal(search);
    if (kept === search) return;
    window.history.replaceState(
      window.history.state,
      "",
      `${pathname}${kept}${hash}`,
    );
  }, [refusal]);

  /** Une nouvelle tentative : la phrase d'avant, refus compris, s'efface. */
  function startAttempt() {
    setError(null);
    setShownRefusal(undefined);
  }

  /*
   * Escouade (#510) : refusée pendant une autorisation en cours, la personne revient ici avec son
   * `flow_id`, et peut la reprendre en se reconnectant. Rien sans handle utilisable.
   */
  const refusalReturn = () => signPageUrlFor(window.location.origin, flowId);

  /**
   * Sign in through whichever identity provider covers this address.
   *
   * No password is asked for and none is checked here: only the part after the @ is used, to decide
   * which registered provider to hand somebody to.
   */
  async function handleDomainSignIn(submission: React.FormEvent) {
    submission.preventDefault();
    const field = emailRef.current;
    const problem = field ? emailProblemOf(field.validity) : null;
    if (field && problem) {
      showEmailProblem(field, problem);
      return;
    }
    clearEmailProblem();
    startAttempt();
    setOpening("sso");

    try {
      await signInWithEmailDomain(
        email,
        undefined,
        resumeUrlFor(window.location.origin, flowId),
        refusalReturn(),
      );
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : t(
              "Aucune connexion d'organisation n'est configurée pour cette adresse.",
              "No company sign-in is set up for that address.",
            ),
      );
      setOpening(null);
    }
  }

  async function handleSignIn(provider: AuthProviderId) {
    startAttempt();
    setOpening(provider);

    try {
      await signInWith(
        provider,
        undefined,
        resumeUrlFor(window.location.origin, flowId),
        refusalReturn(),
      );
    } catch (caughtError) {
      setError(
        caughtError instanceof Error
          ? caughtError.message
          : t(
              `Impossible d'ouvrir la connexion ${providerName(provider)}. Réessayez.`,
              `Couldn't open ${providerName(provider)} sign-in. Try again.`,
            ),
      );
      setOpening(null);
    }
  }

  const providerButtons = (
    <div className="flex flex-col gap-2">
      {providers.map((provider) => (
        /*
         * Every provider gets the same button, and it is the light-themed outline one
         * rather than the app's filled primary. Google's guidelines require their button be
         * at least as prominent as any other sign-in option and specify its fill and
         * stroke, so making one provider the loud one would break that for the others. The
         * same size and weight throughout is also the honest presentation: a deployment
         * that configured three has three, and none of them is the recommended one.
         */
        <Button
          className="h-10 w-full justify-start gap-3 px-3 tracking-tight"
          disabled={opening !== null}
          key={provider}
          onClick={() => handleSignIn(provider)}
          size="lg"
          variant="outline"
        >
          <ProviderLogo provider={provider} />
          {/* Centred against the button, not against the space left of the mark. */}
          <span className="flex-1 text-center">
            {opening === provider
              ? t(
                  `Ouverture ${de(providerName(provider))}…`,
                  `Opening ${providerName(provider)}…`,
                )
              : t(
                  `S'identifier avec ${providerName(provider)}`,
                  `Continue with ${providerName(provider)}`,
                )}
          </span>
          {/* Balances the mark so the label sits in the middle of the button. */}
          <span aria-hidden="true" className="size-[18px]" />
        </Button>
      ))}
    </div>
  );

  const prefersReducedMotion = useReducedMotion();
  const hidden = {
    opacity: 0,
    ...(prefersReducedMotion ? {} : { transform: ENTRANCE_OFFSET }),
  };
  const shown = {
    opacity: 1,
    ...(prefersReducedMotion ? {} : { transform: "translateY(0px)" }),
  };

  return (
    <div className="flex flex-col h-dvh w-full items-center justify-center -mt-12">
      <motion.div
        animate="shown"
        className="flex-1 flex w-full max-w-82 flex-col items-center justify-center p-4"
        initial="hidden"
        variants={{
          hidden: {},
          shown: { transition: { staggerChildren: ENTRANCE_STAGGER_SECONDS } },
        }}
      >
        {/*
         * Escouade (#184, spec 10 §1) : le logo, à la place de l'orbe d'OpenBot. Il ne s'anime pas ;
         * il entre avec la page, et ce mouvement s'arrête sous `prefers-reduced-motion`. Décoratif :
         * le titre dit le nom du produit.
         */}
        <motion.div
          transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
          variants={{ hidden, shown }}
          className="flex items-center justify-center"
        >
          <EscouadeLogo size={56} />
        </motion.div>
        <motion.h1
          className="text-2xl font-medium tracking-tight text-center mt-8"
          transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
          variants={{ hidden, shown }}
        >
          {t("Se connecter à", "Sign in to")} {appConfig.brand.productName}
        </motion.h1>
        <motion.div
          className="mt-8 w-full"
          transition={{ duration: ENTRANCE_SECONDS, ease: EASE_OUT }}
          variants={{ hidden, shown }}
        >
          {sessionEnded && !error ? (
            <p
              className="mb-3 text-center text-sm text-muted-foreground"
              role="status"
            >
              {t(
                "Votre session a pris fin. Reconnectez-vous pour revenir à votre page.",
                "Your session has ended. Sign in again to go back to your page.",
              )}
            </p>
          ) : null}
          {/*
           * Escouade (#510) : revenue du refus `sso_required`, l'alerte dit déjà tout ce que dit ce
           * bandeau, et précise que ce fournisseur-là n'est pas admis : le bandeau s'efface tant
           * qu'elle est affichée.
           */}
          {options?.ssoRequired &&
          !signInRefusalIs(shownRefusal, SIGN_IN_REFUSAL_CODES.ssoRequired) ? (
            <p className="mb-3 text-center text-sm text-muted-foreground">
              {t(
                "Votre organisation vous demande de vous connecter avec votre compte professionnel.",
                "Your organization requires you to sign in with your company account.",
              )}
            </p>
          ) : null}
          {providers.length > 0 && !options?.ssoRequired ? (
            providerButtons
          ) : options?.sso || options?.ssoRequired ? null : (
            <p className="text-center text-sm text-muted-foreground">
              {t(
                "La connexion n'est pas encore configurée. L'administrateur doit d'abord la configurer.",
                "Sign-in isn't set up yet. An admin has to set it up first.",
              )}
            </p>
          )}
          {/*
           * The way in for a company that runs its own identity provider.
           *
           * Below the buttons, because a deployment with both has more people arriving through the
           * buttons: the registered providers are for the companies whose IdP was added by hand.
           */}
          {options?.sso ? (
            <form className="mt-3" noValidate onSubmit={handleDomainSignIn}>
              {providers.length > 0 ? (
                <div className="mb-3 flex items-center gap-3">
                  <Separator className="flex-1" />
                  <span className="text-muted-foreground text-xs">
                    {t("ou", "or")}
                  </span>
                  <Separator className="flex-1" />
                </div>
              ) : null}
              {/*
               * Escouade (#720) : une étiquette visible, liée au champ par `htmlFor`. Le texte
               * d'exemple seul ne nommait pas le champ pour un lecteur d'écran, et il s'efface dès
               * la première lettre tapée.
               */}
              <Field data-invalid={emailProblem ? true : undefined}>
                <FieldLabel htmlFor={emailId}>
                  {t("Adresse de courriel professionnelle", "Work email")}
                </FieldLabel>
                <Input
                  aria-describedby={emailProblem ? emailErrorId : undefined}
                  // `false` écrit, et non absent : Firefox et Safari disent invalide un champ requis
                  // vide dès l'ouverture de la page (Modern Web Guidance, `accessible-error-announcement`).
                  aria-invalid={emailProblem !== null}
                  autoComplete="email"
                  id={emailId}
                  name="email"
                  onChange={(event) => changeEmail(event.currentTarget)}
                  placeholder={t(
                    "vous@administration.exemple.fr",
                    "you@company.com",
                  )}
                  ref={emailRef}
                  required
                  spellCheck={false}
                  type="email"
                  value={email}
                />
                {emailProblem ? (
                  <p className="text-sm text-destructive" id={emailErrorId}>
                    {emailProblemText(emailProblem)}
                  </p>
                ) : null}
              </Field>
              <p aria-live="polite" className="sr-only">
                {emailAnnounced}
              </p>
              {/*
               * 12 px au-dessus du bouton, plus que les 8 px entre l'étiquette, le champ et son
               * erreur : le rythme de `openbot-screen-layout` (« Controls stacked inside a section »).
               * Grisé seulement pendant l'ouverture, contre un double envoi.
               */}
              <Button
                className="mt-3 h-10 w-full tracking-tight"
                disabled={opening !== null}
                size="lg"
                type="submit"
                variant="outline"
              >
                {opening === "sso"
                  ? t("Ouverture…", "Opening…")
                  : t(
                      "Continuer avec votre compte professionnel",
                      "Continue with your company account",
                    )}
              </Button>
            </form>
          ) : null}
          {/* The administrators' audited break-glass while SSO is required; everybody else is refused. */}
          {options?.ssoRequired && providers.length > 0 ? (
            <details className="mt-4 text-sm">
              <summary className="cursor-pointer text-center text-muted-foreground">
                {t("Connexion de l'administrateur", "Admin sign-in")}
              </summary>
              <div className="mt-3">{providerButtons}</div>
            </details>
          ) : null}
          {error ? (
            <p className="mt-3 text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </motion.div>
      </motion.div>
    </div>
  );
}

import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { PageShell } from "@/components/layout/page-shell";
import { SignInForm } from "@/components/passwords/sign-in-form";
import { t } from "@/lib/i18n";
import {
  reasonInBotWords,
  signInRequestQueryOptions,
} from "@/lib/passwords/queries";
import { SCREEN_ID } from "@/lib/screen-focus";

/**
 * The private sign-in form, on a page of its own.
 *
 * Its own route, outside the chat layout, because this is where a link sent to Slack, SMS or a phone
 * lands: a person can answer a Bot that is working unattended without opening its conversation, and
 * nothing typed here is ever part of one.
 */
export const Route = createFileRoute("/_authed/sign-in/$requestId")({
  component: SignInPage,
});

function SignInPage() {
  const { requestId } = Route.useParams();
  const request = useQuery(signInRequestQueryOptions(requestId));
  return (
    <main id={SCREEN_ID}>
      <PageShell
        title={
          request.data
            ? t(
                `Se connecter à ${request.data.origin}`,
                `Sign in to ${request.data.origin}`,
              )
            : t("Se connecter", "Sign in")
        }
        description={
          // Escouade (#225) : la raison du modèle, comme les mots du collègue IA, pas comme une consigne.
          (request.data?.reason
            ? reasonInBotWords(request.data.reason, request.data.botName)
            : undefined) ??
          t(
            "Votre collègue IA doit se connecter pour continuer. Ce que vous saisissez ici va dans son navigateur, pas dans la conversation.",
            "Your Bot needs to sign in to continue. What you type here goes to its browser, not the conversation.",
          )
        }
      >
        <SignInForm requestId={requestId} />
      </PageShell>
    </main>
  );
}

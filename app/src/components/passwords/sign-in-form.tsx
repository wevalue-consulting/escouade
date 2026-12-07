import {
  IconKey,
  IconLock,
  IconPointer,
  IconShieldCheck,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { t } from "@/lib/i18n";
import {
  cancelSignInMutationOptions,
  confirmSavedLoginMutationOptions,
  finishSignInMutationOptions,
  submitSignInCodeMutationOptions,
  submitSignInMutationOptions,
  takeOverSignInMutationOptions,
} from "@/lib/passwords/mutations";
import {
  FINAL_SIGN_IN,
  grantLabel,
  signInRequestQueryOptions,
} from "@/lib/passwords/queries";
import { queryClient } from "@/query-client";

/**
 * The private sign-in form.
 *
 * Outside the conversation on purpose: what is typed here goes to the server in one request and from
 * there straight into the Bot's browser. It is never a chat message, a tool argument or a tool
 * result, so the model never sees it, and the transcript never holds it. The password lives in this
 * component's state until it is sent and is cleared the moment it is.
 *
 * Four answers: type a login, confirm a saved one, take over the browser, or decline.
 *
 * A verification code is never asked for here up front. If the site, once it has the password, sends
 * one, the server reports `code_required` and this form asks for that code alone, then sends it on
 * its own, cleared from state the same way.
 */
export function SignInForm({
  requestId,
  inDialog = false,
}: {
  requestId: string;
  /** Drawn in the chat's sign-in dialog rather than on the page of its own. */
  inDialog?: boolean;
}) {
  const request = useQuery({
    ...signInRequestQueryOptions(requestId),
    // Polled so a takeover finishing elsewhere, or the request expiring, shows here.
    refetchInterval: (query) =>
      query.state.data && FINAL_SIGN_IN.includes(query.state.data.status)
        ? false
        : 3_000,
  });
  const submit = useMutation(submitSignInMutationOptions(queryClient));
  const submitCode = useMutation(submitSignInCodeMutationOptions(queryClient));
  const confirmSaved = useMutation(
    confirmSavedLoginMutationOptions(queryClient),
  );
  const takeOver = useMutation(takeOverSignInMutationOptions(queryClient));
  const finish = useMutation(finishSignInMutationOptions(queryClient));
  const cancel = useMutation(cancelSignInMutationOptions(queryClient));
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [save, setSave] = useState(false);
  // Escouade (#225) : la case de l'accord, décochée par défaut, une par réponse.
  const [grantSaved, setGrantSaved] = useState(false);
  const [grantTyped, setGrantTyped] = useState(false);
  const id = useId();
  /*
   * In a dialog the sections stack in its body's own 16px rhythm. The 48px a page puts above each
   * section, to keep unrelated decisions apart, left the dialog mostly empty space above each heading.
   */
  const section = inDialog ? "mt-0" : undefined;

  if (request.isPending) return null;
  if (request.error)
    return (
      <p className="text-destructive text-sm" role="alert">
        {request.error.message}
      </p>
    );
  const data = request.data;
  const busy =
    submit.isPending ||
    submitCode.isPending ||
    confirmSaved.isPending ||
    takeOver.isPending ||
    finish.isPending ||
    cancel.isPending;
  const failure =
    submitCode.error ??
    submit.error ??
    confirmSaved.error ??
    takeOver.error ??
    finish.error ??
    cancel.error;

  if (FINAL_SIGN_IN.includes(data.status))
    return (
      <PageSection
        className={section}
        title={
          data.status === "signed_in"
            ? t("Connecté", "Signed in")
            : t("Fermée", "Closed")
        }
      >
        <p className="text-muted-foreground text-sm">
          {data.outcome ??
            t("Cette connexion est terminée.", "This sign-in has ended.")}
        </p>
      </PageSection>
    );

  if (data.status === "code_required")
    return (
      <PageSection
        className={section}
        title={t(
          "Saisissez le code de vérification",
          "Enter the verification code",
        )}
        description={t(
          "Le site a envoyé un code de vérification. Saisissez-le pour terminer la connexion.",
          "The site sent a verification code. Enter it to finish signing in.",
        )}
      >
        <form
          className="mt-4 flex flex-col gap-3"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            const value = code.trim();
            if (!value) return;
            submitCode.mutate(
              { id: requestId, code: value },
              // Cleared whatever happened: a code is good once, and a wrong one is retyped.
              { onSettled: () => setCode("") },
            );
          }}
        >
          <label className="flex flex-col gap-1 text-sm" htmlFor={`${id}-code`}>
            {t("Code de vérification", "Verification code")}
            <Input
              id={`${id}-code`}
              autoComplete="one-time-code"
              inputMode="numeric"
              name="code"
              required
              autoFocus
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </label>
          {failure || data.outcome ? (
            <p className="text-destructive text-sm" role="alert">
              {failure?.message ?? data.outcome}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => cancel.mutate(requestId)}
            >
              {t("Annuler", "Cancel")}
            </Button>
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => takeOver.mutate(requestId)}
            >
              <IconPointer />
              {t("Prendre la main pour terminer", "Take over to finish")}
            </Button>
            <Button size="sm" type="submit" disabled={busy || !code.trim()}>
              <IconShieldCheck />
              {submitCode.isPending
                ? t("Vérification…", "Checking…")
                : t("Terminer la connexion", "Finish signing in")}
            </Button>
          </div>
        </form>
      </PageSection>
    );

  if (data.status === "taken_over")
    return (
      <PageSection
        className={section}
        title={t("Se connecter soi-même", "Sign in by hand")}
        description={t(
          "Ouvrez le navigateur du collègue IA et connectez-vous vous-même. Choisissez ensuite « Je suis connecté » et le collègue IA reprend.",
          "Open the Bot's browser and sign in yourself. Then choose I've signed in and the Bot carries on.",
        )}
      >
        <div className="mt-4 flex flex-wrap justify-end gap-2">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => cancel.mutate(requestId)}
          >
            {t("Annuler", "Cancel")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            render={
              <Link to="/bot" search={{ agent: data.botId, watch: true }} />
            }
          >
            {t("Ouvrir le navigateur du collègue IA", "Open the Bot's browser")}
          </Button>
          <Button
            size="sm"
            disabled={busy}
            onClick={() => finish.mutate(requestId)}
          >
            {finish.isPending
              ? t("Finalisation…", "Finishing…")
              : t("Je suis connecté", "I've signed in")}
          </Button>
        </div>
        {failure ? (
          <p className="mt-2 text-destructive text-sm" role="alert">
            {failure.message}
          </p>
        ) : null}
      </PageSection>
    );

  return (
    <>
      {data.outcome ? (
        <p className="text-destructive text-sm" role="alert">
          {data.outcome}
        </p>
      ) : null}
      {data.savedLogins.length > 0 ? (
        <PageSection
          className={section}
          title={t("Utiliser un identifiant enregistré", "Use a saved login")}
          description={t(
            `Choisissez-en un pour cette connexion à ${data.origin}.`,
            `Pick one to use it for this sign-in to ${data.origin}.`,
          )}
        >
          {data.grantOffer ? (
            <label
              className="mt-4 flex items-center gap-2 text-sm"
              htmlFor={`${id}-grant-saved`}
            >
              <Checkbox
                id={`${id}-grant-saved`}
                checked={grantSaved}
                onCheckedChange={(checked) => setGrantSaved(checked === true)}
              />
              {grantLabel(data.grantOffer)}
            </label>
          ) : null}
          <PageRows>
            {data.savedLogins.map((login, index) => (
              <div key={login.id}>
                {index > 0 ? <Separator /> : null}
                <Item size="sm">
                  <ItemMedia variant="icon">
                    <IconKey />
                  </ItemMedia>
                  <ItemContent>
                    <ItemTitle>{login.username}</ItemTitle>
                    <ItemDescription>{data.origin}</ItemDescription>
                  </ItemContent>
                  <ItemActions>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        confirmSaved.mutate({
                          id: requestId,
                          loginId: login.id,
                          ...(grantSaved && data.grantOffer
                            ? { grant: true }
                            : {}),
                        })
                      }
                    >
                      {t("Confirmer et se connecter", "Confirm and sign in")}
                    </Button>
                  </ItemActions>
                </Item>
              </div>
            ))}
          </PageRows>
        </PageSection>
      ) : null}
      <PageSection
        className={section}
        title={t("Saisissez votre identifiant", "Enter your login")}
        description={t(
          "Ces informations vont directement dans le navigateur du collègue IA. Le collègue IA sait seulement si la connexion a réussi.",
          "This goes straight into the Bot's browser. The Bot only learns whether it worked.",
        )}
      >
        <form
          className="mt-4 flex flex-col gap-3"
          autoComplete="off"
          onSubmit={(event) => {
            event.preventDefault();
            if (!password) return;
            submit.mutate(
              {
                id: requestId,
                input: {
                  ...(username ? { username } : {}),
                  password,
                  save,
                  ...(save && username && grantTyped && data.grantOffer
                    ? { grant: true }
                    : {}),
                },
              },
              {
                // Cleared whatever happened: a failed attempt is retyped, never kept.
                onSettled: () => setPassword(""),
              },
            );
          }}
        >
          <label
            className="flex flex-col gap-1 text-sm"
            htmlFor={`${id}-username`}
          >
            {t("Identifiant ou adresse de courriel", "Username or email")}
            <Input
              id={`${id}-username`}
              autoComplete="username"
              name="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
            />
          </label>
          <label
            className="flex flex-col gap-1 text-sm"
            htmlFor={`${id}-password`}
          >
            {t("Mot de passe", "Password")}
            <Input
              id={`${id}-password`}
              autoComplete="current-password"
              name="password"
              type="password"
              required
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          {data.passwordManager ? (
            <label
              className="flex items-center gap-2 text-sm"
              htmlFor={`${id}-save`}
            >
              <Checkbox
                id={`${id}-save`}
                checked={save}
                onCheckedChange={(checked) => setSave(checked === true)}
              />
              {t("Enregistrer dans les mots de passe", "Save to Passwords")}
            </label>
          ) : null}
          {data.passwordManager && save && data.grantOffer ? (
            <label
              className="flex items-center gap-2 text-sm"
              htmlFor={`${id}-grant-typed`}
            >
              <Checkbox
                id={`${id}-grant-typed`}
                checked={grantTyped}
                onCheckedChange={(checked) => setGrantTyped(checked === true)}
              />
              {grantLabel(data.grantOffer)}
            </label>
          ) : null}
          {failure ? (
            <p className="text-destructive text-sm" role="alert">
              {failure.message}
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              type="button"
              variant="ghost"
              disabled={busy}
              onClick={() => cancel.mutate(requestId)}
            >
              {t("Refuser", "Decline")}
            </Button>
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => takeOver.mutate(requestId)}
            >
              <IconPointer />
              {t("Prendre la main pour se connecter", "Take over to sign in")}
            </Button>
            <Button size="sm" type="submit" disabled={busy || !password}>
              <IconLock />
              {submit.isPending
                ? t("Connexion…", "Signing in…")
                : t("Se connecter", "Sign in")}
            </Button>
          </div>
        </form>
      </PageSection>
    </>
  );
}

import {
  IconBellRinging,
  IconBrandGithub,
  IconBrandSlack,
  IconBug,
  IconListCheck,
  IconMail,
  IconPlus,
  IconWebhook,
} from "@tabler/icons-react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Fragment, useId, useState } from "react";
import { SharedAppNotice } from "@/components/plugins/shared-app-notice";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { t } from "@/lib/i18n";
import { PRODUCT } from "@/lib/product-name";
import {
  createTriggerMutationOptions,
  type ResponsibilityRecord,
  removeTriggerMutationOptions,
  revealTriggerSecretMutationOptions,
  setTriggerEnabledMutationOptions,
  setTriggerSecretMutationOptions,
  type TriggerConfig,
  type TriggerKind,
  type TriggerRecord,
  triggersQueryOptions,
} from "@/lib/responsibilities";
import { queryClient } from "@/query-client";

export const KIND_LABEL: Record<TriggerKind, string> = {
  webhook: "Webhook",
  github: "GitHub",
  linear: "Linear",
  sentry: "Sentry",
  pagerduty: "PagerDuty",
  email: t("E-mail", "Email"),
  slack: "Slack",
};
const KIND_ICON: Record<TriggerKind, typeof IconWebhook> = {
  webhook: IconWebhook,
  github: IconBrandGithub,
  linear: IconListCheck,
  sentry: IconBug,
  pagerduty: IconBellRinging,
  email: IconMail,
  slack: IconBrandSlack,
};
const KIND_HELP: Record<TriggerKind, string> = {
  webhook: t(
    "Envoyez du JSON en POST à cette adresse avec l'en-tête Authorization, ou avec les en-têtes de signature Standard Webhooks. Une réponse 200 signifie que l'envoi a été reçu, pas que l'exécution est terminée.",
    "POST JSON to this URL with the Authorization header, or with Standard Webhooks signature headers. A 200 means it was received, not that the run finished.",
  ),
  github: t(
    "Dans Settings → Webhooks du dépôt, indiquez cette adresse comme payload URL, le type de contenu application/json, et la clé comme secret.",
    "In the repository's Settings → Webhooks, set the payload URL to this URL, content type application/json, and the secret to the key.",
  ),
  linear: t(
    "Dans Linear, Settings → API → Webhooks : indiquez l'adresse, puis collez ici le secret de signature affiché par Linear.",
    "In Linear, Settings → API → Webhooks: set the URL, then paste the signing secret Linear shows here.",
  ),
  sentry: t(
    "Dans une intégration interne Sentry, indiquez l'adresse du webhook, puis collez ici le client secret de l'intégration.",
    "In a Sentry internal integration, set the webhook URL, then paste the integration's client secret here.",
  ),
  pagerduty: t(
    "Dans PagerDuty, Integrations → Generic Webhooks (v3) : indiquez l'adresse, puis collez ici le secret affiché à la création.",
    "In PagerDuty, Integrations → Generic Webhooks (v3): set the URL, then paste the secret shown on creation here.",
  ),
  email: t(
    "Envoyez ou transférez un e-mail à cette adresse pour lancer une exécution.",
    "Send or forward mail to this address to start a run.",
  ),
  slack: t(
    "Se déclenche sur les événements Slack que reçoit ce collègue IA. Les messages envoyés avant l'ajout du déclencheur sont ignorés.",
    "Starts on Slack events this Bot receives. Messages sent before you added the trigger are ignored.",
  ),
};
const VENDOR_SECRET: ReadonlySet<TriggerKind> = new Set([
  "linear",
  "sentry",
  "pagerduty",
]);
const SLACK_MODE = {
  mention: t("Le collègue IA est mentionné", "The Bot is mentioned"),
  phrase: t(
    "Un message contient une expression",
    "A message contains a phrase",
  ),
  reaction: t("Une réaction est ajoutée", "A reaction is added"),
  message: t("N'importe quel message", "Any message"),
};
type SlackMode = keyof typeof SLACK_MODE;
const list = (value: string) =>
  value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);

function CopyButton({ value, label }: { value: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      type="button"
      variant="outline"
      onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
        setTimeout(() => setCopied(false), 1500);
      }}
    >
      {copied ? t("Copié", "Copied") : label}
    </Button>
  );
}

/** A value somebody copies into another product: a URL, an address, a key. */
function Copyable({ children }: { children: string }) {
  return (
    <code className="break-all rounded bg-background px-2 py-1 text-xs">
      {children}
    </code>
  );
}

function describeFilter(config: TriggerConfig) {
  if (config.kind === "slack") {
    const where = config.channels.length
      ? t(
          `dans ${config.channels.join(", ")}`,
          `in ${config.channels.join(", ")}`,
        )
      : t(
          "dans tous les canaux où se trouve le collègue IA",
          "in every channel the Bot is in",
        );
    const what =
      config.mode === "mention"
        ? t("quand le collègue IA est mentionné", "when the Bot is mentioned")
        : config.mode === "message"
          ? t("à chaque message", "on any message")
          : config.mode === "phrase"
            ? t(
                `sur les messages contenant ${config.phrases.map((phrase) => `« ${phrase} »`).join(" ou ")}`,
                `on messages containing ${config.phrases.map((phrase) => `"${phrase}"`).join(" or ")}`,
              )
            : t(
                `sur les réactions${config.reactions.length ? ` :${config.reactions.join(": :")}:` : ""}`,
                `on reactions${config.reactions.length ? ` :${config.reactions.join(": :")}:` : ""}`,
              );
    return t(
      `${what} ${where} (espace de travail ${config.teamId})`,
      `${what} ${where} (workspace ${config.teamId})`,
    );
  }
  const parts = [
    config.filter.eventTypes.length
      ? t(
          `événements ${config.filter.eventTypes.join(", ")}`,
          `events ${config.filter.eventTypes.join(", ")}`,
        )
      : t("tous les événements", "every event"),
  ];
  if (config.filter.field)
    parts.push(
      t(
        `où ${config.filter.field.path} = ${config.filter.field.equals}`,
        `where ${config.filter.field.path} = ${config.filter.field.equals}`,
      ),
    );
  if (config.kind === "github" && config.repository)
    parts.push(t(`de ${config.repository}`, `from ${config.repository}`));
  if (config.kind === "email" && config.allowedSenders.length)
    parts.push(
      t(
        `de ${config.allowedSenders.join(", ")} (authentifiés)`,
        `from ${config.allowedSenders.join(", ")} (authenticated)`,
      ),
    );
  return parts.join(" ");
}

/**
 * What starts a responsibility from outside: one muted row per trigger inside the responsibility's
 * dialog, and a stacked dialog to add one. A fresh key is held here, keyed by trigger, so it survives
 * the list refetching after the write that produced it.
 */
export function Triggers({ goal }: { goal: ResponsibilityRecord }) {
  const triggers = useQuery(triggersQueryOptions(goal.id));
  const [adding, setAdding] = useState(false);
  const [freshSecret, setFreshSecret] = useState<{
    id: string;
    secret: string;
  } | null>(null);
  return (
    <section className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium text-sm">{t("Déclencheurs", "Triggers")}</h3>
        <Button
          size="sm"
          variant="outline"
          type="button"
          onClick={() => setAdding(true)}
        >
          <IconPlus />
          {t("Ajouter un déclencheur", "Add trigger")}
        </Button>
      </div>
      {goal.status !== "active" && (
        <p className="text-muted-foreground text-xs">
          {t(
            `Cet objectif est ${goal.status === "paused" ? "en pause" : "terminé"}. Ses déclencheurs ne le lancent pas.`,
            `This goal is ${goal.status}. Its triggers won't start it.`,
          )}
        </p>
      )}
      {triggers.error && (
        <p role="alert" className="text-destructive text-sm">
          {triggers.error.message}
        </p>
      )}
      {triggers.data?.length === 0 && (
        <p className="text-muted-foreground text-xs">
          {t(
            "Aucun déclencheur. Il s'exécute quand vous appuyez sur Lancer maintenant, ou sur les événements ci-dessus.",
            "No triggers. It runs when you press Run now, or on the events above.",
          )}
        </p>
      )}
      {triggers.data?.length ? (
        <div className="overflow-hidden rounded-lg">
          {triggers.data.map((trigger, index) => (
            <Fragment key={trigger.id}>
              {index > 0 ? <Separator /> : null}
              <TriggerRow
                trigger={trigger}
                freshSecret={
                  freshSecret?.id === trigger.id ? freshSecret.secret : null
                }
                onChanged={(secret) => {
                  if (secret) setFreshSecret({ id: trigger.id, secret });
                }}
              />
            </Fragment>
          ))}
        </div>
      ) : null}
      {adding ? (
        <NewTriggerDialog
          goalId={goal.id}
          botId={goal.agentId}
          onClose={() => setAdding(false)}
          onCreated={(created) => {
            setAdding(false);
            if (created.secret)
              setFreshSecret({
                id: created.trigger.id,
                secret: created.secret,
              });
          }}
        />
      ) : null}
    </section>
  );
}

/**
 * One trigger. On or off is binary and immediate, so it is a Switch; what it takes to wire the
 * trigger up — its URL, its key, the vendor's signing secret — sits in the footer beneath, where it
 * has the row's whole width.
 */
function TriggerRow({
  trigger,
  freshSecret,
  onChanged,
}: {
  trigger: TriggerRecord;
  freshSecret: string | null;
  /** A write that produced a new key; the triggers list itself refetches from the write. */
  onChanged: (secret: string | null) => void;
}) {
  const [secret, setSecret] = useState<string | null>(freshSecret);
  const [pasted, setPasted] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const shown = freshSecret ?? secret;
  const reveal = useMutation(revealTriggerSecretMutationOptions());
  const rotate = useMutation(setTriggerSecretMutationOptions(queryClient));
  const remove = useMutation(removeTriggerMutationOptions(queryClient));
  const toggle = useMutation(setTriggerEnabledMutationOptions(queryClient));
  const rotateSecret = () =>
    rotate.mutate(
      {
        trigger,
        secret: VENDOR_SECRET.has(trigger.kind) ? pasted : undefined,
      },
      {
        onSuccess: (result) => {
          setPasted("");
          setSecret(result.secret);
          onChanged(result.secret);
        },
      },
    );
  const url = trigger.path ? `${window.location.origin}${trigger.path}` : null;
  const generated = trigger.kind === "webhook" || trigger.kind === "github";
  const Icon = KIND_ICON[trigger.kind];
  return (
    <Item size="sm" variant="muted">
      <ItemMedia variant="icon">
        <Icon />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{KIND_LABEL[trigger.kind]}</ItemTitle>
        <ItemDescription className="line-clamp-none">
          {describeFilter(trigger.config)}
          {trigger.enabled ? "" : t(" · En pause", " · Paused")}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {confirmRemove ? (
          <>
            <Button
              size="sm"
              variant="destructive"
              disabled={remove.isPending}
              onClick={() => remove.mutate(trigger)}
            >
              {t("Supprimer définitivement", "Remove for good")}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirmRemove(false)}
            >
              {t("Garder", "Keep")}
            </Button>
          </>
        ) : (
          <>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setConfirmRemove(true)}
            >
              {t("Supprimer", "Remove")}
            </Button>
            <Switch
              aria-label={t(
                `Exécuter sur ce déclencheur ${KIND_LABEL[trigger.kind]}`,
                `Run on this ${KIND_LABEL[trigger.kind]} trigger`,
              )}
              checked={trigger.enabled}
              disabled={toggle.isPending}
              onCheckedChange={() =>
                toggle.mutate({ trigger, enabled: !trigger.enabled })
              }
            />
          </>
        )}
      </ItemActions>
      <ItemFooter className="flex-col items-stretch">
        <p className="text-muted-foreground text-xs">
          {KIND_HELP[trigger.kind]}
        </p>
        {url && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs">{t("POST vers", "POST to")}</span>
            <Copyable>{url}</Copyable>
            <CopyButton value={url} label={t("Copier l'adresse", "Copy URL")} />
          </div>
        )}
        {trigger.kind === "email" &&
          (trigger.address ? (
            <div className="flex flex-wrap items-center gap-2">
              <Copyable>{trigger.address}</Copyable>
              <CopyButton
                value={trigger.address}
                label={t("Copier l'adresse", "Copy address")}
              />
            </div>
          ) : (
            <p className="text-amber-600 text-xs dark:text-amber-500">
              {t(
                `La réception d'e-mails n'est pas encore configurée sur ${PRODUCT} : cette adresse ne peut pas recevoir de courrier. L'administrateur doit l'activer.`,
                `Email isn't set up on ${PRODUCT} yet, so this address can't receive mail. An admin has to turn it on.`,
              )}
            </p>
          ))}
        {generated && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs">{t("Clé", "Key")}</span>
            {shown ? (
              <>
                <Copyable>{shown}</Copyable>
                <CopyButton
                  value={shown}
                  label={t("Copier la clé", "Copy key")}
                />
                {trigger.kind === "webhook" && (
                  <CopyButton
                    value={`Authorization: Bearer ${shown}`}
                    label={t("Copier l'en-tête", "Copy header")}
                  />
                )}
              </>
            ) : (
              <Button
                size="sm"
                variant="outline"
                disabled={reveal.isPending}
                onClick={() =>
                  reveal.mutate(trigger.id, { onSuccess: setSecret })
                }
              >
                {t("Afficher la clé", "Show key")}
              </Button>
            )}
            <Button
              size="sm"
              variant="outline"
              disabled={rotate.isPending}
              onClick={rotateSecret}
            >
              {t("Remplacer la clé", "Replace key")}
            </Button>
          </div>
        )}
        {trigger.kind === "webhook" && shown && (
          <Copyable>{`Authorization: Bearer ${shown}`}</Copyable>
        )}
        {VENDOR_SECRET.has(trigger.kind) && (
          <form
            className="grid gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              rotateSecret();
            }}
          >
            <span
              className={
                trigger.hasSecret
                  ? "text-xs"
                  : "text-amber-600 text-xs dark:text-amber-500"
              }
            >
              {trigger.hasSecret
                ? t("Secret de signature enregistré", "Signing secret saved")
                : t(
                    "En attente du secret de signature",
                    "Waiting for the signing secret",
                  )}
            </span>
            <div className="flex items-center gap-2">
              <Input
                aria-label={t("Secret de signature", "Signing secret")}
                type="password"
                autoComplete="new-password"
                placeholder={
                  trigger.hasSecret
                    ? t(
                        "Collez un nouveau secret pour le remplacer",
                        "Paste a new secret to replace it",
                      )
                    : t(
                        "Collez le secret de signature",
                        "Paste the signing secret",
                      )
                }
                value={pasted}
                onChange={(event) => setPasted(event.target.value)}
                required
              />
              <Button size="sm" type="submit" disabled={rotate.isPending}>
                {t("Enregistrer le secret", "Save secret")}
              </Button>
            </div>
          </form>
        )}
        {(reveal.error || rotate.error || remove.error || toggle.error) && (
          <p role="alert" className="text-destructive text-xs">
            {reveal.error?.message ??
              rotate.error?.message ??
              remove.error?.message ??
              toggle.error?.message}
          </p>
        )}
      </ItemFooter>
    </Item>
  );
}

/**
 * A new trigger, in a dialog stacked over the responsibility's own. The fields follow the kind: Slack
 * is a workspace, a mode and channels; every other kind is an event filter, plus a repository for
 * GitHub, senders for email, and a signing secret for the vendors that issue their own.
 */
function NewTriggerDialog({
  goalId,
  botId,
  onClose,
  onCreated,
}: {
  goalId: string;
  botId: string;
  onClose: () => void;
  onCreated: (created: {
    trigger: TriggerRecord;
    secret: string | null;
  }) => void;
}) {
  const id = useId();
  const [kind, setKind] = useState<TriggerKind>("webhook");
  const [eventTypes, setEventTypes] = useState("");
  const [fieldPath, setFieldPath] = useState("");
  const [fieldEquals, setFieldEquals] = useState("");
  const [repository, setRepository] = useState("");
  const [senders, setSenders] = useState("");
  const [secret, setSecret] = useState("");
  const [teamId, setTeamId] = useState("");
  const [mode, setMode] = useState<SlackMode>("mention");
  const [phrases, setPhrases] = useState("");
  const [reactions, setReactions] = useState("");
  const [channels, setChannels] = useState("");
  const config = (): TriggerConfig => {
    if (kind === "slack")
      return {
        kind,
        teamId: teamId.trim(),
        mode,
        phrases: list(phrases),
        reactions: list(reactions).map((reaction) =>
          reaction.replace(/:/g, ""),
        ),
        channels: list(channels),
      };
    const filter = {
      eventTypes: list(eventTypes),
      ...(fieldPath.trim() && fieldEquals.trim()
        ? { field: { path: fieldPath.trim(), equals: fieldEquals.trim() } }
        : {}),
    };
    if (kind === "github")
      return {
        kind,
        filter,
        ...(repository.trim() ? { repository: repository.trim() } : {}),
      };
    if (kind === "email")
      return { kind, filter, allowedSenders: list(senders) };
    return { kind, filter };
  };
  // The triggers list and the shared-app requests both refetch from the write itself.
  const create = useMutation(createTriggerMutationOptions(queryClient));
  const placeholder: Record<TriggerKind, string> = {
    webhook: t("deploy.finished (vide : tous)", "deploy.finished (blank: any)"),
    github: "issues.opened, pull_request",
    linear: "Issue.create, Comment",
    sentry: "issue.created, event_alert.triggered",
    pagerduty: "incident.triggered",
    email: "received",
    slack: "",
  };
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      {/* The heavier backdrop, forced: this stacks over the responsibility's dialog, and Base UI
          would otherwise render a nested dialog with no backdrop at all. */}
      <DialogContent overlayClassName="bg-black/20 supports-backdrop-filter:backdrop-blur-sm">
        <DialogHeader>
          <DialogTitle>
            {t("Ajouter un déclencheur", "Add trigger")}
          </DialogTitle>
          <DialogDescription>
            {t(
              `Un élément extérieur à ${PRODUCT} qui lance le travail sur cet objectif.`,
              `Something outside ${PRODUCT} that starts work on this goal.`,
            )}
          </DialogDescription>
        </DialogHeader>
        <DialogBody className="mt-4 overflow-y-auto">
          {/* The submit button is in the footer and reaches this form by id, so DialogBody stays a
              direct child of DialogContent and keeps scrolling. */}
          <form
            id={`${id}-form`}
            onSubmit={(event) => {
              event.preventDefault();
              create.mutate(
                {
                  responsibilityId: goalId,
                  input: {
                    config: config(),
                    ...(VENDOR_SECRET.has(kind) && secret ? { secret } : {}),
                  },
                },
                { onSuccess: onCreated },
              );
            }}
          >
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor={`${id}-kind`}>
                  {t("Déclencheur", "Trigger")}
                </FieldLabel>
                <Select
                  items={KIND_LABEL}
                  onValueChange={(value) => {
                    if (value) setKind(value as TriggerKind);
                  }}
                  value={kind}
                >
                  <SelectTrigger className="w-full" id={`${id}-kind`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(Object.keys(KIND_LABEL) as TriggerKind[]).map((value) => (
                      <SelectItem key={value} value={value}>
                        {KIND_LABEL[value]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription>{KIND_HELP[kind]}</FieldDescription>
              </Field>
              {kind === "slack" ? (
                <FieldGroup className="sm:grid sm:grid-cols-2">
                  <Field>
                    <FieldLabel htmlFor={`${id}-team`}>
                      {t("Identifiant d'équipe Slack", "Slack team ID")}
                    </FieldLabel>
                    <Input
                      id={`${id}-team`}
                      required
                      placeholder="T0123ABCD"
                      value={teamId}
                      onChange={(event) => setTeamId(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-mode`}>
                      {t("Se déclenche quand", "Fire on")}
                    </FieldLabel>
                    <Select
                      items={SLACK_MODE}
                      onValueChange={(value) => {
                        if (value) setMode(value as SlackMode);
                      }}
                      value={mode}
                    >
                      <SelectTrigger className="w-full" id={`${id}-mode`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {(Object.keys(SLACK_MODE) as SlackMode[]).map(
                          (value) => (
                            <SelectItem key={value} value={value}>
                              {SLACK_MODE[value]}
                            </SelectItem>
                          ),
                        )}
                      </SelectContent>
                    </Select>
                  </Field>
                  {mode === "phrase" && (
                    <Field>
                      <FieldLabel htmlFor={`${id}-phrases`}>
                        {t(
                          "Expressions (séparées par des virgules)",
                          "Phrases (comma separated)",
                        )}
                      </FieldLabel>
                      <Input
                        id={`${id}-phrases`}
                        required
                        value={phrases}
                        onChange={(event) => setPhrases(event.target.value)}
                      />
                    </Field>
                  )}
                  {mode === "reaction" && (
                    <Field>
                      <FieldLabel htmlFor={`${id}-reactions`}>
                        {t(
                          "Réactions (vide : toutes)",
                          "Reactions (blank: any)",
                        )}
                      </FieldLabel>
                      <Input
                        id={`${id}-reactions`}
                        placeholder="eyes, rotating_light"
                        value={reactions}
                        onChange={(event) => setReactions(event.target.value)}
                      />
                    </Field>
                  )}
                  <Field>
                    <FieldLabel htmlFor={`${id}-channels`}>
                      {t(
                        "Identifiants des canaux (vide : tous ceux du collègue IA)",
                        "Channel IDs (blank: all the Bot is in)",
                      )}
                    </FieldLabel>
                    <Input
                      id={`${id}-channels`}
                      placeholder="C0123ABCD"
                      value={channels}
                      onChange={(event) => setChannels(event.target.value)}
                    />
                  </Field>
                </FieldGroup>
              ) : (
                <FieldGroup className="sm:grid sm:grid-cols-2">
                  <Field className="sm:col-span-2">
                    <FieldLabel htmlFor={`${id}-types`}>
                      {t("Types d'événements", "Event types")}
                    </FieldLabel>
                    <Input
                      id={`${id}-types`}
                      placeholder={placeholder[kind]}
                      value={eventTypes}
                      onChange={(event) => setEventTypes(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-path`}>
                      {t("Seulement quand le champ", "Only when field")}
                    </FieldLabel>
                    <Input
                      id={`${id}-path`}
                      placeholder="data.team.key"
                      value={fieldPath}
                      onChange={(event) => setFieldPath(event.target.value)}
                    />
                  </Field>
                  <Field>
                    <FieldLabel htmlFor={`${id}-equals`}>
                      {t("vaut", "equals")}
                    </FieldLabel>
                    <Input
                      id={`${id}-equals`}
                      placeholder="ENG"
                      value={fieldEquals}
                      onChange={(event) => setFieldEquals(event.target.value)}
                    />
                  </Field>
                  {kind === "github" && (
                    <Field className="sm:col-span-2">
                      <FieldLabel htmlFor={`${id}-repo`}>
                        {t("Dépôt (facultatif)", "Repository (optional)")}
                      </FieldLabel>
                      <Input
                        id={`${id}-repo`}
                        placeholder={t("propriétaire/nom", "owner/name")}
                        value={repository}
                        onChange={(event) => setRepository(event.target.value)}
                      />
                    </Field>
                  )}
                  {kind === "email" && (
                    <Field className="sm:col-span-2">
                      <FieldLabel htmlFor={`${id}-senders`}>
                        {t(
                          "Expéditeurs autorisés (vide : tout le monde)",
                          "Allowed senders (blank: anyone)",
                        )}
                      </FieldLabel>
                      <Input
                        id={`${id}-senders`}
                        placeholder="ops@example.com, example.com"
                        value={senders}
                        onChange={(event) => setSenders(event.target.value)}
                      />
                    </Field>
                  )}
                  {VENDOR_SECRET.has(kind) && (
                    <Field className="sm:col-span-2">
                      <FieldLabel htmlFor={`${id}-secret`}>
                        {t(
                          "Secret de signature (peut être ajouté plus tard)",
                          "Signing secret (can be added later)",
                        )}
                      </FieldLabel>
                      <Input
                        id={`${id}-secret`}
                        type="password"
                        autoComplete="new-password"
                        value={secret}
                        onChange={(event) => setSecret(event.target.value)}
                      />
                    </Field>
                  )}
                </FieldGroup>
              )}
            </FieldGroup>
          </form>
          <SharedAppNotice botId={botId} reason="trigger" />
          {create.error && (
            <p role="alert" className="text-destructive text-sm">
              {create.error.message}
            </p>
          )}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button onClick={onClose} size="sm" type="button" variant="outline">
            {t("Annuler", "Cancel")}
          </Button>
          <Button
            disabled={create.isPending}
            form={`${id}-form`}
            size="sm"
            type="submit"
          >
            {create.isPending
              ? t("Ajout…", "Adding…")
              : t(
                  `Ajouter le déclencheur ${KIND_LABEL[kind]}`,
                  `Add ${KIND_LABEL[kind]} trigger`,
                )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

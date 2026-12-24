import {
  IconChevronRight,
  IconDeviceDesktop,
  IconEye,
  IconId,
  IconNotes,
  IconPlugConnected,
  IconShieldCheck,
  IconBook,
  IconTag,
  IconTextCaption,
} from "@tabler/icons-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Fragment, useState } from "react";
import type { ZodType } from "zod";
import { CallbackTokenPanel } from "@/components/agents/callback-token-panel";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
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
import { Textarea } from "@/components/ui/textarea";
import {
  type AgentFormValues,
  agentFormSchema,
  profileUpdateInput,
} from "@/lib/agents/form";
import {
  ISOLATED_MAKING_PUBLIC,
  ISOLATED_PUBLIC_SHARES_LOGINS,
  ISOLATION_GONE,
  ISOLATION_NOT_ALLOWED,
  ISOLATION_UNAVAILABLE,
  ISOLATION_WITHDRAWN,
  isolatedExplained,
  isolatedOnServices,
  publicComputerOnServices,
} from "@/lib/agents/isolation";
import { updateAgentMutationOptions } from "@/lib/agents/mutations";
import {
  type AgentProfile,
  agentCapabilitiesQueryOptions,
} from "@/lib/agents/queries";
import { shownSubtitle } from "@/lib/agents/subtitle";
import { isComposing } from "@/lib/composing";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import { t } from "@/lib/i18n";
import { PRODUCT, queProduit } from "@/lib/product-name";
import { teamBotsQueryOptions } from "@/lib/team-bots";

type TextField =
  | "name"
  | "title"
  | "roleDescription"
  | "instructions"
  | "ficheInstructions"
  | "addedInstructions";

const TEXT_FIELDS: {
  field: TextField;
  label: string;
  icon: typeof IconId;
  multiline?: boolean;
}[] = [
  { field: "name", label: t("Nom", "Name"), icon: IconId },
  { field: "title", label: t("Titre", "Title"), icon: IconTag },
  {
    field: "roleDescription",
    // Not "Role": beside "Title" it read as a second job title, when it is the standing
    // instruction the Bot carries into every channel. The create dialog says the same.
    // The starter Bot is the exception: this is what it does, for the person, and what it is
    // told is the row below.
    label: t("Ce qu'il fait", "What it does"),
    icon: IconTextCaption,
    multiline: true,
  },
  {
    // Only the starter Bot has this row. See `AgentProfile.instructions`.
    field: "instructions",
    label: t("Consignes", "Instructions"),
    icon: IconNotes,
    multiline: true,
  },
  /*
   * Escouade (#98, spec 02 §4) : un collègue installé depuis le catalogue a ses consignes en deux
   * couches. Celles de la fiche, qu'une mise à jour de la fiche peut remplacer (l'écran de la mise à
   * jour montre alors le conflit) ; celles de l'administration, qu'aucune mise à jour ne touche.
   */
  {
    field: "ficheInstructions",
    label: t("Consignes de la fiche", "Entry instructions"),
    icon: IconBook,
    multiline: true,
  },
  {
    field: "addedInstructions",
    label: t("Consignes ajoutées", "Added instructions"),
    icon: IconNotes,
    multiline: true,
  },
];

const TEXT_SCHEMAS: Record<TextField, ZodType<string>> = {
  name: agentFormSchema.shape.name,
  title: agentFormSchema.shape.title,
  roleDescription: agentFormSchema.shape.roleDescription,
  instructions: agentFormSchema.shape.instructions.unwrap(),
  ficheInstructions: agentFormSchema.shape.ficheInstructions.unwrap(),
  addedInstructions: agentFormSchema.shape.addedInstructions.unwrap(),
};

/** Who a Bot is and where it runs. Editable by whoever may manage it; read-only for everyone else. */
export function SetupSections({ agent }: { agent: AgentProfile }) {
  // One person and one shared computer: nobody to see a Bot, and no computer of its own to give it.
  const deployment = useQuery(deploymentCapabilitiesQueryOptions()).data;
  const personal = deployment?.edition === "personal";
  const update = useMutation(updateAgentMutationOptions(useQueryClient()));
  const [editing, setEditing] = useState<TextField | null>(null);
  const save = (patch: Partial<AgentFormValues>) =>
    update.mutateAsync({
      agentId: agent.id,
      input: profileUpdateInput(agent, patch),
    });
  const open = TEXT_FIELDS.find((entry) => entry.field === editing);
  /*
   * The subtitle as a person reads it everywhere else (lib/agents/subtitle.ts). Saved back unchanged,
   * it stays as stored: the Bot is told the stored subtitle, and a save of the shown wording would
   * change that.
   */
  const shown = (field: TextField) =>
    field === "title"
      ? shownSubtitle(agent.title)
      : field === "ficheInstructions" || field === "addedInstructions"
        ? (agent.catalogue?.[field] ?? "")
        : agent[field];
  const saveText = (field: TextField, value: string) =>
    save({
      [field]:
        field === "title" && value === shownSubtitle(agent.title)
          ? agent.title
          : value,
    });
  const fields = TEXT_FIELDS.filter(({ field }) =>
    field === "instructions"
      ? typeof agent.instructions === "string"
      : field === "ficheInstructions" || field === "addedInstructions"
        ? agent.catalogue !== undefined
        : true,
  );

  return (
    <>
      <PageSection title={t("Identité", "Identity")}>
        <PageRows>
          {fields.map(({ field, label, icon: Icon }, index) => (
            <Fragment key={field}>
              {index > 0 ? <Separator /> : null}
              <Item
                render={
                  agent.canManage ? (
                    <button onClick={() => setEditing(field)} type="button" />
                  ) : undefined
                }
                size="sm"
              >
                <ItemMedia variant="icon">
                  <Icon />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>{label}</ItemTitle>
                  <ItemDescription>
                    {field === "addedInstructions" && !shown(field)
                      ? t(
                          "Aucune. Elles s'ajoutent à celles de la fiche et l'emportent sur elles.",
                          "None. They add to the entry's and take precedence over them.",
                        )
                      : shown(field)}
                  </ItemDescription>
                </ItemContent>
                {agent.canManage ? (
                  <ItemActions>
                    <IconChevronRight className="size-4 text-muted-foreground" />
                  </ItemActions>
                ) : null}
              </Item>
            </Fragment>
          ))}
          {/* Escouade (#84) : sans le lien vers l'édition commerciale de l'amont. */}
          {personal ? null : (
            <>
              <Separator />
              <VisibilityRow
                servicesEnabled={deployment?.servicesEnabled}
                agent={agent}
                onSave={(visibility) => save({ visibility })}
              />
              <Separator />
              <IsolatedRow
                agent={agent}
                servicesEnabled={deployment?.servicesEnabled}
                onSave={(isolated) => save({ isolated })}
              />
            </>
          )}
          {agent.systemOwned ? (
            <>
              <Separator />
              <Item size="sm">
                <ItemMedia variant="icon">
                  <IconShieldCheck />
                </ItemMedia>
                <ItemContent>
                  <ItemTitle>
                    {t(`Fourni avec ${PRODUCT}`, "System owned")}
                  </ItemTitle>
                  <ItemDescription>
                    {t(
                      "Aucune personne n'en est propriétaire.",
                      `Comes with ${PRODUCT}. It doesn't belong to a person.`,
                    )}
                  </ItemDescription>
                </ItemContent>
              </Item>
            </>
          ) : null}
        </PageRows>
      </PageSection>
      <ConnectionSection agent={agent} />
      {open ? (
        <EditTextDialog
          label={open.label}
          multiline={open.multiline ?? false}
          onClose={() => setEditing(null)}
          onSave={(value) => saveText(open.field, value)}
          schema={TEXT_SCHEMAS[open.field]}
          value={shown(open.field) ?? ""}
        />
      ) : null}
    </>
  );
}

/** Two named choices that write on pick: no draft worth holding, so no dialog. */
function VisibilityRow({
  servicesEnabled,
  agent,
  onSave,
}: {
  agent: AgentProfile;
  servicesEnabled: boolean | undefined;
  onSave: (visibility: AgentProfile["visibility"]) => Promise<unknown>;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const description =
    agent.visibility === "private"
      ? t(
          "Vous seul pouvez le voir et démarrer des conversations avec lui.",
          "Only you can see it and start conversations with it.",
        )
      : t(
          `Tout le monde sur ${PRODUCT} peut le trouver et l'utiliser.`,
          `Everyone on ${PRODUCT} can find and use it.`,
        );
  const partageDuPoste =
    agent.isolationActive && servicesEnabled !== undefined
      ? servicesEnabled
        ? publicComputerOnServices()
        : agent.visibility === "private"
          ? ISOLATED_MAKING_PUBLIC
          : ISOLATED_PUBLIC_SHARES_LOGINS
      : null;
  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconEye />
      </ItemMedia>
      <ItemContent>
        <ItemTitle>{t("Visibilité", "Visibility")}</ItemTitle>
        <ItemDescription>
          {error ??
            (partageDuPoste ? `${description} ${partageDuPoste}` : description)}
        </ItemDescription>
      </ItemContent>
      <ItemActions>
        {agent.canManage ? (
          <Select
            disabled={saving}
            // The label map, so the closed trigger says "Private" rather than the raw value.
            items={{
              private: t("Privé", "Private"),
              public: t("Public", "Public"),
            }}
            onValueChange={async (next) => {
              if (next === agent.visibility) return;
              setError(null);
              setSaving(true);
              try {
                await onSave(next as AgentProfile["visibility"]);
              } catch (failure) {
                setError(
                  failure instanceof Error
                    ? failure.message
                    : t(
                        "Impossible d'enregistrer. Réessayez.",
                        "Couldn't save. Try again.",
                      ),
                );
              } finally {
                setSaving(false);
              }
            }}
            value={agent.visibility}
          >
            <SelectTrigger className="w-28">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="private">{t("Privé", "Private")}</SelectItem>
              <SelectItem value="public">{t("Public", "Public")}</SelectItem>
            </SelectContent>
          </Select>
        ) : (
          <span className="text-muted-foreground text-sm">
            {agent.visibility === "private"
              ? t("Privé", "Private")
              : t("Public", "Public")}
          </span>
        )}
      </ItemActions>
    </Item>
  );
}

/**
 * Whether it has a computer of its own: a switch that writes when flipped, like Visibility's choice.
 *
 * The switch shows what the owner asked for. What is actually happening is the description, decided
 * by the server: a Bot whose owner lost "Isolated Bots" keeps its tick, runs on their shared computer,
 * and says so here, so that an administrator giving the switch back restores it without anybody
 * touching the Bot.
 *
 * Turning it off is never refused, so the switch stays live for an isolated Bot even where it could
 * not be turned back on. Turning it on is offered only where the deployment can make the computer
 * and the person holds the switch; anywhere else the row says which of the two is missing.
 */
function IsolatedRow({
  agent,
  servicesEnabled,
  onSave,
}: {
  agent: AgentProfile;
  servicesEnabled?: boolean;
  onSave: (isolated: boolean) => Promise<unknown>;
}) {
  const { data: capabilities } = useQuery(agentCapabilitiesQueryOptions());
  const { data: mine } = useQuery(myCapabilitiesQueryOptions());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const available = capabilities?.isolationAvailable ?? false;
  const allowed = mine?.capabilities.isolatedComputers !== false;
  const isPublic = agent.visibility === "public";
  // A Bot that comes with OpenBot belongs to nobody, and the switch is a person's.
  const editable =
    agent.canManage &&
    !agent.systemOwned &&
    (agent.isolated || (available && allowed));

  /*
   * Escouade (#704) : `editable` suppose déjà `canManage`, donc le propriétaire ou un administrateur.
   * L'administrateur qui modifie le collègue IA d'une autre personne a la même case, et lit la même
   * explication : elle nomme le propriétaire et les administrateurs, jamais « vous » pour l'un d'eux.
   */
  const privateOnServices = servicesEnabled === true && !isPublic && editable;
  // « Votre ordinateur » n'est vrai que pour le propriétaire d'un collègue IA privé.
  const ownPrivateBot = !isPublic && agent.mine;
  // Pour un profil privé, le motif « services » confirme déjà la publication.
  const publications = useQuery({
    ...teamBotsQueryOptions(),
    enabled: privateOnServices && agent.isolationOffReason !== "services",
  });
  const published =
    agent.isolationOffReason === "services" ||
    (publications.isError
      ? undefined
      : publications.data?.teamBots?.some((bot) => bot.id === agent.id));
  let effect: string | null = null;
  if (privateOnServices && published !== false) {
    if (published === undefined) {
      effect = t(
        "Si ce collègue IA est publié, les personnes admises peuvent utiliser les outils de leur ordinateur quand la case est cochée. Quand elle est décochée, seuls le propriétaire et les administrateurs gardent ces outils. Les autres membres peuvent toujours discuter avec lui.",
        "If this Bot is published, people it is published to can use their own computer tools when Isolated is on. When it is off, only the owner and admins keep those tools. Other members can still chat with the Bot.",
      );
    } else {
      effect = agent.isolated
        ? t(
            "Si vous décochez cette case, les personnes admises à la publication pourront toujours discuter avec ce collègue IA. Seuls son propriétaire et les administrateurs garderont les outils de leur propre ordinateur.",
            "If you turn this off, people this Bot is published to will still be able to chat with it. Only its owner and admins will keep their own computer tools.",
          )
        : t(
            "Les personnes admises à la publication peuvent discuter avec ce collègue IA. Seuls son propriétaire et les administrateurs ont accès aux outils de leur ordinateur. Cochez cette case pour que chaque membre puisse utiliser les outils de son propre ordinateur.",
            "Members of the publication can chat with this Bot. Only its owner and admins can use their own computer tools. Turn this on so each member can use their own computer tools.",
          );
    }
  }

  const summary = agent.systemOwned
    ? t(
        `Il ouvre les pages et les fichiers sur un ordinateur géré par ${PRODUCT}.`,
        `Comes with ${PRODUCT}, so it runs on the computer of whoever is using it.`,
      )
    : agent.isolated
      ? agent.isolationActive
        ? isolatedExplained(isPublic)
        : agent.isolationOffReason === "admin"
          ? ISOLATION_WITHDRAWN
          : agent.isolationOffReason === "deployment"
            ? ISOLATION_GONE
            : agent.isolationOffReason === "services"
              ? isolatedOnServices()
              : sharedSummary(ownPrivateBot)
      : !available
        ? ISOLATION_UNAVAILABLE
        : !allowed && agent.canManage
          ? ISOLATION_NOT_ALLOWED
          : sharedSummary(ownPrivateBot);

  /*
   * Escouade (#705) : l'alerte annonce l'échec à son apparition ; la description de la case la cite
   * tant qu'elle est là, pour qu'une personne qui revient sur la case au clavier retrouve
   * l'explication puis l'erreur. La tentative suivante l'efface, et la description avec.
   */
  const effectId = `isolation-effect-${agent.id}`;
  const errorId = `isolation-error-${agent.id}`;

  return (
    <Item size="sm">
      <ItemMedia variant="icon">
        <IconDeviceDesktop />
      </ItemMedia>
      <ItemContent>
        <ItemTitle id={`isolated-${agent.id}`}>
          {/* Escouade (#2108) : aucun réglage ici pour un collègue IA fourni avec le produit. */}
          {agent.systemOwned
            ? t("Ordinateur utilisé", "Isolated")
            : t("Isolé", "Isolated")}
        </ItemTitle>
        <ItemDescription className="line-clamp-none" id={effectId}>
          {summary}
          {effect ? ` ${effect}` : ""}
        </ItemDescription>
        {error ? (
          <p className="text-sm text-destructive" id={errorId} role="alert">
            {error}
          </p>
        ) : null}
      </ItemContent>
      <ItemActions>
        {agent.systemOwned ? null : agent.canManage ? (
          <Switch
            aria-labelledby={`isolated-${agent.id}`}
            aria-describedby={error ? `${effectId} ${errorId}` : effectId}
            checked={agent.isolated}
            disabled={saving || !editable}
            onCheckedChange={async (next) => {
              setError(null);
              setSaving(true);
              try {
                await onSave(next);
              } catch (failure) {
                setError(
                  failure instanceof Error
                    ? failure.message
                    : t(
                        "Impossible d'enregistrer. Réessayez.",
                        "Couldn't save. Try again.",
                      ),
                );
              } finally {
                setSaving(false);
              }
            }}
          />
        ) : (
          <span className="text-muted-foreground text-sm">
            {agent.isolated ? t("Activé", "On") : t("Désactivé", "Off")}
          </span>
        )}
      </ItemActions>
    </Item>
  );
}

/**
 * Where a Bot without a computer of its own runs: on the computer of whoever is using it. Said as
 * "your computer" only to the owner of a private Bot; an administrator reading somebody else's
 * private Bot is not its owner, and those are not their other Bots (#704).
 */
function sharedSummary(ownPrivateBot: boolean): string {
  return ownPrivateBot
    ? t(
        `Ouvre les pages et les fichiers sur un ordinateur géré par ${PRODUCT}, que vos autres collègues IA peuvent aussi utiliser.`,
        "Runs on your computer, alongside your other Bots.",
      )
    : t(
        `Ouvre les pages et les fichiers sur l'ordinateur ${queProduit()} gère pour la personne qui l'utilise.`,
        "Runs on the computer of whoever is using it.",
      );
}

/**
 * One text field in a dialog, validated against the same limits the server enforces. Enter saves a
 * single-line field — but not the Enter that confirms a composed character, which would save the
 * value before the person finished typing it.
 */
function EditTextDialog({
  label,
  value,
  multiline,
  schema,
  onSave,
  onClose,
}: {
  label: string;
  value: string;
  multiline: boolean;
  schema: ZodType<string>;
  onSave: (value: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async () => {
    const parsed = schema.safeParse(draft);
    if (!parsed.success) {
      setError(
        parsed.error.issues[0]?.message ??
          t(
            "Vérifiez ce champ et réessayez.",
            "Check this field and try again.",
          ),
      );
      return;
    }
    setSaving(true);
    try {
      await onSave(parsed.data);
      onClose();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : t(
              "Impossible d'enregistrer. Réessayez.",
              "Couldn't save. Try again.",
            ),
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog onOpenChange={(next) => !next && onClose()} open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{label}</DialogTitle>
        </DialogHeader>
        <DialogBody className="mt-4 grid gap-2">
          {multiline ? (
            <Textarea
              aria-label={label}
              autoFocus
              onChange={(event) => setDraft(event.target.value)}
              rows={5}
              value={draft}
            />
          ) : (
            <Input
              aria-label={label}
              autoFocus
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !isComposing(event)) {
                  event.preventDefault();
                  void submit();
                }
              }}
              value={draft}
            />
          )}
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
        </DialogBody>
        <DialogFooter className="mt-4">
          <Button
            disabled={saving}
            onClick={onClose}
            size="sm"
            variant="outline"
          >
            {t("Annuler", "Cancel")}
          </Button>
          <Button disabled={saving} onClick={() => void submit()} size="sm">
            {saving
              ? t("Enregistrement…", "Saving…")
              : t("Enregistrer", "Save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Where it runs. A built-in Bot runs on the deployment's own Bot, whose process already holds the
 * deployment's tool credential, so there is nothing to show but that sentence.
 */
function ConnectionSection({ agent }: { agent: AgentProfile }) {
  const builtIn = !agent.endpoint || agent.builtIn;
  return (
    <PageSection title={t("Où il fonctionne", "Connection")}>
      <PageRows>
        <Item size="sm">
          <ItemMedia variant="icon">
            <IconPlugConnected />
          </ItemMedia>
          <ItemContent>
            <ItemTitle>
              {builtIn
                ? t(`Dans ${PRODUCT}`, "Built in")
                : t("Adresse de l'agent externe", "Agent URL")}
            </ItemTitle>
            <ItemDescription
              className={
                builtIn ? undefined : "line-clamp-none break-all font-mono"
              }
            >
              {builtIn
                ? t(
                    "Il n'y a rien à connecter.",
                    `Runs inside ${PRODUCT}. There's nothing to connect.`,
                  )
                : agent.endpoint}
            </ItemDescription>
          </ItemContent>
        </Item>
      </PageRows>
      {!builtIn && agent.canManage ? (
        <CallbackTokenPanel
          agentId={agent.id}
          hasToken={agent.hasCallbackToken}
          fromOpenBot={agent.keyFromOpenBot === true}
        />
      ) : null}
    </PageSection>
  );
}

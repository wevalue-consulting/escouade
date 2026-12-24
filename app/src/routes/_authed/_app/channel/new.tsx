import type { Message } from "@ag-ui/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useRouter } from "@tanstack/react-router";
import { useEffect, useId, useRef, useState } from "react";
import { useBotLook } from "@/components/agents/bot-look";
import { NewBotSheet } from "@/components/agents/new-bot-sheet";
import { ChannelAvatar } from "@/components/channels/avatar";
import {
  canSend,
  type Recipient,
  startsGroup,
  toFieldChange,
} from "@/components/channels/compose-state";
import {
  type ComposerDraft,
  toAgentOptions,
} from "@/components/channels/composer";
import { ModelPicker } from "@/components/channels/composer/model-picker";
import { outboxSession } from "@/components/channels/composer/offline-outbox";
import { ConversationIntro } from "@/components/channels/conversation-intro";
import { ConversationView } from "@/components/channels/conversation-view";
import { waitingForNetwork } from "@/components/channels/offline-notice";
import { seedMessage } from "@/components/channels/transcript-messages";
import { EscouadeLogo } from "@/components/layout/escouade-logo";
import { SidebarToggle } from "@/components/layout/sidebar-toggle";
import { AmorcesDuCollegue } from "@/components/starter-tour/amorces";
import { StarterSuggestions } from "@/components/starter-tour/starter-suggestions";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxItem,
  ComboboxList,
  useComboboxAnchor,
} from "@/components/ui/combobox";
import { nomCollegue } from "@/lib/agents/nom-collegue";
import {
  type AgentProfile,
  agentListQueryOptions,
  agentQueryOptions,
} from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { useConfirmedSession } from "@/lib/auth/session-watch";
import { type FirstFile, sendFirstFile } from "@/lib/channels/first-message";
import { channelKeys } from "@/lib/channels/queries";
import { useStartChannel } from "@/lib/channels/start";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { t } from "@/lib/i18n";
import { modelCatalogueQueryOptions } from "@/lib/models/queries";
import { useDraftModel } from "@/lib/models/run-model";
import { useOnline } from "@/lib/online";
import { useSkillCommands } from "@/lib/plugins/skill-commands";
import { searchTextEntry } from "@/lib/search-text";
import { settingsKeys } from "@/lib/settings/queries";
import { lireLeTexte, oublierLeTexte } from "@/lib/subagents/demander-a";
import { newId } from "../../../../lib/new-id";

/**
 * Creates the conversation on first send. One Bot in the To: field is an ordinary channel; two or
 * more are a group, answering in the order they were picked. The first Bot stays in the URL so
 * profile links and reloads preserve the pending recipient without creating an empty channel.
 */
/** What `GET /api/agents/:id` answers for a Bot this person cannot see. */
const AGENT_NOT_FOUND = "Couldn't find that Bot.";

export const Route = createFileRoute("/_authed/_app/channel/new")({
  /*
   * The pending recipient's id, read as text whatever the router parsed it into (`searchText`):
   * search values are JSON-parsed, so a Bot id made of digits would otherwise arrive as a number
   * and the link would open an empty composer instead of the one it names.
   */
  validateSearch: (search: Record<string, unknown>): { agent?: string } =>
    searchTextEntry("agent", search.agent),
  /*
   * Which new conversation this is. Every arrival here that this page did not make itself is a
   * fresh one: the + button (pressed once or many times), a Bot's profile link, Back to an earlier
   * draft. Each is given its own id here, in history state. The page's own navigations (a Bot
   * picked or removed, a Bot made from the picker) carry the id forward, so they keep the draft
   * they belong to.
   *
   * WHY NOT JUST THE URL: the picked Bots and the typed message live in this page, not the URL, and
   * a second visit to the same route does not remount it. Pressing + while a Bot was already picked
   * dropped `?agent=` from the URL but left the Bot in To: and the message in the box, so the screen
   * and the URL disagreed and a reload changed who the message would go to.
   *
   * WHY NOT THE HISTORY ENTRY'S OWN KEY: the router makes no history entry for a navigation to the
   * location it is already on. A second press of + on an untouched new conversation was exactly
   * that, so nothing remounted, and the first press had already closed the To: picker as a click
   * outside it and left focus on +. An arrival without an id is now always a different location
   * from one with an id, so every press is a new entry and a fresh page.
   *
   * WHY CONTEXT AND NOT THE LOCATION: the router publishes a new location before the route's search
   * catches up, so a page keyed on the location remounted once with the new key and the old
   * `?agent=`, and handed the caret to the composer. Context commits with the search.
   */
  beforeLoad: ({ location }) => {
    const composition = location.state.newConversation;
    if (!composition) {
      throw redirect({
        replace: true,
        search: location.search,
        state: ownedBy(newId()),
        to: "/channel/new",
      });
    }
    return { composition };
  },
  component: RouteComponent,
});

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** Set by `/channel/new` on its own navigations: which new conversation they belong to. */
    newConversation?: string;
  }
}

/** History state marking a navigation as this page's own. */
function ownedBy(composition: string) {
  return { newConversation: composition };
}

function RouteComponent() {
  const { composition } = Route.useRouteContext();
  const session = useConfirmedSession();
  if (session === null) return null;
  return (
    <NewConversation
      composition={composition}
      session={session}
      key={JSON.stringify([composition, session])}
    />
  );
}

function NewConversation({
  composition,
  session,
}: {
  composition: string;
  session: number;
}) {
  const { agent } = Route.useSearch();
  const queryClient = useQueryClient();
  const [hasDraft, setHasDraft] = useState(false);
  const [creatingBot, setCreatingBot] = useState(false);
  const [pickerOpen, setPickerOpen] = useState<boolean | undefined>(undefined);
  const navigate = Route.useNavigate();
  const router = useRouter();
  const { startChosen, startGroup, pending } = useStartChannel();
  /*
   * Escouade (#527) : hors ligne, la création de la conversation attend le réseau (TanStack Query met
   * ses envois en pause), et le premier message avec elle. Il s'affiche, mais n'est pas parti : dit
   * sous lui, là où la réponse viendra.
   */
  const online = useOnline();
  const { data: profiles, isError: rosterError } = useQuery(
    agentListQueryOptions(),
  );

  const [error, setError] = useState<string | null>(null);
  /** Enter or Send was pressed with nobody in To:. Said until a Bot is chosen. */
  const [askedForBot, setAskedForBot] = useState(false);
  const pickerInput = useRef<HTMLInputElement>(null);
  const toField = useId();
  const presented = useBotLook() === "orb";
  // Optimistic seed shown before the first channel record exists.
  const [sent, setSent] = useState<Message | null>(null);
  /*
   * Escouade (#127) : le texte que « Demander à <Nom> », sur la carte d'une consultation, a confié à
   * cette nouvelle conversation. Écrit dans la zone de saisie, jamais envoyé sans la personne, puis
   * oublié une fois la page affichée (`lib/subagents/demander-a.ts`).
   */
  const [confie] = useState(() => lireLeTexte(composition));
  useEffect(() => oublierLeTexte(composition), [composition]);

  // Stale or private `?agent=` values are ignored because the roster is permission-filtered.
  const listed = profiles?.find((profile) => profile.id === agent);
  /**
   * Hidden coworkers are omitted from the roster but may still be valid recipients from a profile
   * link, so fetch the URL-selected coworker when it is absent from the visible list.
   */
  const {
    data: fetched,
    isError: detailError,
    error: detailFailure,
    isPending: detailPending,
  } = useQuery({
    ...agentQueryOptions(agent ?? ""),
    enabled: Boolean(agent) && profiles !== undefined && !listed,
    retry: false,
  });
  /*
   * The URL names a recipient up front (a Bot's own Message link). Without one, To: starts empty
   * with the Bot menu open, in either edition and however many Bots there are: + is a question,
   * who is this for, and the menu is the answer to pick from. A Bot picked on the person's behalf
   * was one they had to notice and remove.
   *
   * FOUND ON WINDOWS: a message typed with nobody in To: once went nowhere. The open menu says
   * from the start that a Bot is needed, and Send with nobody picked says "Choose a Bot first."
   * and opens it again, keeping the message.
   */
  const chosen = listed ?? (fetched?.id === agent ? fetched : undefined);
  const needsUrlAgentDetail =
    Boolean(agent) && profiles !== undefined && !listed;
  const waitingForUrlAgent =
    needsUrlAgentDetail && detailPending && !detailError;
  const urlAgentDetailFailed = needsUrlAgentDetail && detailError && !fetched;
  const loadError =
    rosterError && profiles === undefined
      ? t(
          "Impossible de charger vos collègues IA. Rechargez la page.",
          "Couldn't load your Bots. Reload the page.",
        )
      : urlAgentDetailFailed
        ? /*
           * The server's 404 sentence (agents/routes.ts `mapStoreError`) means this person cannot see
           * the Bot: a shared Team Bot link lands here once it is unpublished or undescribed. Any
           * other failure is a load that can be retried, and says so.
           */
          detailFailure?.message === AGENT_NOT_FOUND
          ? t(
              "Ce collègue IA ne vous est pas accessible. Il a peut-être été dépublié ou n'est pas partagé avec vous.",
              "This Bot isn't available to you. It may be unpublished or not shared with you.",
            )
          : t(
              "Impossible de charger ce collègue IA. Rechargez la page.",
              "Couldn't load that Bot. Reload the page.",
            )
        : null;
  /** Bots picked in the To: field, in the order they will answer; the URL's Bot until one is picked. */
  const [picked, setPicked] = useState<AgentProfile[] | null>(null);
  // #1055. Une installation peut renuméroter les homonymes pendant la saisie.
  // Conserver les destinataires dans l'ordre choisi, jamais un rang devenu caduc.
  const selected =
    picked?.map((profile) => {
      const actuel = profiles?.find((p) => p.id === profile.id);
      return {
        ...profile,
        name: actuel?.name ?? profile.name,
        rangCatalogue: actuel?.rangCatalogue,
      };
    }) ?? (chosen ? [chosen] : []);
  const anchor = useComboboxAnchor();
  const recipients: Recipient[] = selected.map((profile) => ({
    id: profile.id,
    name: profile.name,
  }));
  const group = startsGroup(recipients);
  /** Le collègue IA seul de cette conversation neuve, que présente son accueil ; pas un groupe. */
  const solo = group ? undefined : selected[0];
  const me = useQuery({ ...currentUserQueryOptions(), enabled: group });
  // La garde de connexion a déjà chargé ce compte, y compris pour un collègue seul.
  const owner = me.data?.id;
  const [first, setFirst] = useState<FirstFile>();
  const [startingSuggestion, setStartingSuggestion] = useState(false);
  const [sendingFile, setSendingFile] = useState(false);
  const [delivered, setDelivered] = useState<{
    channelId: string;
    owner: string;
  }>();
  // #1176 : attendre que le champ ait levé sa protection après confirmation.
  // Une analyse longue peut se terminer après un changement de page ou de compte.
  useEffect(() => {
    if (
      !delivered ||
      router.state.location.state.newConversation !== composition ||
      session !== outboxSession() ||
      queryClient.getQueryData(currentUserQueryOptions().queryKey)?.id !==
        delivered.owner
    )
      return;
    void navigate({
      to: "/channel/$channelId",
      params: { channelId: delivered.channelId },
      replace: true,
    });
  }, [delivered, router, composition, session, queryClient, navigate]);
  // Un changement de compte, de destinataire ou le passage en groupe retire la pièce.
  const changed = Boolean(
    first && (first.owner !== owner || first.agentId !== solo?.id),
  );
  useEffect(() => {
    if (!changed) return;
    setFirst(undefined);
    setError(
      t(
        "Le destinataire ou le compte a changé. La pièce a été retirée. Joignez-la de nouveau si nécessaire.",
        "Recipient or account changed. The file was removed. Attach it again if needed.",
      ),
    );
  }, [changed]);
  // #1098 : la suite arrive dans le groupe effectivement créé. Figé jusqu’au
  // retour de son premier message, même si les services sont actualisés.
  const [creatingGroup, setCreatingGroup] = useState<{
    services: readonly string[] | undefined;
  }>();
  const destinationLocked = Boolean(sent || sendingFile || creatingGroup);
  const services = creatingGroup ? creatingGroup.services : me.data?.services;
  const [pickedService, setPickedService] = useState("");
  const service =
    services?.length === 1
      ? services[0]
      : services?.find((name) => name === pickedService);
  const groupUnavailable =
    group && (!me.data || me.isError || (services !== undefined && !service));
  /*
   * A model can be picked before the first message when the conversation is with one Bot that runs
   * on OpenBot's own model. The pick is saved with the conversation, before the message runs.
   */
  const pickable =
    !group && selected.length === 1 && selected[0]?.runsOnOpenBotModel === true;
  const models = useQuery({
    ...modelCatalogueQueryOptions(),
    enabled: pickable,
  });
  const { data: capabilities } = useQuery(deploymentCapabilitiesQueryOptions());
  const draftModel = useDraftModel(pickable ? models.data : undefined);
  // A group's first message goes to all of its Bots, so no one Bot's commands are offered.
  const skillCommands = useSkillCommands(
    group ? "" : (recipients[0]?.id ?? ""),
  );

  /**
   * `to` : Escouade (#84, spec 03 §3), une proposition de première tâche part au collègue IA qui la
   * porte, même s'il n'est pas celui de To:. La nouvelle conversation passe alors à lui avant l'envoi.
   */
  const submit = async (draft: ComposerDraft, to?: string) => {
    const recipient = recipients[0];
    if (first) {
      const current = () =>
        session === outboxSession() &&
        queryClient.getQueryData(currentUserQueryOptions().queryKey)?.id ===
          first.owner;
      if (!current()) return;
      setError(null);
      setSendingFile(true);
      try {
        if (changed || to || (draft.agentId && draft.agentId !== first.agentId))
          throw new Error(
            t(
              "Vérifiez le destinataire avant l'envoi.",
              "Check the recipient before sending.",
            ),
          );
        const channelId = await sendFirstFile(
          first,
          draft.text,
          draftModel.requested,
          composition,
        );
        if (!current()) return;
        setFirst(undefined);
        setDelivered({ channelId, owner: first.owner });
        void queryClient.invalidateQueries({ queryKey: channelKeys.all });
        void queryClient.invalidateQueries({
          queryKey: [...settingsKeys.all, "preferences"],
        });
      } catch (caught) {
        // Un rejet remet les mots dans le champ. Jamais sur le compte suivant.
        if (!current()) return;
        setError(
          caught instanceof Error
            ? caught.message
            : t("Envoi non confirmé.", "Send not confirmed."),
        );
        throw caught;
      } finally {
        setSendingFile(false);
      }
      return;
    }
    if (!recipient || !canSend(recipients, draft.text)) return;
    if (group) {
      if (groupUnavailable) return;
      setCreatingGroup({ services });
      setError(null);
      try {
        // An `@` addresses one Bot, as it does in every later message of the group.
        await startGroup(
          recipients.map((entry) => entry.id),
          draft.text,
          draft.agentId,
          service,
        );
      } catch (caught) {
        setError(
          caught instanceof Error
            ? caught.message
            : t(
                "Impossible de démarrer le groupe. Réessayez.",
                "Couldn't start the group. Try again.",
              ),
        );
        throw caught;
      } finally {
        setCreatingGroup(undefined);
      }
      return;
    }

    setError(null);
    setSent(seedMessage(draft.text, newId()));

    try {
      // Recorded, then started: a coworker picked here is as much a choice as an `@` on the
      // home screen, and the trail has to say so for both.
      // A `/` skill stays at the start of the words, where the server finds it, as it does for
      // every later message.
      const destination = to ?? recipient.id;
      // Le modèle choisi ici l'a été pour le collègue de To:, pas pour un autre.
      await startChosen(
        destination,
        draft.text,
        destination === recipient.id ? draftModel.requested : undefined,
      );
    } catch (caught) {
      // Preserve the unsent draft when channel creation fails.
      setSent(null);
      setError(
        caught instanceof Error
          ? caught.message
          : t(
              "Impossible de démarrer la conversation. Réessayez.",
              "Couldn't start the conversation. Try again.",
            ),
      );
      throw caught;
    }
  };

  const suggest = async (draft: ComposerDraft, to?: string) => {
    if (hasDraft || destinationLocked || startingSuggestion) return;
    setStartingSuggestion(true);
    try {
      await submit(draft, to);
    } finally {
      setStartingSuggestion(false);
    }
  };
  if (profiles === undefined && !rosterError) return null;

  return (
    <div className="flex h-full flex-col">
      <div
        className="h-12 border-b border-border sticky top-0 flex flex-row px-2 items-center"
        data-slot="conversation-header"
      >
        <SidebarToggle className="mr-1" />
        {/*
         * Escouade (#2193) : le titre de l'écran, pour qui se déplace de titre en titre. Avec un seul
         * collègue IA choisi, c'est celui de sa présentation, quand elle est dessinée (`useBotLook`), comme
         * dans la conversation qui suit.
         *
         * `aria-live="off"` n'annonce rien. Base UI cache aux lecteurs d'écran tout ce qui entoure une
         * liste ouverte, sauf ce qui porte `aria-live` (`markOthers`). La liste est ouverte dès l'arrivée :
         * sans lui, l'écran n'avait plus de titre, ni son champ de nom.
         */}
        {solo && presented ? null : (
          <h1 aria-live="off" className="sr-only">
            {t("Nouveau message", "New message")}
          </h1>
        )}
        <label
          aria-live="off"
          className="mr-1 whitespace-nowrap text-sm text-muted-foreground"
          htmlFor={toField}
        >
          {t("À :", "To:")}
        </label>
        <Combobox
          disabled={destinationLocked}
          // Do not auto-open when a recipient is already chosen; the field is already answered.
          open={pickerOpen ?? (!chosen && !loadError && !waitingForUrlAgent)}
          onOpenChange={setPickerOpen}
          autoHighlight
          multiple
          items={profiles ?? []}
          isItemEqualToValue={(item: AgentProfile, value: AgentProfile) =>
            item.id === value.id
          }
          itemToStringLabel={nomCollegue}
          itemToStringValue={(item: AgentProfile) => item.id}
          onValueChange={(next: AgentProfile[], details) => {
            if (destinationLocked) return;
            const kept = toFieldChange(selected, next, details.reason);
            setPicked(kept);
            setAskedForBot(false);
            // The first Bot stays in the URL so a reload keeps the conversation's recipient; the
            // rest of a group lives in the page. Not a separate navigation history entry.
            void navigate({
              replace: true,
              search: kept[0] ? { agent: kept[0].id } : {},
              state: ownedBy(composition),
            });
          }}
          value={selected}
        >
          <ComboboxChips
            ref={anchor}
            className="flex-1 border-none bg-transparent! focus-within:ring-2 dark:bg-transparent!"
          >
            {selected.map((profile) => (
              <ComboboxChip
                className="gap-1.5 pl-1"
                key={profile.id}
                removeLabel={t(
                  `Retirer ${nomCollegue(profile)}`,
                  `Remove ${nomCollegue(profile)}`,
                )}
              >
                <ChannelAvatar participantIds={[profile.id]} size={16} />
                {nomCollegue(profile)}
              </ComboboxChip>
            ))}
            <ComboboxChipsInput
              id={toField}
              ref={pickerInput}
              // The popup opening is not enough on its own: typing filters through this input, so
              // the caret starts here whenever the recipient question is still open. A recipient
              // already chosen means the composer takes focus instead.
              autoFocus={!chosen}
              placeholder={
                selected.length
                  ? t(
                      "Ajouter un autre collègue IA pour former un groupe…",
                      "Add another Bot for a group…",
                    )
                  : t("Choisir un collègue IA…", "Choose a Bot…")
              }
            />
          </ComboboxChips>
          {/* Allow max-w to constrain the popup even though its anchor is full-width. */}
          <ComboboxContent
            anchor={anchor}
            className="flex min-w-0 max-w-lg flex-col"
            sideOffset={12}
          >
            <div className="shrink-0 border-b p-1">
              <button
                type="button"
                className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => {
                  setPickerOpen(false);
                  setCreatingBot(true);
                }}
              >
                {/* Escouade (#184) : le logo, décoratif ; le libellé nomme l'action. */}
                <EscouadeLogo className="shrink-0" size={24} />
                <span className="font-medium">
                  {t("Nouveau collègue IA", "New Bot")}
                </span>
                <span className="text-muted-foreground">
                  {t("Créer un collègue IA", "Create a new Bot")}
                </span>
              </button>
            </div>
            <ComboboxEmpty>
              {t("Aucun collègue IA trouvé.", "No Bots found.")}
            </ComboboxEmpty>
            <ComboboxList className="min-h-0">
              {(item: AgentProfile) => (
                <ComboboxItem key={item.id} value={item} className="h-10">
                  <ChannelAvatar participantIds={[item.id]} size={24} />
                  {nomCollegue(item)}
                  <span className="truncate text-muted-foreground ml-1">
                    {item.title}
                  </span>
                </ComboboxItem>
              )}
            </ComboboxList>
          </ComboboxContent>
        </Combobox>
      </div>
      {group && (me.isError || !me.data || services !== undefined) ? (
        <div className="border-b border-border px-4 py-2 text-sm">
          {me.isError || (!me.data && !me.isPending) ? (
            <p role="alert">
              {t(
                "Impossible de charger vos services. Rechargez la page.",
                "Your services could not be loaded. Reload the page.",
              )}
            </p>
          ) : !me.data ? (
            <p role="status">
              {t("Chargement de vos services…", "Loading your services…")}
            </p>
          ) : services?.length === 0 ? (
            <p>
              {t(
                "Vous devez appartenir à un service pour créer un groupe.",
                "You must belong to a service to create a group.",
              )}
            </p>
          ) : services?.length === 1 ? (
            <p>
              {t(`Service du groupe : ${service}`, `Group service: ${service}`)}
            </p>
          ) : (
            <label className="flex flex-wrap items-center gap-2">
              {t("Service du groupe (obligatoire)", "Group service (required)")}
              <select
                className="rounded-md border border-input bg-background px-2 py-1"
                required
                disabled={destinationLocked}
                value={service ?? ""}
                onChange={(event) => {
                  if (!destinationLocked) setPickedService(event.target.value);
                }}
              >
                <option value="" disabled>
                  {t("Choisir un service", "Choose a service")}
                </option>
                {services?.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      ) : null}
      <NewBotSheet
        open={creatingBot}
        onClose={() => setCreatingBot(false)}
        onCreated={(agentId) => {
          setCreatingBot(false);
          void queryClient
            .fetchQuery(agentQueryOptions(agentId))
            .then((profile) => {
              setPicked((current) => {
                const existing = current ?? selected;
                return existing.some((bot) => bot.id === profile.id)
                  ? existing
                  : [...existing, profile];
              });
              if (selected.length === 0)
                void navigate({
                  replace: true,
                  search: { agent: agentId },
                  state: ownedBy(composition),
                });
            })
            .catch(() => {
              setError(
                t(
                  "Votre collègue IA a été créé, mais n'a pas pu être sélectionné. Choisissez-le dans la liste des destinataires.",
                  "Your Bot was created, but could not be selected. Choose it from the recipient list.",
                ),
              );
            });
        }}
      />
      <ConversationView
        /*
         * `@` offers the Bots in To:. The conversation does not exist until the first message is
         * sent, so the people it is with are the ones picked here, and a first message can address
         * one of them as every later one can.
         */
        agents={toAgentOptions(selected)}
        // Choosing a coworker answers the "To:" field, so the message is what remains: the caret
        // lands in the composer the moment a recipient exists, whether picked here or in the URL.
        // Not before: an empty To: keeps the caret, even though the composer below takes words.
        autoFocus={recipients.length > 0}
        // Commands must be loaded before the first channel message is sent.
        commands={skillCommands}
        modelPicker={
          <ModelPicker
            catalogue={pickable && !destinationLocked ? models.data : undefined}
            onChange={draftModel.choose}
            value={draftModel.value}
          />
        }
        firstFile={
          solo && owner && !changed && !sent && !sendingFile
            ? {
                destination: JSON.stringify([owner, solo.id]),
                file: first?.file,
                change: (file) => {
                  setError(null);
                  setFirst(
                    file ? { file, owner, agentId: solo.id } : undefined,
                  );
                },
              }
            : undefined
        }
        disabled={
          sendingFile ||
          startingSuggestion ||
          Boolean(loadError) ||
          waitingForUrlAgent ||
          groupUnavailable
        }
        {...(confie ? { initialValue: confie } : {})}
        /*
         * WRITING FIRST IS FINE; SENDING WAITS FOR A BOT. The composer used to be disabled until To:
         * had somebody in it, and a disabled composer is a dead end: it took a paste but no typing,
         * no caret, and an Enter that went nowhere with nothing said. Now it takes words as home's
         * does, and Enter or Send with nobody chosen opens To: and says why. The words stay put, and
         * the caret comes back to them once a Bot is picked.
         */
        {...(recipients.length === 0
          ? {
              onSendHeld: () => {
                setAskedForBot(true);
                setPickerOpen(true);
                pickerInput.current?.focus();
              },
            }
          : {})}
        /*
         * Escouade (#540, F3) : l'accueil d'une conversation neuve avec un collègue IA seul, sa tête,
         * son nom, ce qu'il fait, et ses amorces tant que rien n'est parti. La présentation reste
         * après l'envoi : la conversation qui arrive la dessine au même endroit (`ChannelChat`).
         */
        {...(solo
          ? {
              intro: (
                <ConversationIntro agent={solo}>
                  {/*
                   * Rien à désactiver : les amorces ne sont là qu'avant l'envoi (`sent`, posé avant
                   * que l'envoi ne parte), et seulement pour un collègue IA chargé (`solo`).
                   */}
                  {sent || first || hasDraft ? null : (
                    <AmorcesDuCollegue
                      agentId={solo.id}
                      onSelect={(text) =>
                        suggest({
                          text,
                          commandIds: [],
                          attachments: [],
                          agentId: solo.id,
                          isEmpty: false,
                        })
                      }
                    />
                  )}
                </ConversationIntro>
              ),
            }
          : {})}
        messages={sent ? [sent] : []}
        working={
          sent && pending && !online ? (
            <p className="text-muted-foreground text-sm">
              {waitingForNetwork()}
            </p>
          ) : undefined
        }
        starterSuggestions={
          !group && !sent && !first ? (
            <StarterSuggestions
              agentId={recipients[0]?.id}
              disabled={
                hasDraft || pending || Boolean(loadError) || waitingForUrlAgent
              }
              onSelect={(text, agentId) => {
                const porteur = profiles?.find(
                  (profile) => profile.id === agentId,
                );
                if (porteur && agentId !== recipients[0]?.id)
                  setPicked([porteur]);
                return suggest(
                  {
                    text,
                    commandIds: [],
                    attachments: [],
                    agentId,
                    isEmpty: false,
                  },
                  agentId,
                );
              }}
            />
          ) : undefined
        }
        notice={
          sendingFile ? (
            <p
              className="px-3.5 pb-2 text-sm text-muted-foreground"
              role="status"
            >
              {first &&
              capabilities?.pdfOcr &&
              (first.file.type === "application/pdf" ||
                /\.pdf$/i.test(first.file.name))
                ? t(
                    `Lecture de « ${first.file.name} » en cours. Si le PDF est scanné, cela peut prendre une minute.`,
                    `Reading “${first.file.name}”. A scanned PDF can take up to a minute.`,
                  )
                : t(
                    "Vérification et envoi de la pièce jointe…",
                    "Checking and sending your file…",
                  )}
            </p>
          ) : loadError || error ? (
            <p className="px-3.5 pb-2 text-sm text-destructive" role="alert">
              {loadError ?? error}
            </p>
          ) : askedForBot && recipients.length === 0 ? (
            <p
              className="px-3.5 pb-2 text-sm text-muted-foreground"
              role="status"
            >
              {t("Choisissez d'abord un collègue IA.", "Choose a Bot first.")}
            </p>
          ) : null
        }
        onDraftChange={setHasDraft}
        onSubmit={submit}
        pending={pending || sendingFile}
        preparingMessage={sendingFile}
      />
    </div>
  );
}

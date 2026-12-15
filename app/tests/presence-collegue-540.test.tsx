// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { ligneDeLaPersonne } from "@openbot/shared/consultation";
import { answerMessageId } from "@openbot/shared/handoff-markers";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Profiler, type ReactNode, useState } from "react";
import { colleagueLook } from "@/components/agents/colleague-face";
import {
  BotProfilePage,
  PROFILE_FACE,
} from "@/components/bot-profile/profile-page";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  ConversationAvatar,
  suiteDeLArret,
} from "@/components/channels/conversation-avatar";
import { GroupChat } from "@/components/channels/group-chat";
import { SPEAKER_FACE } from "@/components/channels/speaker";
import { CONSULTED_FACE } from "@/components/channels/subtask-step";
import type { ConversationTurn } from "@/lib/agents/colleague-state";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { approvalInboxOptions } from "@/lib/approvals";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { attachmentUrl } from "@/lib/channels/attachments";
import type { ChannelWork } from "@/lib/channels/queries";
import {
  ActiveBotProvider,
  channelAgentId,
  useActiveBot,
} from "@/lib/copilot/active-bot";
import { deliveryKey } from "@/lib/delivery";
import { deploymentKeys } from "@/lib/deployment/queries";
import { type GroupMessage, groupKeys } from "@/lib/groups";
import { setLocale } from "@/lib/i18n";
import { sharedUseKeys } from "@/lib/plugins/shared-use";
import { teamBotKeys } from "@/lib/team-bots";
import { type VoiceChatEntry, withVoiceChats } from "@/lib/voice/archive";
import { settleReactWork } from "./settle-react-work";

/**
 * Escouade (#540) : la présence du collègue IA. Sa tête (28 px) et son nom devant chacune de ses
 * réponses, en tête-à-tête comme en groupe, une tête qui suit le tour (réfléchit, travaille, a fini),
 * la tête de chaque spécialiste consulté sur la ligne de la consultation (20 px), et sa page qui
 * s'ouvre sur lui (80 px). Le « Terminé quand » de l'issue, point par point :
 *
 * - en tête-à-tête comme en groupe, chaque réponse dit qui répond ;
 * - la tête montre la réflexion et la consultation ;
 * - le profil s'ouvre sur le collègue.
 *
 * Les vrais composants, en français ; seul `fetch` est simulé, comme le serveur y répond.
 */

type Profil = { id: string; name: string; avatarSeed: string };
const REDACTION: Profil = {
  id: "redaction",
  name: "Rédaction",
  avatarSeed: "tete-03",
};
const VEILLE: Profil = { id: "veille", name: "Veille", avatarSeed: "tete-05" };
const SUBVENTIONS: Profil = {
  id: "subventions",
  name: "Subventions",
  avatarSeed: "tete-04",
};
const COURRIER: Profil = {
  id: "courrier",
  name: "Courrier",
  avatarSeed: "tete-07",
};
const CHEF = "chef-equipe";

const GROUPE = "groupe-540";
let groupe: GroupMessage[] = [];
/** Le collègue IA que sert `/api/agents/<id>`, pour sa page. */
let profil: AgentProfile | undefined;
/** Le serveur ne répond pas encore : la page se charge. */
let enAttente = false;
/** La boîte des validations répond avec du retard. */
let boiteLente = false;

type Boite = {
  enabled: boolean;
  requests: unknown[];
  rules: unknown[];
  teamRules: unknown[];
  questions: unknown[];
};
const boiteVide = (): Boite => ({
  enabled: true,
  requests: [],
  rules: [],
  teamRules: [],
  questions: [],
});
/** La boîte des validations, telle que le serveur la rend. */
let boite: Boite = boiteVide();

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setLocale("fr");
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      if (enAttente) return new Promise<Response>(() => {});
      const path = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      ).pathname;
      if (path === "/api/me")
        return Response.json({
          user: { id: "moi", role: "user", email: "moi@exemple.test" },
        });
      if (path === "/api/agents")
        return Response.json({ agents: [REDACTION, VEILLE, SUBVENTIONS] });
      if (profil && path === `/api/agents/${profil.id}`)
        return Response.json({ agent: profil });
      if (path === `/api/groups/${GROUPE}`)
        return Response.json({
          service: null,
          readOnly: false,
          bots: [REDACTION, VEILLE, SUBVENTIONS].map(({ id, name }) => ({
            id,
            name,
          })),
          people: [
            {
              userId: "moi",
              email: "moi@exemple.test",
              name: null,
              creator: true,
            },
          ],
          messages: groupe,
        });
      if (path === "/api/approvals") {
        // Jamais dans la même milliseconde que la demande : la tête compare l'heure de la lecture
        // à celle du passage à `waiting`, ou de la fin du travail, strictement.
        await new Promise((resolve) =>
          setTimeout(resolve, boiteLente ? 150 : 5),
        );
        return Response.json(boite);
      }
      if (path.startsWith("/api/channels"))
        return Response.json({ channels: [], nextCursor: null });
      return Response.json({ error: "non servi" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  groupe = [];
  profil = undefined;
  enAttente = false;
  boiteLente = false;
  boite = boiteVide();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  setLocale("en");
  GlobalRegistrator.unregister();
});

function client() {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

/**
 * L'écran sous un routeur (la carte d'une consultation rendue porte un lien, la page d'un collègue
 * IA aussi), monté une fois : ce qui change ensuite passe par `changer`, pour que la tête garde ce
 * qu'elle sait du tour.
 */
function dessiner(queryClient: QueryClient, ui: () => ReactNode) {
  const racine = createRootRoute({
    component: () => (
      <ActiveBotProvider>
        <Ecran />
        {ui()}
        <Outlet />
      </ActiveBotProvider>
    ),
  });
  const router = createRouter({
    routeTree: racine.addChildren([
      createRoute({
        getParentRoute: () => racine,
        path: "/channel/new",
        component: () => null,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <RouterProvider router={router as never} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
}

/** Le collègue IA de la conversation, déclaré à l'app comme `channel-chat.tsx` le fait. */
function Ecran() {
  useActiveBot(CHEF);
  return null;
}

type Tour = {
  busy: boolean;
  messages: Message[];
  /** Le tour s'est arrêté sans réponse, avec cette raison. */
  stopped?: string;
};
let changer: (tour: Tour) => void = () => {};

/** Le fil d'une conversation en tête-à-tête avec Rédaction, dont le tour change sous les yeux. */
function Fil({ depart }: { depart: Tour }) {
  const [tour, setTour] = useState(depart);
  changer = setTour;
  return (
    <CopilotChatConfigurationProvider
      agentId={channelAgentId("conversation-540")}
      threadId="fil-540"
    >
      <ChatTranscript
        busy={tour.busy}
        messages={tour.messages}
        restoring={false}
        speaker={REDACTION}
        threadId="fil-540"
        {...(tour.stopped ? { stopped: tour.stopped } : {})}
      />
    </CopilotChatConfigurationProvider>
  );
}

const user = (id: string, content: string): Message => ({
  id,
  role: "user",
  content,
});
const assistant = (id: string, content: string): Message => ({
  id,
  role: "assistant",
  content,
});
const appel = (id: string): Message => ({
  id: `appel-${id}`,
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id,
      type: "function",
      function: {
        name: "computer_navigate",
        arguments: '{"url":"https://deliberations.exemple.fr/"}',
      },
    },
  ],
});
const resultat = (id: string): Message => ({
  id: `resultat-${id}`,
  role: "tool",
  toolCallId: id,
  content: JSON.stringify("La page des délibérations est ouverte."),
});

/** L'en-tête de qui répond, sur la ligne du fil qui porte ce texte. */
function enTeteDe(view: ReturnType<typeof render>, texte: string) {
  const ligne = view
    .getByText(texte)
    .closest('[data-slot="message-scroller-item"]') as HTMLElement;
  return ligne.querySelector('[data-slot="speaker"]') as HTMLElement | null;
}

/** Une tête : son état, sa taille, et qu'elle est cachée aux lecteurs d'écran. */
function tete(dans: Element) {
  const face = dans.querySelector("[data-colleague-state]") as HTMLElement;
  return {
    etat: face.getAttribute("data-colleague-state"),
    taille: face.style.width,
    cachee: face.closest('[aria-hidden="true"]') !== null,
  };
}

/** Escouade (#795) : l'allure d'une tête (`<teinte>-<forme>`), telle que sa graine la donne. */
function allure(graine: string): string {
  const { hue, shape } = colleagueLook(graine);
  return `${hue}-${shape}`;
}

/** L'allure de la tête dessinée dans cet en-tête. */
function allureDe(enTete: Element): string | null {
  return enTete.querySelector("[data-look]")?.getAttribute("data-look") ?? null;
}

/** La boîte des validations relue, sans carte : la fin d'un tour la fait relire. */
async function boiteRelue(queryClient: QueryClient) {
  // Relue après la fin du tour, pas dans la même milliseconde.
  await new Promise((resolve) => setTimeout(resolve, 5));
  act(() => {
    queryClient.setQueryData(approvalInboxOptions().queryKey, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
  });
}

describe("en tête-à-tête, chaque réponse dit qui répond", () => {
  test("la tête et le nom devant chaque réponse ; ceux d'un autre collègue IA devant la sienne", async () => {
    const queryClient = client();
    queryClient.setQueryData(agentKeys.list(false), [
      REDACTION,
      VEILLE,
    ] as AgentProfile[]);
    const depart: Tour = {
      busy: false,
      messages: [
        user("u1", "Résume la délibération du 3 mars."),
        assistant("a1", "Le conseil a voté le budget."),
        user("u2", "Demande à Veille ce qui a changé."),
        assistant("a2", "Je pose la question à Veille."),
        assistant(
          answerMessageId(VEILLE.id, "run-1"),
          "Un décret de 2025 a changé les seuils.",
        ),
        assistant("a3", "Veille a répondu : les seuils ont changé."),
      ],
    };
    const view = dessiner(queryClient, () => <Fil depart={depart} />);
    await view.findByText("Le conseil a voté le budget.");

    /*
     * Escouade (#1456) : un lecteur d'écran entend « collègue IA » après le nom, sur sa première
     * réponse et sur celle qui suit la réponse de Veille, quand l'auteur change ; pas sur la réponse
     * suivante du même collègue IA, après le message de la personne.
     */
    for (const [reponse, nomEntendu] of [
      ["Le conseil a voté le budget.", `${REDACTION.name}, collègue IA`],
      ["Je pose la question à Veille.", REDACTION.name],
      [
        "Veille a répondu : les seuils ont changé.",
        `${REDACTION.name}, collègue IA`,
      ],
    ] as const) {
      const enTete = enTeteDe(view, reponse) as HTMLElement;
      expect(enTete.textContent).toBe(nomEntendu);
      // Au-dessus de la réponse, sur sa ligne.
      expect(
        enTete.compareDocumentPosition(view.getByText(reponse)) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      expect(tete(enTete)).toEqual({
        etat: "idle",
        taille: `${SPEAKER_FACE}px`,
        cachee: true,
      });
    }

    // La réponse de Veille, sous sa tête et son nom à elle, sur une ligne au-dessus de sa réponse.
    const veille = await waitFor(() => {
      const enTete = enTeteDe(view, "Un décret de 2025 a changé les seuils.");
      // Un autre auteur : « collègue IA » après son nom (#1456).
      expect(enTete?.textContent).toBe(`${VEILLE.name}, collègue IA`);
      return enTete as HTMLElement;
    });
    expect(tete(veille).taille).toBe(`${SPEAKER_FACE}px`);
    expect(veille.closest('[data-speaker="veille"]')).not.toBeNull();

    // Les messages de la personne n'ont pas d'en-tête ; chaque réponse en a un, un seul.
    expect(
      view.container.querySelectorAll('[data-slot="speaker"]'),
    ).toHaveLength(4);
  });

  test("les étapes et les phrases d'une même réponse ne redisent pas qui parle", async () => {
    const view = dessiner(client(), () => (
      <Fil
        depart={{
          busy: false,
          messages: [
            user("u1", "Ouvre les délibérations."),
            appel("c1"),
            resultat("c1"),
            assistant("a1", "Elles sont ouvertes."),
          ],
        }}
      />
    ));
    await view.findByText("Elles sont ouvertes.");
    expect(
      view.container.querySelectorAll('[data-slot="speaker"]'),
    ).toHaveLength(1);
    // Sur sa première ligne, l'étape, et pas sur la phrase qui la suit.
    expect(enTeteDe(view, "Elles sont ouvertes.")).toBeNull();
  });

  test("après un appel vocal, sa réponse suivante redit qui répond", async () => {
    const appelVocal: VoiceChatEntry = {
      id: "vocal-1",
      channelId: "conversation-540",
      anchorMessageId: "a1",
      startedAt: "2026-12-08T09:00:00.000Z",
      endedAt: "2026-12-08T09:02:00.000Z",
      transcript: [],
      durationSeconds: 120,
      summary: "La personne a demandé le compte rendu du conseil.",
      summaryStatus: "ready",
    };
    const view = dessiner(client(), () => (
      <Fil
        depart={{
          busy: false,
          messages: withVoiceChats(
            [
              user("u1", "Résume la délibération du 3 mars."),
              assistant("a1", "Le conseil a voté le budget."),
              assistant("a2", "Voici le compte rendu promis pendant l'appel."),
            ],
            [appelVocal],
          ),
        }}
      />
    ));
    await view.findByText("Voici le compte rendu promis pendant l'appel.");
    expect(
      view.container.querySelector('[data-message-id="voice-chat:vocal-1"]'),
    ).not.toBeNull();
    expect(
      enTeteDe(view, "Voici le compte rendu promis pendant l'appel.")
        ?.textContent,
    ).toBe(REDACTION.name);
    expect(
      view.container.querySelectorAll('[data-slot="speaker"]'),
    ).toHaveLength(2);
  });

  /*
   * Escouade (#795) : un message fait d'un fichier seul (une capture collée sans texte) est la
   * personne qui parle, comme un message écrit. La réponse qui le suit redit qui répond.
   */
  test("après un message fait d'un fichier seul, sa réponse redit qui répond", async () => {
    const capture: Message = {
      id: "u2",
      role: "user",
      content: [
        {
          type: "image" as const,
          source: { type: "url" as const, value: attachmentUrl("capture-795") },
          metadata: { attachmentId: "capture-795", filename: "capture.png" },
        },
      ],
    };
    const REPONSE = "Sur la capture, le montant voté est de 12 000 €.";
    const view = dessiner(client(), () => (
      <Fil
        depart={{
          busy: false,
          messages: [
            user("u1", "Résume la délibération du 3 mars."),
            assistant("a1", "Le conseil a voté le budget."),
            capture,
            assistant("a2", REPONSE),
          ],
        }}
      />
    ));
    await view.findByText(REPONSE);
    // Le fichier est bien dans le fil, seul, sans texte de la personne.
    expect(
      view.container.querySelector('[data-message-id="u2:attachments"]'),
    ).not.toBeNull();
    expect(view.container.querySelector('[data-message-id="u2"]')).toBeNull();
    expect(enTeteDe(view, REPONSE)?.textContent).toBe(REDACTION.name);
    expect(
      view.container.querySelectorAll('[data-slot="speaker"]'),
    ).toHaveLength(2);
  });

  /*
   * Escouade (#795) : la tête d'un autre collègue IA, sur sa réponse relayée, est celle de sa graine,
   * comme dans la barre de gauche ; son identifiant ne sert qu'à défaut de graine.
   */
  test("la tête d'un autre collègue IA est la sienne : celle de sa graine, pas de son identifiant", async () => {
    // Sa graine et son identifiant donnent deux têtes différentes : sinon le test ne prouverait rien.
    expect(allure(VEILLE.avatarSeed)).not.toBe(allure(VEILLE.id));
    expect(allure(REDACTION.avatarSeed)).not.toBe(allure(REDACTION.id));
    const queryClient = client();
    queryClient.setQueryData(agentKeys.list(false), [
      REDACTION,
      VEILLE,
    ] as AgentProfile[]);
    const DECRET = "Un décret de 2025 a changé les seuils.";
    const view = dessiner(queryClient, () => (
      <Fil
        depart={{
          busy: false,
          messages: [
            user("u1", "Demande à Veille ce qui a changé."),
            assistant("a1", "Je pose la question à Veille."),
            assistant(answerMessageId(VEILLE.id, "run-1"), DECRET),
          ],
        }}
      />
    ));
    const veille = await waitFor(() => {
      const enTete = enTeteDe(view, DECRET);
      expect(enTete?.textContent).toBe(`${VEILLE.name}, collègue IA`);
      return enTete as HTMLElement;
    });
    expect(allureDe(veille)).toBe(allure(VEILLE.avatarSeed));
    // Celle du collègue IA de la conversation aussi.
    expect(
      allureDe(enTeteDe(view, "Je pose la question à Veille.") as HTMLElement),
    ).toBe(allure(REDACTION.avatarSeed));
  });

  test("une nouvelle demande : la réponse d'avant au repos, et la tête passe à « Réflexion… »", async () => {
    const view = dessiner(client(), () => (
      <Fil
        depart={{
          busy: true,
          messages: [
            user("u1", "Résume la délibération du 3 mars."),
            assistant("a1", "Le conseil a voté le budget."),
            user("u2", "Et celle du 10 mars ?"),
          ],
        }}
      />
    ));
    const reflexion = await view.findByText("Réflexion…");
    const enCours = (
      reflexion.closest('[data-slot="thinking"]') as HTMLElement
    ).querySelector('[data-slot="speaker"]') as HTMLElement;
    expect(enCours.getAttribute("data-speaker-state")).toBe("thinking");
    expect(
      enTeteDe(view, "Le conseil a voté le budget.")?.getAttribute(
        "data-speaker-state",
      ),
    ).toBe("idle");
  });
});

describe("la tête du tour en cours ne lit que ce tour", () => {
  test("un appel resté sans réponse dans un tour d'avant ne fait pas travailler la tête", async () => {
    const view = dessiner(client(), () => (
      <Fil
        depart={{
          busy: true,
          messages: [
            user("u1", "Ouvre les délibérations."),
            appel("c0"),
            assistant("a1", "La page ne répond pas."),
            user("u2", "Et celle du 10 mars ?"),
          ],
        }}
      />
    ));
    const reflexion = await view.findByText("Réflexion…");
    const enCours = (
      reflexion.closest('[data-slot="thinking"]') as HTMLElement
    ).querySelector('[data-slot="speaker"]') as HTMLElement;
    expect(enCours.getAttribute("data-speaker-state")).toBe("thinking");
  });
});

const ligne = (
  id: string,
  agentId: string | null,
  text: string,
  status: GroupMessage["status"] = "completed",
): GroupMessage => ({
  id,
  channelId: GROUPE,
  ownerUserId: "moi",
  agentId,
  text,
  status,
  createdAt: new Date().toISOString(),
});

/** L'en-tête de la ligne d'un collègue IA, dans un groupe. */
const enTeteDeGroupe = (view: ReturnType<typeof render>, agentId: string) =>
  view.container.querySelector(
    `[data-speaker="${agentId}"] [data-slot="speaker"]`,
  ) as HTMLElement;

describe("en groupe, chaque réponse dit qui répond", () => {
  test("#1286, le groupe n'affiche pas l'expéditeur de la validation privée", async () => {
    groupe = [
      ligne("m-1", null, "Préparez le courriel."),
      ligne("m-1:redaction", REDACTION.id, "", "waiting"),
    ];
    boite.requests = [
      {
        id: "courriel",
        status: "pending",
        action: {
          botId: REDACTION.id,
          threadId: "fil-redaction-groupe-540",
          toolRef: "messagerie/send_mail",
          scope: "messagerie",
          effect: "write",
          mailSender: "service@atlas.test",
          args: { to: ["paul@atlas.test"] },
        },
      },
    ];
    const queryClient = client();
    const view = dessiner(queryClient, () => <GroupChat channelId={GROUPE} />);
    await view.findByText("Préparez le courriel.");
    await waitFor(() =>
      expect(tete(enTeteDeGroupe(view, REDACTION.id)).etat).toBe("waiting"),
    );
    expect(
      queryClient.getQueryData(approvalInboxOptions().queryKey),
    ).toMatchObject({
      requests: boite.requests,
    });
    expect(view.container.innerHTML).not.toContain("service@atlas.test");
  });

  test("la tête et le nom au-dessus de chaque réponse, et la tête suit sa ligne", async () => {
    groupe = [
      ligne("m-1", null, "Préparez le conseil de jeudi."),
      ligne("m-1:redaction", REDACTION.id, "L'ordre du jour est prêt."),
      ligne("m-1:veille", VEILLE.id, "", "running"),
      ligne("m-1:subventions", SUBVENTIONS.id, "", "waiting"),
    ];
    const queryClient = client();
    const view = dessiner(queryClient, () => <GroupChat channelId={GROUPE} />);
    await view.findByText("L'ordre du jour est prêt.");

    const enTete = (agentId: string) =>
      view.container.querySelector(
        `[data-speaker="${agentId}"] [data-slot="speaker"]`,
      ) as HTMLElement;
    // Trois auteurs l'un après l'autre : chacun dit « collègue IA » après son nom (#1456).
    for (const { id, name } of [REDACTION, VEILLE, SUBVENTIONS]) {
      await waitFor(() =>
        expect(enTete(id)?.textContent).toBe(`${name}, collègue IA`),
      );
      expect(tete(enTete(id)).taille).toBe(`${SPEAKER_FACE}px`);
      expect(tete(enTete(id)).cachee).toBe(true);
    }
    expect(tete(enTete(REDACTION.id)).etat).toBe("idle");
    expect(tete(enTete(VEILLE.id)).etat).toBe("thinking");
    expect(tete(enTete(SUBVENTIONS.id)).etat).toBe("waiting");

    // Veille a fini sous les yeux de la personne : sa tête a fini.
    groupe = groupe.map((one) =>
      one.agentId === VEILLE.id
        ? { ...one, status: "completed", text: "Rien de neuf cette semaine." }
        : one,
    );
    await act(() =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(GROUPE) }),
    );
    await view.findByText("Rien de neuf cette semaine.");
    expect(tete(enTete(VEILLE.id)).etat).toBe("done");
  });

  /*
   * Escouade (#1456) : un lecteur d'écran entend « collègue IA » après le nom de qui répond, à la
   * première ligne d'un collègue IA puis quand l'auteur change ; jamais sur la ligne d'une personne,
   * et le même collègue IA qui reprend après un membre de l'équipe ne le redit pas.
   */
  test("#1456 : « collègue IA » après le nom quand l'auteur change, jamais sur la ligne d'une personne", async () => {
    const membre = (id: string, text: string): GroupMessage => ({
      ...ligne(id, null, text),
      ownerUserId: "lea",
    });
    groupe = [
      membre("m-1", "Préparez le conseil de jeudi."),
      ligne("m-1:redaction", REDACTION.id, "L'ordre du jour est prêt."),
      ligne("m-1:veille", VEILLE.id, "Rien de neuf cette semaine."),
      membre("m-2", "Et le budget ?"),
      ligne("m-2:veille", VEILLE.id, "Le budget est voté."),
      ligne("m-2:redaction", REDACTION.id, "Je l'ajoute à l'ordre du jour."),
    ];
    const view = dessiner(client(), () => <GroupChat channelId={GROUPE} />);
    await view.findByText("Je l'ajoute à l'ordre du jour.");

    const nomEntendu = (texte: string) =>
      view
        .getByText(texte)
        .closest("[data-speaker]")
        ?.querySelector('[data-slot="speaker"]')?.textContent;
    await waitFor(() =>
      expect(nomEntendu("L'ordre du jour est prêt.")).toBe(
        `${REDACTION.name}, collègue IA`,
      ),
    );
    expect(nomEntendu("Rien de neuf cette semaine.")).toBe(
      `${VEILLE.name}, collègue IA`,
    );
    // Le même collègue IA, après le message d'un membre de l'équipe : son nom seul.
    expect(nomEntendu("Le budget est voté.")).toBe(VEILLE.name);
    expect(nomEntendu("Je l'ajoute à l'ordre du jour.")).toBe(
      `${REDACTION.name}, collègue IA`,
    );

    // La ligne d'une personne : son nom, sans repère.
    const personnes = view.getAllByText("Un membre de l'équipe");
    expect(personnes).toHaveLength(2);
    for (const personne of personnes) {
      expect(personne.textContent).toBe("Un membre de l'équipe");
      expect(personne.querySelector('[data-slot="colleague-kind"]')).toBeNull();
    }
    expect(
      view.container.querySelectorAll('[data-slot="colleague-kind"]'),
    ).toHaveLength(3);
  });

  /*
   * Escouade (#1456) : un collègue IA qui n'est plus dans le groupe répond sous « Un collègue IA qui
   * n'est plus là », qui le dit déjà : pas de « , collègue IA » après, même quand l'auteur change.
   */
  test("#1456 : « Un collègue IA qui n'est plus là » ne redit pas « collègue IA »", async () => {
    groupe = [
      ligne("m-1", null, "Préparez le conseil de jeudi."),
      ligne("m-1:parti", "parti", "J'avais commencé l'ordre du jour."),
      ligne("m-1:redaction", REDACTION.id, "L'ordre du jour est prêt."),
    ];
    const view = dessiner(client(), () => <GroupChat channelId={GROUPE} />);
    await view.findByText("L'ordre du jour est prêt.");

    const enTete = (texte: string) =>
      view
        .getByText(texte)
        .closest("[data-speaker]")
        ?.querySelector('[data-slot="speaker"]') as HTMLElement;
    await waitFor(() =>
      expect(enTete("L'ordre du jour est prêt.")?.textContent).toBe(
        `${REDACTION.name}, collègue IA`,
      ),
    );
    const parti = enTete("J'avais commencé l'ordre du jour.");
    expect(parti.textContent).toBe("Un collègue IA qui n'est plus là");
    expect(parti.querySelector('[data-slot="colleague-kind"]')).toBeNull();
  });

  test("une question après avoir travaillé : ni « a fini », ni « attend votre validation »", async () => {
    groupe = [
      ligne("m-1", null, "Préparez le conseil de jeudi."),
      ligne("m-1:redaction", REDACTION.id, "", "running"),
      ligne("m-1:veille", VEILLE.id, "", "running"),
      ligne("m-1:subventions", SUBVENTIONS.id, "", "running"),
    ];
    const question = (
      id: string,
      champs: { botId: string; conversationBotId?: string; channelId: string },
    ) => ({
      id,
      threadId: `fil-${id}`,
      question: "Quel montant pour l'école ?",
      createdAt: "2026-12-08T09:00:00.000Z",
      ...champs,
    });
    boite = {
      ...boiteVide(),
      questions: [
        // Subventions pose sa question dans ce groupe.
        question("q-1", { botId: SUBVENTIONS.id, channelId: GROUPE }),
        // Veille a passé la main à Budget, qui pose la question : c'est la ligne de Veille qui attend.
        question("q-2", {
          botId: "budget",
          conversationBotId: VEILLE.id,
          channelId: GROUPE,
        }),
        // Rédaction a une question ouverte, mais dans un autre groupe : ici, elle attend une validation.
        question("q-3", { botId: REDACTION.id, channelId: "autre-groupe" }),
      ],
    };
    const queryClient = client();
    const view = dessiner(queryClient, () => <GroupChat channelId={GROUPE} />);
    for (const { id } of [REDACTION, VEILLE, SUBVENTIONS])
      await waitFor(() =>
        expect(tete(enTeteDeGroupe(view, id)).etat).toBe("thinking"),
      );
    await waitFor(() =>
      expect(
        queryClient.getQueryData(approvalInboxOptions().queryKey),
      ).toBeDefined(),
    );

    // Les trois lignes passent à `waiting` sous les yeux de la personne.
    groupe = groupe.map((one) =>
      one.agentId ? { ...one, status: "waiting" } : one,
    );
    await act(() =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(GROUPE) }),
    );
    await waitFor(() =>
      expect(view.container.querySelector(".tool-line-running")).toBeNull(),
    );
    // La boîte relue après le passage (Rédaction dit alors attendre sa validation) : les deux
    // questions de ce groupe laissent leurs têtes au repos.
    await waitFor(() =>
      expect(tete(enTeteDeGroupe(view, REDACTION.id)).etat).toBe("waiting"),
    );
    expect(tete(enTeteDeGroupe(view, SUBVENTIONS.id)).etat).toBe("idle");
    expect(tete(enTeteDeGroupe(view, VEILLE.id)).etat).toBe("idle");
  });

  test("une ligne en échec n'a rien fini ; une demande d'accès, ligne à part, est au repos", async () => {
    groupe = [
      ligne("m-1", null, "Préparez le conseil de jeudi."),
      ligne("m-1:veille", VEILLE.id, "", "running"),
      ligne("m-1:subventions", SUBVENTIONS.id, "", "running"),
    ];
    const queryClient = client();
    const view = dessiner(queryClient, () => <GroupChat channelId={GROUPE} />);
    for (const { id } of [VEILLE, SUBVENTIONS])
      await waitFor(() =>
        expect(tete(enTeteDeGroupe(view, id)).etat).toBe("thinking"),
      );

    // Veille échoue. Subventions répond, puis demande l'accès au compte Grist d'un membre : le
    // serveur ajoute la demande en ligne à part, terminée (`postConsents`).
    const DEMANDE = "Subventions demande l'accès à votre compte Grist.";
    groupe = [
      ...groupe.map((one) =>
        one.agentId === VEILLE.id
          ? { ...one, status: "failed" as const }
          : one.agentId === SUBVENTIONS.id
            ? {
                ...one,
                status: "completed" as const,
                text: "Il me faut le tableau des dossiers.",
              }
            : one,
      ),
      {
        ...ligne("m-1:subventions:consent:grist", SUBVENTIONS.id, DEMANDE),
        consent: { botId: SUBVENTIONS.id, serverId: "grist" },
      },
    ];
    await act(() =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(GROUPE) }),
    );
    await view.findByText("Il me faut le tableau des dossiers.");
    expect(tete(enTeteDeGroupe(view, VEILLE.id)).etat).toBe("idle");
    expect(tete(enTeteDeGroupe(view, SUBVENTIONS.id)).etat).toBe("done");
    const lignes = view.container.querySelectorAll(
      `[data-speaker="${SUBVENTIONS.id}"]`,
    );
    expect(lignes).toHaveLength(2);
    const demande = lignes[1] as HTMLElement;
    expect(demande.textContent).toContain("Grist");
    expect(
      tete(demande.querySelector('[data-slot="speaker"]') as HTMLElement).etat,
    ).toBe("idle");
  });

  test("une question qui arrive avec le passage à `waiting`, un autre collègue IA au travail ensuite : jamais « attend votre validation »", async () => {
    groupe = [
      ligne("m-1", null, "Préparez le conseil de jeudi."),
      ligne("m-1:subventions", SUBVENTIONS.id, "", "running"),
      ligne("m-1:redaction", REDACTION.id, "", "queued"),
      ligne("m-1:veille", VEILLE.id, "", "queued"),
    ];
    const queryClient = client();
    const view = dessiner(queryClient, () => <GroupChat channelId={GROUPE} />);
    await waitFor(() =>
      expect(tete(enTeteDeGroupe(view, SUBVENTIONS.id)).etat).toBe("thinking"),
    );
    await waitFor(() =>
      expect(
        queryClient.getQueryData(approvalInboxOptions().queryKey),
      ).toBeDefined(),
    );
    // Le serveur répond à la boîte avec un peu de retard, comme un vrai réseau.
    boiteLente = true;
    const vus: (string | null)[] = [];
    const guet = setInterval(() => {
      const etat = tete(enTeteDeGroupe(view, SUBVENTIONS.id)).etat;
      if (vus.at(-1) !== etat) vus.push(etat);
    }, 5);
    try {
      // Subventions pose sa question : elle naît avec le passage à `waiting`, et Rédaction travaille.
      boite = {
        ...boiteVide(),
        questions: [
          {
            id: "q-1",
            botId: SUBVENTIONS.id,
            threadId: "fil-q-1",
            channelId: GROUPE,
            question: "Quel montant pour l'école ?",
            createdAt: "2026-12-08T09:00:00.000Z",
          },
        ],
      };
      groupe = groupe.map((one) =>
        one.agentId === SUBVENTIONS.id
          ? { ...one, status: "waiting" as const }
          : one.agentId === REDACTION.id
            ? { ...one, status: "running" as const }
            : one,
      );
      await act(() =>
        queryClient.invalidateQueries({ queryKey: groupKeys.detail(GROUPE) }),
      );
      await waitFor(() =>
        expect(tete(enTeteDeGroupe(view, REDACTION.id)).etat).toBe("thinking"),
      );
      // La boîte est relue sans attendre la fin du groupe : la question est là, sa tête au repos.
      await waitFor(() =>
        expect(view.getByText("Quel montant pour l'école ?")).toBeTruthy(),
      );
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    } finally {
      clearInterval(guet);
    }
    expect(vus).not.toContain("waiting");
    expect(tete(enTeteDeGroupe(view, SUBVENTIONS.id)).etat).toBe("idle");

    // Rédaction attend une validation, et Veille travaille ensuite : sa tête le dit sans attendre.
    groupe = groupe.map((one) =>
      one.agentId === REDACTION.id
        ? { ...one, status: "waiting" as const }
        : one.agentId === VEILLE.id
          ? { ...one, status: "running" as const }
          : one,
    );
    await act(() =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(GROUPE) }),
    );
    await waitFor(() =>
      expect(tete(enTeteDeGroupe(view, REDACTION.id)).etat).toBe("waiting"),
    );
    expect(tete(enTeteDeGroupe(view, VEILLE.id)).etat).toBe("thinking");
  });

  test("un groupe ouvert avant la lecture de la boîte, une question en attente : jamais « attend votre validation »", async () => {
    groupe = [
      ligne("m-1", null, "Préparez le conseil de jeudi."),
      ligne("m-1:subventions", SUBVENTIONS.id, "", "waiting"),
      ligne("m-1:redaction", REDACTION.id, "", "waiting"),
    ];
    // Subventions attend sa réponse à une question ; Rédaction, une validation. La boîte répond avec
    // du retard : le groupe s'affiche avant de l'avoir lue.
    boite = {
      ...boiteVide(),
      questions: [
        {
          id: "q-1",
          botId: SUBVENTIONS.id,
          threadId: "fil-q-1",
          channelId: GROUPE,
          question: "Quel montant pour l'école ?",
          createdAt: "2026-12-08T09:00:00.000Z",
        },
      ],
    };
    boiteLente = true;
    const queryClient = client();
    const vus: (string | null)[] = [];
    const view = dessiner(queryClient, () => <GroupChat channelId={GROUPE} />);
    const guet = setInterval(() => {
      const face = enTeteDeGroupe(view, SUBVENTIONS.id);
      if (!face) return;
      const etat = tete(face).etat;
      if (vus.at(-1) !== etat) vus.push(etat);
    }, 5);
    try {
      // La boîte lue, Rédaction dit attendre sa validation.
      await waitFor(() =>
        expect(tete(enTeteDeGroupe(view, REDACTION.id)).etat).toBe("waiting"),
      );
    } finally {
      clearInterval(guet);
    }
    expect(vus.length).toBeGreaterThan(0);
    expect(vus).not.toContain("waiting");
    expect(tete(enTeteDeGroupe(view, SUBVENTIONS.id)).etat).toBe("idle");
  });

  test("une ligne finie pendant qu'un autre collègue IA travaille encore a fini, sans attendre la boîte", async () => {
    groupe = [
      ligne("m-1", null, "Préparez le conseil de jeudi."),
      ligne("m-1:veille", VEILLE.id, "", "running"),
      ligne("m-1:subventions", SUBVENTIONS.id, "", "queued"),
    ];
    const queryClient = client();
    const view = dessiner(queryClient, () => <GroupChat channelId={GROUPE} />);
    await waitFor(() =>
      expect(tete(enTeteDeGroupe(view, VEILLE.id)).etat).toBe("thinking"),
    );
    // En file, Subventions réfléchit déjà, comme une ligne en cours.
    expect(tete(enTeteDeGroupe(view, SUBVENTIONS.id)).etat).toBe("thinking");
    groupe = groupe.map((one) =>
      one.agentId === VEILLE.id
        ? { ...one, status: "completed" as const, text: "Rien de neuf." }
        : one.agentId === SUBVENTIONS.id
          ? { ...one, status: "running" as const }
          : one,
    );
    await act(() =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(GROUPE) }),
    );
    await view.findByText("Rien de neuf.");
    await waitFor(() =>
      expect(tete(enTeteDeGroupe(view, VEILLE.id)).etat).toBe("done"),
    );
    expect(tete(enTeteDeGroupe(view, SUBVENTIONS.id)).etat).toBe("thinking");
  });

  /*
   * Escouade (#787) : la même règle qu'en tête-à-tête. Une question qui attend la réponse de la
   * personne n'est pas une fin, même quand elle arrive après la réponse : celle du collègue IA à qui
   * il a passé le relais vient dans le groupe à son nom (#698), et sa ligne, elle, est terminée.
   */
  test("une question qui arrive par un relais après sa réponse : sa tête quitte « a fini » pour le repos", async () => {
    groupe = [
      ligne("m-1", null, "Préparez le conseil de jeudi."),
      ligne("m-1:veille", VEILLE.id, "", "running"),
    ];
    const queryClient = client();
    const view = dessiner(queryClient, () => <GroupChat channelId={GROUPE} />);
    await waitFor(() =>
      expect(tete(enTeteDeGroupe(view, VEILLE.id)).etat).toBe("thinking"),
    );
    await waitFor(() =>
      expect(
        queryClient.getQueryData(approvalInboxOptions().queryKey),
      ).toBeDefined(),
    );

    // Veille répond qu'elle a passé le relais à Budget : sa ligne est terminée, elle a fini.
    const RELAIS = "J'ai demandé à Budget le montant voté pour l'école.";
    groupe = groupe.map((one) =>
      one.agentId === VEILLE.id
        ? { ...one, status: "completed" as const, text: RELAIS }
        : one,
    );
    await act(() =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(GROUPE) }),
    );
    await view.findByText(RELAIS);
    await waitFor(() =>
      expect(tete(enTeteDeGroupe(view, VEILLE.id)).etat).toBe("done"),
    );

    // Budget a besoin de la personne : sa question arrive dans le groupe, au nom de Veille.
    boite = {
      ...boiteVide(),
      questions: [
        {
          id: "q-1",
          botId: "budget",
          conversationBotId: VEILLE.id,
          threadId: "fil-veille-groupe-540",
          channelId: GROUPE,
          question: "Quel montant pour l'école ?",
          createdAt: "2026-12-08T09:00:00.000Z",
        },
      ],
    };
    await act(() =>
      queryClient.invalidateQueries({
        queryKey: approvalInboxOptions().queryKey,
      }),
    );
    await view.findByText("Quel montant pour l'école ?");
    // Veille attend votre réponse : sa tête est au repos, comme en tête-à-tête.
    await waitFor(() =>
      expect(tete(enTeteDeGroupe(view, VEILLE.id)).etat).toBe("idle"),
    );
  });

  /*
   * Escouade (#795) : la tête de chaque collègue IA, dans un groupe, est celle de sa graine (sa liste
   * de collègues IA, comme la barre de gauche) ; son identifiant ne sert qu'à défaut de graine.
   */
  test("la tête de chaque collègue IA est la sienne : celle de sa graine, pas de son identifiant", async () => {
    groupe = [
      ligne("m-1", null, "Préparez le conseil de jeudi."),
      ligne("m-1:redaction", REDACTION.id, "L'ordre du jour est prêt."),
      ligne("m-1:veille", VEILLE.id, "Rien de neuf cette semaine."),
    ];
    const view = dessiner(client(), () => <GroupChat channelId={GROUPE} />);
    await view.findByText("Rien de neuf cette semaine.");
    for (const { id, avatarSeed } of [REDACTION, VEILLE]) {
      // Sa graine et son identifiant donnent deux têtes différentes : sinon le test ne prouverait rien.
      expect(allure(avatarSeed)).not.toBe(allure(id));
      await waitFor(() =>
        expect(allureDe(enTeteDeGroupe(view, id))).toBe(allure(avatarSeed)),
      );
    }
  });

  /*
   * Escouade (#795) : le groupe relit la boîte des validations toutes les 10 secondes. Une ligne
   * passée à `waiting` sous les yeux de la personne la suit jusqu'à la première relecture, pour
   * savoir ce qu'elle attend ; ensuite, ni elle ni une autre ne se redessine à chaque lecture. Les
   * rendus sont comptés par un `Profiler` autour du groupe : une boîte relue sans rien de neuf ne
   * touche que l'en-tête des lignes, rien d'autre du groupe.
   */
  test("une boîte relue sans rien de neuf ne redessine aucun en-tête, ni celui d'une ligne qui a attendu sous les yeux", async () => {
    groupe = [
      ligne("m-1", null, "Préparez le conseil de jeudi."),
      ligne("m-1:subventions", SUBVENTIONS.id, "", "running"),
      ligne("m-1:redaction", REDACTION.id, "", "running"),
    ];
    const queryClient = client();
    let rendus = 0;
    const view = dessiner(queryClient, () => (
      <Profiler
        id="groupe"
        onRender={() => {
          rendus += 1;
        }}
      >
        <GroupChat channelId={GROUPE} />
      </Profiler>
    ));
    // Tout est lu : le groupe, la liste des collègues IA (la graine de chaque tête), la boîte.
    for (const { id, avatarSeed } of [SUBVENTIONS, REDACTION])
      await waitFor(() =>
        expect(allureDe(enTeteDeGroupe(view, id))).toBe(allure(avatarSeed)),
      );
    await waitFor(() =>
      expect(
        queryClient.getQueryData(approvalInboxOptions().queryKey),
      ).toBeDefined(),
    );
    // Le `Profiler` compte bien les rendus du groupe.
    expect(rendus).toBeGreaterThan(0);

    /** Le temps que React Query prévienne les têtes (après la tâche en cours), et qu'elles se dessinent. */
    const laisserDessiner = () =>
      act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    /** Rendus du groupe pendant trois lectures de la boîte, comme le minuteur du groupe les fait. */
    const rendusSurTroisLectures = async () => {
      await laisserDessiner();
      rendus = 0;
      for (let fois = 0; fois < 3; fois++) {
        const avant = queryClient.getQueryState(
          approvalInboxOptions().queryKey,
        )?.dataUpdatedAt;
        await act(() =>
          queryClient.refetchQueries({
            queryKey: approvalInboxOptions().queryKey,
          }),
        );
        // Relue pour de vrai, la même boîte.
        expect(
          queryClient.getQueryState(approvalInboxOptions().queryKey)
            ?.dataUpdatedAt,
        ).toBeGreaterThan(avant ?? 0);
        await laisserDessiner();
      }
      return rendus;
    };

    // Subventions pose une question, Rédaction attend une validation : les deux lignes passent à
    // `waiting` sous les yeux. La relecture qui suit leur dit ce qu'elles attendent.
    boite = {
      ...boiteVide(),
      questions: [
        {
          id: "q-1",
          botId: SUBVENTIONS.id,
          threadId: "fil-q-1",
          channelId: GROUPE,
          question: "Quel montant pour l'école ?",
          createdAt: "2026-12-08T09:00:00.000Z",
        },
      ],
    };
    groupe = groupe.map((one) =>
      one.agentId ? { ...one, status: "waiting" as const } : one,
    );
    await act(() =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(GROUPE) }),
    );
    await view.findByText("Quel montant pour l'école ?");
    await waitFor(() =>
      expect(tete(enTeteDeGroupe(view, REDACTION.id)).etat).toBe("waiting"),
    );
    // Subventions attend votre réponse : sa tête est au repos, et le reste tant qu'elle attend.
    expect(tete(enTeteDeGroupe(view, SUBVENTIONS.id)).etat).toBe("idle");
    expect(await rendusSurTroisLectures()).toBe(0);

    // La validation donnée, Rédaction reprend, puis finit : sa ligne n'attend plus, la boîte ne la
    // redessine pas.
    groupe = groupe.map((one) =>
      one.agentId === REDACTION.id
        ? { ...one, status: "running" as const }
        : one,
    );
    await act(() =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(GROUPE) }),
    );
    await waitFor(() =>
      expect(tete(enTeteDeGroupe(view, REDACTION.id)).etat).toBe("thinking"),
    );
    groupe = groupe.map((one) =>
      one.agentId === REDACTION.id
        ? {
            ...one,
            status: "completed" as const,
            text: "Le courrier est parti.",
          }
        : one,
    );
    await act(() =>
      queryClient.invalidateQueries({ queryKey: groupKeys.detail(GROUPE) }),
    );
    await view.findByText("Le courrier est parti.");
    expect(tete(enTeteDeGroupe(view, REDACTION.id)).etat).toBe("done");
    expect(await rendusSurTroisLectures()).toBe(0);
    expect(tete(enTeteDeGroupe(view, SUBVENTIONS.id)).etat).toBe("idle");
  });
});

/** Le résultat JSON d'une consultation, encodé une fois de plus, comme le magasin le garde. */
function rendue(collegue: Profil, reponse: string): string {
  return JSON.stringify(
    JSON.stringify({
      threadId: "55569917-dab5-85b7-81b6-84d597211f6e",
      steps: 2,
      colleague: { id: collegue.id, name: collegue.name },
      answer: reponse,
    }),
  );
}

/** Une consultation en échec, telle que le serveur la rend. */
function echouee(collegue: Profil, personne: string): string {
  return JSON.stringify(
    JSON.stringify({
      threadId: "55569917-dab5-85b7-81b6-84d597211f6e",
      steps: 1,
      colleague: { id: collegue.id, name: collegue.name },
      error: `${collegue.name} n'a pas répondu à temps. Réponds sans sa réponse et dis-le.`,
      personne,
    }),
  );
}

/** Un refus, derrière `Refused.`, avec la ligne de la personne. */
function refusee(modele: string, personne: string): string {
  return JSON.stringify(`Refused. ${modele}${ligneDeLaPersonne(personne)}`);
}

/** La consultation de Subventions et Veille, avec ce que chacune a rendu, tel quel. */
function consultationFinie(contenus: [string, string]): Message[] {
  return [
    ...consultation(),
    ...[SUBVENTIONS, VEILLE].map((collegue, rang) => ({
      id: `resultat-appel-${collegue.id}`,
      role: "tool" as const,
      toolCallId: `appel-${collegue.id}`,
      content: contenus[rang] ?? "",
    })),
  ];
}

/** Les têtes de la ligne repliée d'une consultation, la première ligne qui en porte. */
function tetesDeLaLigne(view: ReturnType<typeof render>) {
  const resume = [...view.container.querySelectorAll("summary")].find(
    (one) => one.querySelector("[data-colleague-state]") !== null,
  );
  return [
    ...(resume?.querySelectorAll<HTMLElement>("[data-colleague-state]") ?? []),
  ].map((face) => ({
    nom: face.getAttribute("aria-label")?.split(",")[0],
    etat: face.getAttribute("data-colleague-state"),
  }));
}

/** Un tour du chef d'équipe qui consulte Subventions et Veille ; leurs réponses, si elles sont là. */
function consultation(
  reponses?: [string, string],
  collegues: Profil[] = [SUBVENTIONS, VEILLE],
): Message[] {
  const appels = collegues.map((collegue) => ({
    id: `appel-${collegue.id}`,
    collegue,
  }));
  return [
    user("demande", "Où en est le dossier de subvention de Saint-Martin ?"),
    {
      id: "appels",
      role: "assistant",
      content: "",
      toolCalls: appels.map(({ id, collegue }) => ({
        id,
        type: "function" as const,
        function: {
          name: "run_subagent",
          arguments: JSON.stringify({
            task: "Quels dispositifs pour l'école de Saint-Martin ?",
            answer: "Une liste, avec les sources.",
            colleague: collegue.id,
          }),
        },
      })),
    },
    ...(reponses
      ? appels.map(({ id, collegue }, rang) => ({
          id: `resultat-${id}`,
          role: "tool" as const,
          toolCallId: id,
          content: rendue(collegue, reponses[rang] ?? ""),
        }))
      : []),
  ];
}

/** Le fil du chef d'équipe, sans en-tête de qui répond : seules les têtes des consultés comptent ici. */
function FilDuChef({ depart }: { depart: Tour }) {
  const [tour, setTour] = useState(depart);
  changer = setTour;
  return (
    <CopilotChatConfigurationProvider
      agentId={channelAgentId("conversation-du-chef")}
      threadId="55569917-dab5-8e00-871d-f32189296876"
    >
      <ChatTranscript
        busy={tour.busy}
        messages={tour.messages}
        restoring={false}
      />
    </CopilotChatConfigurationProvider>
  );
}

describe("la tête montre la réflexion et la consultation", () => {
  test("« Réflexion… » après un outil : la tête de la réponse réfléchit, sans en dessiner une autre", async () => {
    const view = dessiner(client(), () => (
      <Fil
        depart={{
          busy: true,
          messages: [
            user("u1", "Ouvre les délibérations."),
            appel("c1"),
            resultat("c1"),
          ],
        }}
      />
    ));
    const reflexion = await view.findByText("Réflexion…");
    // La ligne seule, sans tête ni nom : ils sont déjà sur l'étape, en haut de la réponse.
    expect(reflexion.closest('[data-slot="thinking"]')).toBeNull();
    const enTetes = view.container.querySelectorAll('[data-slot="speaker"]');
    expect(enTetes).toHaveLength(1);
    expect(enTetes[0]?.getAttribute("data-speaker-state")).toBe("thinking");
  });

  test("un tour arrêté sans réponse n'a rien fini : la tête revient au repos", async () => {
    const queryClient = client();
    const demande = user("u1", "Ouvre les délibérations.");
    const view = dessiner(queryClient, () => (
      <Fil depart={{ busy: true, messages: [demande, appel("c1")] }} />
    ));
    const etat = () =>
      view.container
        .querySelector('[data-slot="speaker"]')
        ?.getAttribute("data-speaker-state");
    await waitFor(() => expect(etat()).toBe("working"));

    act(() =>
      changer({
        busy: false,
        messages: [demande, appel("c1"), resultat("c1")],
        stopped: "Le service des modèles ne répond pas.",
      }),
    );
    await boiteRelue(queryClient);
    await waitFor(() => expect(etat()).not.toBe("working"));
    expect(etat()).toBe("idle");
  });

  test("l'arrêt d'un tour, pas à pas : posé pendant le tour, puis sa fin, puis un travail qui reprend", () => {
    // Arrêté pendant qu'il travaille (le bouton), puis le travail cesse, puis un relais commence.
    expect(suiteDeLArret("aucun", true, true)).toBe("tour");
    expect(suiteDeLArret("tour", true, true)).toBe("tour");
    expect(suiteDeLArret("tour", true, false)).toBe("fini");
    expect(suiteDeLArret("fini", true, false)).toBe("fini");
    expect(suiteDeLArret("fini", true, true)).toBe("use");
    expect(suiteDeLArret("use", true, false)).toBe("use");
    // Arrêté une fois le travail fini (une panne lue après la fin du tour).
    expect(suiteDeLArret("aucun", true, false)).toBe("fini");
    // Le tour suivant efface l'arrêt.
    for (const arret of ["tour", "fini", "use"] as const)
      expect(suiteDeLArret(arret, false, true)).toBe("aucun");
  });

  test("l'arrêt ne vaut que pour son tour : un relais qui finit ensuite a fini", async () => {
    type EnTete = { turn: ConversationTurn; work: ChannelWork[] };
    let changerEnTete: (etat: EnTete) => void = () => {};
    function TeteDeLEnTete() {
      const [etat, setEtat] = useState<EnTete>({
        turn: { channelId: "conversation-540", working: true, thinking: true },
        work: [],
      });
      changerEnTete = setEtat;
      return (
        <ConversationAvatar
          agentIds={[REDACTION.id]}
          channelId="conversation-540"
          size={22}
          threadId="fil-540"
          turn={etat.turn}
          work={etat.work}
        />
      );
    }
    const queryClient = client();
    const view = dessiner(queryClient, () => <TeteDeLEnTete />);
    const etat = () =>
      view.container
        .querySelector("[data-colleague-state]")
        ?.getAttribute("data-colleague-state");
    await waitFor(() => expect(etat()).toBe("thinking"));

    // Le tour s'arrête sans réponse : au repos.
    const arrete: ConversationTurn = {
      channelId: "conversation-540",
      working: false,
      thinking: false,
      stopped: true,
    };
    act(() => changerEnTete({ turn: arrete, work: [] }));
    await boiteRelue(queryClient);
    await waitFor(() => expect(etat()).not.toBe("working"));
    expect(etat()).toBe("idle");

    // Puis Veille, à qui il a posé une question avant, répond : un relais court, puis finit.
    const relais: ChannelWork = {
      kind: "handoff",
      key: "relais-1",
      botId: VEILLE.id,
      botName: VEILLE.name,
      since: "2026-12-08T09:00:00.000Z",
    };
    act(() => changerEnTete({ turn: arrete, work: [relais] }));
    await waitFor(() => expect(etat()).toBe("working"));
    act(() => changerEnTete({ turn: arrete, work: [] }));
    await boiteRelue(queryClient);
    await waitFor(() => expect(etat()).toBe("done"));
  });

  test("une validation attendue dans cette conversation : la tête attend", async () => {
    boite = {
      ...boiteVide(),
      requests: [
        {
          id: "validation-1",
          status: "pending",
          createdAt: "2026-12-08T09:00:00.000Z",
          decidedAt: null,
          action: {
            botId: REDACTION.id,
            toolRef: "computer/navigate",
            effect: "read",
            scope: "computer",
            threadId: "fil-540",
            toolCallId: "autre-appel",
            args: {},
            target: {},
            policy: {
              behaviour: "ask",
              source: "rule",
              reason: "Vous avez demandé à être consulté avant.",
            },
          },
        },
      ],
    };
    const view = dessiner(client(), () => (
      <Fil
        depart={{
          busy: false,
          messages: [
            user("u1", "Ouvre les délibérations."),
            assistant("a1", "Je les ouvre dès que vous validez."),
          ],
        }}
      />
    ));
    await view.findByText("Je les ouvre dès que vous validez.");
    await waitFor(() =>
      expect(
        enTeteDe(view, "Je les ouvre dès que vous validez.")?.getAttribute(
          "data-speaker-state",
        ),
      ).toBe("waiting"),
    );
  });

  test("une consultation en échec sous les yeux de la personne : sa tête n'a rien fini", async () => {
    const queryClient = client();
    queryClient.setQueryData(agentKeys.list(false), [
      SUBVENTIONS,
      VEILLE,
    ] as AgentProfile[]);
    const view = dessiner(queryClient, () => (
      <FilDuChef depart={{ busy: true, messages: consultation() }} />
    ));
    await waitFor(() =>
      expect(tetesDeLaLigne(view).map((one) => one.etat)).toEqual([
        "working",
        "working",
      ]),
    );

    act(() =>
      changer({
        busy: false,
        messages: [
          ...consultationFinie([
            echouee(
              SUBVENTIONS,
              "Subventions n'a pas répondu dans les 4 minutes.",
            ),
            rendue(VEILLE, "Un décret de 2025."),
          ]),
          assistant(
            "synthese",
            "Un décret à suivre ; Subventions n'a pas pu répondre.",
          ),
        ],
      }),
    );
    await view.findByText(
      "Un décret à suivre ; Subventions n'a pas pu répondre.",
    );
    await waitFor(() =>
      expect(tetesDeLaLigne(view)).toEqual([
        { nom: SUBVENTIONS.name, etat: "idle" },
        { nom: VEILLE.name, etat: "done" },
      ]),
    );
  });

  test("une consultation arrêtée avant sa réponse : ses spécialistes n'ont rien fini", async () => {
    const queryClient = client();
    queryClient.setQueryData(agentKeys.list(false), [
      SUBVENTIONS,
      VEILLE,
    ] as AgentProfile[]);
    const view = dessiner(queryClient, () => (
      <FilDuChef depart={{ busy: true, messages: consultation() }} />
    ));
    await waitFor(() =>
      expect(tetesDeLaLigne(view).map((one) => one.etat)).toEqual([
        "working",
        "working",
      ]),
    );

    // Le tour s'arrête (Arrêter, ou une panne) avant que les consultations rendent quoi que ce soit.
    act(() => changer({ busy: false, messages: consultation() }));
    await waitFor(() =>
      expect(tetesDeLaLigne(view)).toEqual([
        { nom: SUBVENTIONS.name, etat: "idle" },
        { nom: VEILLE.name, etat: "idle" },
      ]),
    );
  });

  test("un spécialiste qu'on n'a pas pu consulter n'a pas de tête sur la ligne", async () => {
    const queryClient = client();
    queryClient.setQueryData(agentKeys.list(false), [
      SUBVENTIONS,
      VEILLE,
    ] as AgentProfile[]);
    const view = dessiner(queryClient, () => (
      <FilDuChef
        depart={{
          busy: false,
          messages: [
            ...consultationFinie([
              rendue(SUBVENTIONS, "Deux dispositifs."),
              refusee(
                "Consultation refusée : Veille est en pause. Réponds sans lui et dis-le.",
                "Veille est en pause : il n'a pas été consulté.",
              ),
            ]),
            assistant("synthese", "Deux dispositifs ; Veille est en pause."),
          ],
        }}
      />
    ));
    await view.findByText("Deux dispositifs ; Veille est en pause.");
    await waitFor(() =>
      expect(tetesDeLaLigne(view)).toEqual([
        { nom: SUBVENTIONS.name, etat: "idle" },
      ]),
    );
  });

  test("« Réflexion… » sous la tête qui réfléchit, la tête qui travaille pendant un outil, puis a fini", async () => {
    const queryClient = client();
    const demande = user("u1", "Ouvre les délibérations.");
    const view = dessiner(queryClient, () => (
      <Fil depart={{ busy: true, messages: [demande] }} />
    ));

    // Rien n'est encore dit : la tête et le nom au-dessus de « Réflexion… », et la tête réfléchit.
    const reflexion = await view.findByText("Réflexion…");
    const attente = reflexion.closest('[data-slot="thinking"]') as HTMLElement;
    const avant = attente.querySelector('[data-slot="speaker"]') as HTMLElement;
    // La première ligne de qui répond du fil : « collègue IA » après le nom (#1456).
    expect(avant.textContent).toBe(`${REDACTION.name}, collègue IA`);
    expect(avant.getAttribute("data-speaker-state")).toBe("thinking");
    expect(tete(avant)).toEqual({
      etat: "thinking",
      taille: `${SPEAKER_FACE}px`,
      cachee: true,
    });

    // Un appel d'outil attend son résultat : la tête de sa ligne travaille, et elle seule.
    act(() => changer({ busy: true, messages: [demande, appel("c1")] }));
    await waitFor(() =>
      expect(
        view.container.querySelector('[data-speaker-state="working"]'),
      ).not.toBeNull(),
    );
    expect(
      view.container.querySelectorAll('[data-slot="speaker"]'),
    ).toHaveLength(1);
    expect(view.queryByText("Réflexion…")).toBeNull();

    // La réponse est là et le tour fini : la tête attend la relecture de la boîte des validations,
    // puis, sans carte pour lui, elle a fini. Les lectures parties pendant le tour sont revenues :
    // sur la page, la fin du tour relance la sienne et annule celles qui couraient encore
    // (`invalidateQueries` dans `channel-chat.tsx`). Celle de la fin prend le temps d'un réseau lent.
    await waitFor(() =>
      expect(
        queryClient.isFetching({ queryKey: approvalInboxOptions().queryKey }),
      ).toBe(0),
    );
    boiteLente = true;
    act(() =>
      changer({
        busy: false,
        messages: [
          demande,
          appel("c1"),
          resultat("c1"),
          assistant("a1", "Elles sont ouvertes."),
        ],
      }),
    );
    await view.findByText("Elles sont ouvertes.");
    const enTete = () =>
      view.container.querySelector('[data-slot="speaker"]') as HTMLElement;
    expect(enTete().getAttribute("data-speaker-state")).toBe("working");
    await boiteRelue(queryClient);
    await waitFor(() =>
      expect(enTete().getAttribute("data-speaker-state")).toBe("done"),
    );
    expect(tete(enTete()).etat).toBe("done");
  });

  test("la ligne d'une consultation porte la tête de chaque spécialiste : il travaille, puis a fini", async () => {
    const queryClient = client();
    queryClient.setQueryData(agentKeys.list(false), [
      SUBVENTIONS,
      VEILLE,
    ] as AgentProfile[]);
    const view = dessiner(queryClient, () => (
      <FilDuChef depart={{ busy: true, messages: consultation() }} />
    ));

    const ligne = (texte: string) =>
      view.getByText(texte).closest("summary") as HTMLElement;
    await view.findByText("Consulte Subventions et Veille…");
    const enCours = ligne("Consulte Subventions et Veille…");
    await waitFor(() =>
      expect(enCours.querySelectorAll("[data-colleague-state]")).toHaveLength(
        2,
      ),
    );
    const tetes = () =>
      [
        ...ligne(
          view.queryByText("Consulté Subventions et Veille")
            ? "Consulté Subventions et Veille"
            : "Consulte Subventions et Veille…",
        ).querySelectorAll<HTMLElement>("[data-colleague-state]"),
      ].map((face) => ({
        nom: face.getAttribute("aria-label")?.split(",")[0],
        etat: face.getAttribute("data-colleague-state"),
        taille: face.style.width,
        cachee: face.closest('[aria-hidden="true"]') !== null,
      }));
    expect(tetes()).toEqual(
      [SUBVENTIONS, VEILLE].map(({ name }) => ({
        nom: name,
        etat: "working",
        taille: `${CONSULTED_FACE}px`,
        cachee: true,
      })),
    );
    // Les têtes prennent la place de l'icône des sous-tâches, quand toutes en sont.
    expect(enCours.querySelector('[data-kind="subtask"]')).toBeNull();

    // Les deux ont rendu leur réponse sous les yeux de la personne : leurs têtes ont fini.
    act(() =>
      changer({
        busy: false,
        messages: [
          ...consultation(["Deux dispositifs.", "Un décret de 2025."]),
          assistant("synthese", "Deux dispositifs, et un décret à suivre."),
        ],
      }),
    );
    await view.findByText("Consulté Subventions et Veille");
    await waitFor(() =>
      expect(tetes().map((one) => one.etat)).toEqual(["done", "done"]),
    );
  });

  test("quatre spécialistes consultés : trois têtes sur la ligne", async () => {
    const queryClient = client();
    const quatre = [SUBVENTIONS, VEILLE, REDACTION, COURRIER];
    queryClient.setQueryData(agentKeys.list(false), quatre as AgentProfile[]);
    const view = dessiner(queryClient, () => (
      <FilDuChef
        depart={{ busy: true, messages: consultation(undefined, quatre) }}
      />
    ));
    await waitFor(() => expect(tetesDeLaLigne(view)).toHaveLength(3));
    expect(tetesDeLaLigne(view).map((one) => one.nom)).toEqual([
      SUBVENTIONS.name,
      VEILLE.name,
      REDACTION.name,
    ]);
  });

  test("une consultation rouverte plus tard montre ses spécialistes au repos", async () => {
    const queryClient = client();
    queryClient.setQueryData(agentKeys.list(false), [
      SUBVENTIONS,
      VEILLE,
    ] as AgentProfile[]);
    const view = dessiner(queryClient, () => (
      <FilDuChef
        depart={{
          busy: false,
          messages: [
            ...consultation(["Deux dispositifs.", "Un décret de 2025."]),
            assistant("synthese", "Deux dispositifs, et un décret à suivre."),
          ],
        }}
      />
    ));
    const label = await view.findByText("Consulté Subventions et Veille");
    const faces = (label.closest("summary") as HTMLElement).querySelectorAll(
      "[data-colleague-state]",
    );
    expect(
      [...faces].map((face) => face.getAttribute("data-colleague-state")),
    ).toEqual(["idle", "idle"]);
  });
});

describe("le profil s'ouvre sur le collègue", () => {
  const LONG =
    "Je relis les délibérations du conseil municipal, je repère les décisions qui engagent la commune, je prépare les extraits pour la préfecture et je signale les échéances à venir, jour par jour.";
  const agent: AgentProfile = {
    id: REDACTION.id,
    name: REDACTION.name,
    title: "Secrétariat du conseil",
    roleDescription: LONG,
    avatarSeed: REDACTION.avatarSeed,
    visibility: "private",
    endpoint: null,
    builtIn: true,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: false,
    mine: false,
  };

  function seed(queryClient: QueryClient) {
    queryClient.setQueryData(botLifecycleKeys.activity(agent.id), {
      inProgress: [],
      scheduled: [],
      completed: [],
    });
    queryClient.setQueryData(botLifecycleKeys.lifecycle(agent.id), {
      paused: false,
      notify: "all",
    });
    queryClient.setQueryData(approvalInboxOptions().queryKey, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    queryClient.setQueryData(["tasks", "list"], []);
    queryClient.setQueryData(["proactive", "suggestions"], []);
    queryClient.setQueryData(authKeys.currentUser(), {
      id: "moi",
      email: "moi@exemple.test",
      role: "user",
    });
    queryClient.setQueryData(teamBotKeys.all, { teamBots: [] });
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      edition: "team",
    });
    queryClient.setQueryData(deliveryKey, { available: [], bindings: [] });
    queryClient.setQueryData(sharedUseKeys.bot(agent.id), { apps: [] });
  }

  test("sa tête (80 px) au-dessus de son nom, puis ce qu'il fait, en entier, avant ses réglages", async () => {
    const queryClient = client();
    seed(queryClient);
    profil = agent;
    queryClient.setQueryData(agentKeys.detail(agent.id), agent);
    const view = dessiner(queryClient, () => (
      <BotProfilePage agentId={agent.id} />
    ));

    const titre = await view.findByRole("heading", {
      name: REDACTION.name,
      level: 1,
    });
    const entete = titre.closest('[data-slot="page-header"]') as HTMLElement;
    const media = entete.querySelector(
      '[data-slot="page-media"]',
    ) as HTMLElement;
    // La tête ouvre la page : avant le titre, à sa taille, cachée aux lecteurs d'écran (le titre la
    // nomme), et la seule tête de l'en-tête.
    expect(
      media.compareDocumentPosition(titre) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(tete(media)).toEqual({
      etat: "idle",
      taille: `${PROFILE_FACE}px`,
      cachee: true,
    });
    expect(entete.querySelectorAll("[data-colleague-state]")).toHaveLength(1);
    // Ce qu'il fait, sous son nom : son sous-titre, puis son rôle entier, sans coupure.
    const description = entete.querySelector("p") as HTMLElement;
    expect(description.textContent).toBe(`Secrétariat du conseil${LONG}`);
    expect(description.innerHTML).not.toContain("line-clamp");
    expect(
      titre.compareDocumentPosition(description) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Plus de petite tête à côté de son sous-titre, sous l'en-tête.
    expect(view.getAllByText(LONG)).toHaveLength(1);
  });

  test("un collègue IA qui ne dit rien de lui : pas de paragraphe vide sous son nom", async () => {
    const queryClient = client();
    seed(queryClient);
    const muet = { ...agent, title: "", roleDescription: "  " };
    profil = muet;
    queryClient.setQueryData(agentKeys.detail(agent.id), muet);
    const view = dessiner(queryClient, () => (
      <BotProfilePage agentId={agent.id} />
    ));
    const titre = await view.findByRole("heading", {
      name: REDACTION.name,
      level: 1,
    });
    const entete = titre.closest('[data-slot="page-header"]') as HTMLElement;
    expect(entete.querySelector("p")).toBeNull();
  });

  test("pendant le chargement, la place de la tête est gardée, sans tête", async () => {
    const queryClient = client();
    seed(queryClient);
    enAttente = true;
    const view = dessiner(queryClient, () => (
      <BotProfilePage agentId={agent.id} />
    ));
    const titre = await view.findByRole("heading", {
      name: "Collègue IA",
      level: 1,
    });
    const media = (
      titre.closest('[data-slot="page-header"]') as HTMLElement
    ).querySelector('[data-slot="page-media"]') as HTMLElement;
    const place = media.firstElementChild as HTMLElement;
    expect(place.style.height).toBe(`${PROFILE_FACE}px`);
    expect(place.getAttribute("aria-hidden")).toBe("true");
    expect(media.querySelector("[data-colleague-state]")).toBeNull();
  });
});

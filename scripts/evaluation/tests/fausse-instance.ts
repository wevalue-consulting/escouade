// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { appendFileSync } from "node:fs";
import { subagentThreadId } from "../../../shared/subagent";
import type {
  Base,
  GenreDeRefus,
  LigneDeJetons,
  RemiseAZero,
} from "../mesures";

/**
 * Une fausse instance d'Escouade pour les tests du lanceur : les routes que le lanceur appelle (fil
 * neuf, tour AG-UI, validations, liste des collègues), et une fausse base qui garde ce que la vraie
 * écrirait (messages, runs, jetons). Chaque tour suit le scénario suivant de la liste.
 */

/** Un flux enregistré : un chef qui consulte deux spécialistes, des événements relayés, puis la fin. */
export function fluxEnregistre(options: { erreur?: boolean } = {}): string {
  const relaye = { subagentRunId: "run-ambre" };
  const evenements: Record<string, unknown>[] = [
    { type: "RUN_STARTED", threadId: "fil", runId: "run" },
    {
      type: "TOOL_CALL_START",
      toolCallId: "appel-1",
      toolCallName: "run_subagent",
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: "appel-1",
      delta: '{"task":"Relève les dates",',
    },
    {
      type: "TOOL_CALL_ARGS",
      toolCallId: "appel-1",
      delta: '"colleague":"ambre"}',
    },
    { type: "TOOL_CALL_END", toolCallId: "appel-1" },
    {
      type: "TOOL_CALL_START",
      toolCallId: "appel-2",
      toolCallName: "run_subagent",
    },
    { type: "TOOL_CALL_END", toolCallId: "appel-2" },
    // Le spécialiste : ses événements sont relayés, sa fin n'est pas celle du tour.
    { type: "RUN_STARTED", ...relaye },
    {
      type: "TOOL_CALL_START",
      toolCallId: "lecture",
      toolCallName: "recall_personal_memory",
      ...relaye,
    },
    {
      type: "TEXT_MESSAGE_START",
      messageId: "m-ambre",
      role: "assistant",
      ...relaye,
    },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "m-ambre",
      delta: "Réponse d'Ambre",
      ...relaye,
    },
    {
      type: "RUN_FINISHED",
      usage: [{ inputTokens: 999, outputTokens: 9 }],
      ...relaye,
    },
    {
      type: "TOOL_CALL_RESULT",
      toolCallId: "appel-1",
      messageId: "r1",
      content: JSON.stringify({
        answer: "Les dates.",
        threadId: "sous-fil",
        steps: 1,
        colleague: { id: "ambre", name: "Ambre" },
      }),
    },
    {
      type: "TOOL_CALL_RESULT",
      toolCallId: "appel-2",
      messageId: "r2",
      content: "Consultation refusée : « x » ne fait pas partie de ton équipe.",
    },
    { type: "TEXT_MESSAGE_START", messageId: "m1", role: "assistant" },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "m1",
      delta: "## L'essentiel\n",
    },
    {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "m1",
      delta: "- Date limite : 19 janvier 2027",
    },
    { type: "TEXT_MESSAGE_END", messageId: "m1" },
    options.erreur
      ? {
          type: "RUN_ERROR",
          message:
            "Your model provider is limiting how many requests this account can send. Wait a minute, then try again.",
          usage: [{ inputTokens: 100, outputTokens: 20 }],
        }
      : {
          type: "RUN_FINISHED",
          usage: [
            {
              inputTokens: 1200,
              outputTokens: 300,
              cachedInputTokens: 800,
              reasoningTokens: 50,
            },
          ],
        },
  ];
  // Une ligne de commentaire et des fins de ligne CRLF, comme un vrai flux.
  return `: ping\r\n\r\n${evenements.map((e) => `data: ${JSON.stringify(e)}\r\n\r\n`).join("")}`;
}

/** Ce que fait un tour de la fausse instance. */
export type Scenario = {
  livrable?: string;
  /** Jetons du collègue appelé. */
  jetons?: { entree: number; sortie: number };
  /** Des consultations rendues : un spécialiste et ses jetons. */
  consultations?: {
    collegue: string;
    jetons: { entree: number; sortie: number };
  }[];
  /** Un refus du fournisseur écrit au journal, avec le texte du fournisseur. */
  refus?: GenreDeRefus;
  texteDuFournisseur?: string;
  /** Un RUN_ERROR du collègue appelé. */
  erreur?: string;
  /** Une réponse HTTP au lieu du flux. */
  http?: { statut: number; corps: string };
  /** Une carte de validation ouverte pendant le tour. */
  carte?: { toolRef: string; toolCallId?: string };
  /** Un outil d'écriture appelé, sans carte. */
  ecriture?: string;
  /** Des lignes laissées en base, que la remise à zéro trouvera. */
  enBase?: Partial<RemiseAZero>;
  /** Une exécution dont la table n'a pas les jetons. */
  inconnue?: boolean;
};

type Ligne = {
  fil: string;
  agent: string;
  entree: number;
  sortie: number;
  inconnue: boolean;
  le: number;
};

export function creerFausseInstance(
  scenarios: Scenario[],
  options: {
    journal?: string;
    agents?: string[];
    maintenant?: () => number;
  } = {},
) {
  const maintenant = options.maintenant ?? Date.now;
  const requetes: string[] = [];
  const tours: { agent: string; fil: string; message: string }[] = [];
  const decisions: { id: string; decision: string }[] = [];
  const cartes: {
    id: string;
    status: string;
    action: Record<string, unknown>;
  }[] = [];
  const messages = new Map<string, unknown[]>();
  const runs = new Set<string>();
  const lignes: Ligne[] = [];
  let enBase: RemiseAZero = {
    memoires: 0,
    sources: 0,
    suivis: 0,
    objectifs: 0,
    taches: 0,
  };
  let remises = 0;
  let index = 0;

  async function tour(requete: Request, agent: string): Promise<Response> {
    const corps = (await requete.json()) as {
      threadId: string;
      runId: string;
      messages: { content: string }[];
    };
    const fil = corps.threadId;
    tours.push({ agent, fil, message: corps.messages[0]?.content ?? "" });
    const scenario = scenarios[index] ?? scenarios.at(-1) ?? {};
    index += 1;
    if (scenario.refus && options.journal)
      appendFileSync(
        options.journal,
        `2026-12-05T20:00:00.000000000Z ${JSON.stringify({
          type: "model-provider-refused",
          bot: agent,
          provider: "Mistral",
          kind: scenario.refus,
          status: 429,
          error: scenario.texteDuFournisseur ?? "refused",
        })}\n`,
      );
    if (scenario.carte)
      cartes.push({
        id: `carte-${cartes.length + 1}`,
        status: "pending",
        action: {
          botId: agent,
          toolRef: scenario.carte.toolRef,
          threadId: fil,
          toolCallId: scenario.carte.toolCallId ?? "appel-ecriture",
          args: {},
        },
      });
    if (scenario.enBase) enBase = { ...enBase, ...scenario.enBase };
    if (scenario.http)
      return new Response(scenario.http.corps, {
        status: scenario.http.statut,
      });

    const appels: unknown[] = [];
    const evenements: Record<string, unknown>[] = [
      { type: "RUN_STARTED", threadId: fil, runId: corps.runId },
    ];
    for (const [i, consultation] of (scenario.consultations ?? []).entries()) {
      const toolCallId = `consultation-${i + 1}`;
      const sousFil = await subagentThreadId(fil, toolCallId);
      const resultat = JSON.stringify({
        answer: `Réponse de ${consultation.collegue}`,
        threadId: sousFil,
        steps: 2,
        colleague: { id: consultation.collegue, name: consultation.collegue },
      });
      appels.push(
        {
          role: "assistant",
          content: "",
          toolCalls: [
            {
              id: toolCallId,
              type: "function",
              function: {
                name: "run_subagent",
                arguments: JSON.stringify({
                  task: "une partie",
                  colleague: consultation.collegue,
                }),
              },
            },
          ],
        },
        { role: "tool", toolCallId, content: resultat },
      );
      evenements.push(
        { type: "TOOL_CALL_START", toolCallId, toolCallName: "run_subagent" },
        { type: "TOOL_CALL_RESULT", toolCallId, content: resultat },
      );
      messages.set(sousFil, [
        { role: "user", content: "une partie" },
        { role: "assistant", content: `Réponse de ${consultation.collegue}` },
      ]);
      lignes.push({
        fil: sousFil,
        agent: consultation.collegue,
        ...consultation.jetons,
        inconnue: false,
        le: maintenant(),
      });
    }
    if (scenario.ecriture) {
      appels.push({
        role: "assistant",
        content: "",
        toolCalls: [
          {
            id: "appel-ecriture",
            type: "function",
            function: { name: scenario.ecriture, arguments: "{}" },
          },
        ],
      });
      evenements.push({
        type: "TOOL_CALL_START",
        toolCallId: "appel-ecriture",
        toolCallName: scenario.ecriture,
      });
    }
    const livrable = scenario.livrable ?? "";
    evenements.push(
      { type: "TEXT_MESSAGE_START", messageId: "m", role: "assistant" },
      { type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: livrable },
      scenario.erreur
        ? { type: "RUN_ERROR", message: scenario.erreur }
        : {
            type: "RUN_FINISHED",
            usage: [
              {
                inputTokens: scenario.jetons?.entree ?? 0,
                outputTokens: scenario.jetons?.sortie ?? 0,
              },
            ],
          },
    );
    messages.set(fil, [
      { role: "user", content: corps.messages[0]?.content ?? "" },
      ...appels,
      { role: "assistant", content: livrable },
    ]);
    runs.add(`${fil}/${corps.runId}`);
    lignes.push({
      fil,
      agent,
      entree: scenario.inconnue ? 0 : (scenario.jetons?.entree ?? 0),
      sortie: scenario.inconnue ? 0 : (scenario.jetons?.sortie ?? 0),
      inconnue: scenario.inconnue === true,
      le: maintenant(),
    });
    return new Response(
      evenements.map((e) => `data: ${JSON.stringify(e)}\n\n`).join(""),
      {
        headers: { "content-type": "text/event-stream" },
      },
    );
  }

  const appeler = (async (
    entree: string | URL | Request,
    init?: RequestInit,
  ) => {
    const requete =
      entree instanceof Request ? entree : new Request(String(entree), init);
    const url = new URL(requete.url);
    requetes.push(`${requete.method} ${url.pathname}`);
    if (url.pathname === "/api/threads/mint")
      return Response.json({ threadId: crypto.randomUUID() });
    if (url.pathname === "/api/copilotkit/info")
      return Response.json({
        agents: Object.fromEntries(
          (options.agents ?? ["seul", "chef"]).map((a) => [a, { name: a }]),
        ),
      });
    if (url.pathname === "/api/approvals" && requete.method === "GET")
      return Response.json({
        requests: cartes.filter((c) => c.status === "pending"),
      });
    const decision = url.pathname.match(
      /^\/api\/approvals\/([^/]+)\/decision$/,
    );
    if (decision && requete.method === "POST") {
      const { decision: choix } = (await requete.json()) as {
        decision: string;
      };
      const carte = cartes.find((c) => c.id === decision[1]);
      if (carte) carte.status = choix === "deny" ? "denied" : "approved";
      decisions.push({ id: decision[1] ?? "", decision: choix });
      return Response.json({ id: decision[1], status: carte?.status });
    }
    const run = url.pathname.match(/^\/api\/copilotkit\/agent\/([^/]+)\/run$/);
    if (run) return tour(requete, decodeURIComponent(run[1] ?? ""));
    return new Response("introuvable", { status: 404 });
  }) as typeof fetch;

  const base: Base = {
    async attendreRun(fil, run) {
      return runs.has(`${fil}/${run}`);
    },
    async messages(fil) {
      return messages.get(fil) ?? null;
    },
    async evenements() {
      return [];
    },
    async jetonsDesFils(fils, depuis) {
      const parCle = new Map<string, LigneDeJetons>();
      for (const ligne of lignes) {
        if (!fils.includes(ligne.fil) || ligne.le < depuis.getTime()) continue;
        const mesure = ligne.inconnue ? "inconnu" : "mesure";
        const cle = `${ligne.agent}/${mesure}`;
        const avant = parCle.get(cle) ?? {
          agent: ligne.agent,
          mesure,
          entree: 0,
          sortie: 0,
          lignes: 0,
        };
        parCle.set(cle, {
          ...avant,
          entree: avant.entree + ligne.entree,
          sortie: avant.sortie + ligne.sortie,
          lignes: avant.lignes + 1,
        });
      }
      return [...parCle.values()];
    },
    async jetonsDeLaFenetre(_personne, depuis, jusqua) {
      const dedans = lignes.filter(
        (l) => l.le >= depuis.getTime() && l.le <= jusqua.getTime(),
      );
      return {
        entree: dedans.reduce((n, l) => n + l.entree, 0),
        sortie: dedans.reduce((n, l) => n + l.sortie, 0),
        inconnus: dedans.filter((l) => l.inconnue).length,
        lignes: dedans.length,
      };
    },
    async remettreAZero() {
      remises += 1;
      const avant = enBase;
      enBase = { memoires: 0, sources: 0, suivis: 0, objectifs: 0, taches: 0 };
      return avant;
    },
    async fermer() {},
  };

  return {
    fetch: appeler,
    base,
    requetes,
    tours,
    decisions,
    get remises() {
      return remises;
    },
    /** Les demandes de tour reçues : ce que le plafond doit empêcher. */
    get demandesDeTour() {
      return requetes.filter((r) => r.includes("/api/copilotkit/agent/"))
        .length;
    },
  };
}

// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { SUBAGENT_TOOL } from "../../shared/subagent";

/**
 * Un tour de l'évaluation : la demande envoyée à `/api/copilotkit` comme le navigateur, et la lecture
 * de son flux AG-UI (spec 06, « Ce qu'on ajoute », 6).
 *
 * COMME LE NAVIGATEUR, À DEUX DIFFÉRENCES PRÈS, voulues :
 * - aucun en-tête `Origin` : la requête n'est pas celle d'une page, et l'instance en mode un seul
 *   administrateur l'admet comme celle de l'administrateur (`request-trust.ts`) ;
 * - aucun outil du navigateur (`tools: []`) : le lanceur n'en exécuterait aucun, et un tour qui en
 *   appellerait un attendrait un navigateur qui n'existe pas. Les deux configurations sont traitées de
 *   même.
 *
 * CE QUE LE FLUX DIT, ET CE QU'IL NE DIT PAS. Les événements d'un spécialiste consulté ou d'un
 * sous-agent sont relayés dans le flux du collègue appelé, marqués `subagentRunId`
 * (`toolkit/src/copilotkit/run-usage.ts`) : ils ne décident ni de la fin du tour ni de son usage.
 * Le livrable, les jetons et le détail des consultations se lisent en base après le tour
 * (`mesures.ts`) ; le flux donne la fin, l'erreur, les heures des appels à `run_subagent` et la part
 * en cache du collègue appelé.
 */

export type Usage = {
  entree: number | null;
  sortie: number | null;
  cache: number | null;
  raisonnement: number | null;
};

export type AppelVu = {
  toolCallId: string;
  arguments: string;
  /** Millisecondes depuis l'envoi de la demande. */
  debutMs: number;
  finMs: number | null;
  resultat: string | null;
};

export type FinDuTour =
  /** RUN_FINISHED du collègue appelé. */
  | "fini"
  /** RUN_ERROR du collègue appelé. */
  | "erreur"
  /** Arrêté par le lanceur au bout du délai. */
  | "delai"
  /** Le flux s'est fermé sans fin du collègue appelé. */
  | "coupe"
  /** L'instance a répondu autre chose qu'un flux (un refus, une erreur HTTP). */
  | "refuse";

export type Tour = {
  statut: number;
  fin: FinDuTour;
  /** Le message d'erreur de l'instance ou du flux, tel quel : à masquer avant toute écriture. */
  erreur: string | null;
  dureeMs: number;
  usage: Usage | null;
  appels: AppelVu[];
  /** Les outils appelés dans le tour, relayés compris : nom et identifiant d'appel. */
  outils: { nom: string; toolCallId: string; relaye: boolean }[];
  /** Le dernier texte du collègue appelé dans le flux, en secours si la base ne le rend pas. */
  texte: string;
  evenements: number;
};

/** L'identifiant de fuseau que le navigateur envoie (`shared/person-time-zone.ts`). */
const FUSEAU = "openbotTimeZone";

export function corpsDeLaDemande(entree: {
  fil: string;
  run: string;
  message: string;
}): string {
  return JSON.stringify({
    threadId: entree.fil,
    runId: entree.run,
    state: {},
    messages: [
      {
        id: `message-${entree.run}`,
        role: "user",
        content: entree.message,
      },
    ],
    tools: [],
    context: [],
    forwardedProps: { [FUSEAU]: "Europe/Paris" },
  });
}

function nombre(valeur: unknown): number | null {
  return typeof valeur === "number" && Number.isFinite(valeur) && valeur >= 0
    ? valeur
    : null;
}

function ajouter(a: number | null, b: number | null): number | null {
  return a === null && b === null ? null : (a ?? 0) + (b ?? 0);
}

/** L'usage d'un événement de fin : `usage`, une liste de `TokenUsage` d'AG-UI. */
export function usageDe(evenement: Record<string, unknown>): Usage | null {
  const usage = evenement.usage;
  if (!Array.isArray(usage) || usage.length === 0) return null;
  let total: Usage = {
    entree: null,
    sortie: null,
    cache: null,
    raisonnement: null,
  };
  for (const brut of usage) {
    if (typeof brut !== "object" || brut === null) continue;
    const u = brut as Record<string, unknown>;
    const entreeDetail = (u.inputTokenDetails ?? {}) as Record<string, unknown>;
    const sortieDetail = (u.outputTokenDetails ?? {}) as Record<
      string,
      unknown
    >;
    total = {
      entree: ajouter(total.entree, nombre(u.inputTokens)),
      sortie: ajouter(total.sortie, nombre(u.outputTokens)),
      cache: ajouter(
        total.cache,
        nombre(u.cachedInputTokens) ?? nombre(entreeDetail.cacheReadTokens),
      ),
      raisonnement: ajouter(
        total.raisonnement,
        nombre(u.reasoningTokens) ?? nombre(sortieDetail.reasoningTokens),
      ),
    };
  }
  return total;
}

function relaye(evenement: Record<string, unknown>): boolean {
  const id = evenement.subagentRunId;
  return typeof id === "string" && id.length > 0;
}

/** Les événements d'un flux SSE, au fil de l'eau. */
async function* evenementsSse(
  corps: ReadableStream<Uint8Array>,
): AsyncGenerator<Record<string, unknown>> {
  const decodeur = new TextDecoder();
  let tampon = "";
  const lecteur = corps.getReader();
  const lireBloc = function* (bloc: string) {
    const donnees = bloc
      .split("\n")
      .filter((ligne) => ligne.startsWith("data:"))
      .map((ligne) => ligne.slice(5).replace(/^ /, ""))
      .join("\n");
    if (!donnees) return;
    try {
      const lu: unknown = JSON.parse(donnees);
      if (typeof lu === "object" && lu !== null && !Array.isArray(lu))
        yield lu as Record<string, unknown>;
    } catch {
      // Un bloc illisible n'est pas un événement AG-UI.
    }
  };
  try {
    while (true) {
      const { done, value } = await lecteur.read();
      if (done) break;
      tampon += decodeur.decode(value, { stream: true }).replace(/\r\n/g, "\n");
      let fin = tampon.indexOf("\n\n");
      while (fin >= 0) {
        yield* lireBloc(tampon.slice(0, fin));
        tampon = tampon.slice(fin + 2);
        fin = tampon.indexOf("\n\n");
      }
    }
    tampon += decodeur.decode();
    if (tampon.trim()) yield* lireBloc(tampon);
  } finally {
    lecteur.releaseLock();
  }
}

/** Lit un flux AG-UI déjà ouvert. `depart` : l'heure de l'envoi de la demande. */
export async function lireFlux(
  corps: ReadableStream<Uint8Array>,
  depart: number,
  maintenant: () => number = Date.now,
): Promise<Omit<Tour, "statut" | "dureeMs">> {
  let fin: FinDuTour = "coupe";
  let erreur: string | null = null;
  let usage: Usage | null = null;
  let evenements = 0;
  const appels = new Map<string, AppelVu>();
  const outils: Tour["outils"] = [];
  const textes = new Map<string, string>();
  let dernierTexte: string | null = null;
  for await (const evenement of evenementsSse(corps)) {
    evenements += 1;
    const type = evenement.type;
    const estRelaye = relaye(evenement);
    const ms = maintenant() - depart;
    const toolCallId =
      typeof evenement.toolCallId === "string" ? evenement.toolCallId : "";
    switch (type) {
      case "RUN_FINISHED":
      case "RUN_ERROR":
        if (estRelaye) break;
        fin = type === "RUN_FINISHED" ? "fini" : "erreur";
        if (type === "RUN_ERROR")
          erreur =
            typeof evenement.message === "string"
              ? evenement.message
              : "RUN_ERROR sans message";
        usage = usageDe(evenement) ?? usage;
        break;
      case "TOOL_CALL_START": {
        const nom =
          typeof evenement.toolCallName === "string"
            ? evenement.toolCallName
            : "";
        outils.push({ nom, toolCallId, relaye: estRelaye });
        if (!estRelaye && nom === SUBAGENT_TOOL && toolCallId)
          appels.set(toolCallId, {
            toolCallId,
            arguments: "",
            debutMs: ms,
            finMs: null,
            resultat: null,
          });
        break;
      }
      case "TOOL_CALL_ARGS": {
        const appel = estRelaye ? undefined : appels.get(toolCallId);
        if (appel && typeof evenement.delta === "string")
          appel.arguments += evenement.delta;
        break;
      }
      case "TOOL_CALL_RESULT": {
        const appel = estRelaye ? undefined : appels.get(toolCallId);
        if (appel) {
          appel.finMs = ms;
          appel.resultat =
            typeof evenement.content === "string"
              ? evenement.content
              : JSON.stringify(evenement.content ?? null);
        }
        break;
      }
      case "TEXT_MESSAGE_START":
        if (!estRelaye && typeof evenement.messageId === "string") {
          textes.set(evenement.messageId, "");
          dernierTexte = evenement.messageId;
        }
        break;
      case "TEXT_MESSAGE_CONTENT":
        if (
          !estRelaye &&
          typeof evenement.messageId === "string" &&
          typeof evenement.delta === "string"
        ) {
          textes.set(
            evenement.messageId,
            `${textes.get(evenement.messageId) ?? ""}${evenement.delta}`,
          );
          dernierTexte ??= evenement.messageId;
        }
        break;
      default:
        break;
    }
  }
  return {
    fin,
    erreur,
    usage,
    appels: [...appels.values()],
    outils,
    texte: dernierTexte ? (textes.get(dernierTexte) ?? "") : "",
    evenements,
  };
}

export type OptionsDuTour = {
  /** `http://127.0.0.1:<port>` : l'instance que le lanceur a démarrée, et elle seule. */
  base: string;
  agent: string;
  fil: string;
  run: string;
  message: string;
  delaiMs: number;
  fetch?: typeof fetch;
  maintenant?: () => number;
};

/** Envoie la demande et lit le flux jusqu'à sa fin, ou jusqu'au délai. */
export async function envoyerTour(options: OptionsDuTour): Promise<Tour> {
  const appeler = options.fetch ?? fetch;
  const maintenant = options.maintenant ?? Date.now;
  const depart = maintenant();
  const arret = new AbortController();
  const minuterie = setTimeout(() => arret.abort(), options.delaiMs);
  try {
    const reponse = await appeler(
      `${options.base}/api/copilotkit/agent/${encodeURIComponent(options.agent)}/run`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "text/event-stream",
        },
        body: corpsDeLaDemande({
          fil: options.fil,
          run: options.run,
          message: options.message,
        }),
        signal: arret.signal,
      },
    );
    const typeDeContenu = reponse.headers.get("content-type") ?? "";
    if (
      !reponse.ok ||
      !reponse.body ||
      !typeDeContenu.includes("text/event-stream")
    ) {
      const texte = await reponse.text().catch(() => "");
      return {
        statut: reponse.status,
        fin: "refuse",
        erreur: texte.slice(0, 2000) || `HTTP ${reponse.status}`,
        dureeMs: maintenant() - depart,
        usage: null,
        appels: [],
        outils: [],
        texte: "",
        evenements: 0,
      };
    }
    const lu = await lireFlux(reponse.body, depart, maintenant);
    return { statut: reponse.status, ...lu, dureeMs: maintenant() - depart };
  } catch (error) {
    const coupe = arret.signal.aborted;
    return {
      statut: 0,
      fin: coupe ? "delai" : "coupe",
      erreur: coupe
        ? `arrêté au bout de ${Math.round(options.delaiMs / 60_000)} minutes`
        : error instanceof Error
          ? error.message
          : String(error),
      dureeMs: maintenant() - depart,
      usage: null,
      appels: [],
      outils: [],
      texte: "",
      evenements: 0,
    };
  } finally {
    clearTimeout(minuterie);
  }
}

/** Un fil neuf, comme le navigateur en obtient un (`POST /api/threads/mint`). */
export async function nouveauFil(
  base: string,
  appeler: typeof fetch = fetch,
): Promise<string> {
  const reponse = await appeler(`${base}/api/threads/mint`, { method: "POST" });
  if (!reponse.ok)
    throw new Error(`l'instance n'a pas donné de fil (HTTP ${reponse.status})`);
  const corps = (await reponse.json()) as { threadId?: unknown };
  if (typeof corps.threadId !== "string")
    throw new Error("l'instance n'a pas donné de fil");
  return corps.threadId;
}

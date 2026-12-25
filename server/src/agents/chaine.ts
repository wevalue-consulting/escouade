// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Escouade (#83) : la chaîne d'une demande de l'agent, côté serveur.
 *
 * Une demande ouvre une chaîne, et tout ce qu'elle déclenche la garde : une consultation
 * (`run_subagent`), un relais (`message_bot`), la reprise après une validation, une relance depuis
 * le navigateur après une carte. Le registre l'écrit dans le `payload` de chaque entrée
 * (`chaine`), et son écran filtre par chaîne. Rien ne vient de la télémétrie produit, que le fork
 * coupe.
 *
 * L'identifiant est créé par {@link ouvrirChaine}, la fonction commune aux deux portes
 * d'admission : `admin/gate.ts` (un tour lancé depuis le navigateur) et `agents/turn-admission.ts`
 * (un tour sans navigateur). Elle ne crée l'identifiant que si le tour n'en porte pas.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import {
  CHAINE_PROP,
  chaineDesProps,
  estUneChaine,
  REPRISE_PROP,
  SOUS_FIL_PROP,
} from "@openbot/shared/chaine";
import { currentApprovalContext } from "@openbot/toolkit/continuation";
import { ESSAI_PROP, PASSAGE_PROP } from "@openbot/toolkit/etape-reprise";

export {
  CHAINE_PROP,
  CONVERSATION_HEADER,
  chaineDesProps,
  estUneChaine,
  propsAvecChaine,
  REPRISE_PROP,
  RUN_HEADER,
  SOUS_FIL_PROP,
} from "@openbot/shared/chaine";

/**
 * La chaîne d'un tour : celle qu'il porte déjà, sinon une nouvelle. Une valeur mal formée n'est pas
 * une chaîne, et le tour en ouvre une.
 */
export function ouvrirChaine(existante?: string | null): string {
  return estUneChaine(existante) ? existante : randomUUID();
}

/**
 * Des `forwardedProps` venus du navigateur, sans chaîne, ni demande de reprise, ni lien de
 * sous-agent : seul le serveur écrit une chaîne et le lien d'un run de sous-agent vers son fil
 * parent (#202), et seule la porte d'admission lit une reprise.
 */
export function sansChaine(props: unknown): unknown {
  if (!props || typeof props !== "object" || Array.isArray(props)) return props;
  const {
    [CHAINE_PROP]: _chaine,
    [REPRISE_PROP]: _reprise,
    [SOUS_FIL_PROP]: _sousFil,
    // Escouade (#1848) : le passage qu'une reprise finit, que seul le serveur nomme aussi.
    [PASSAGE_PROP]: _passage,
    // Escouade (#2185) : de même pour ce que ses essais ratés ont écrit.
    [ESSAI_PROP]: _essais,
    ...reste
  } = props as Record<string, unknown>;
  return reste;
}

const portee = new AsyncLocalStorage<string>();

/** Exécuter `travail` dans cette chaîne : les entrées du registre écrites pendant ce temps la portent. */
export function avecChaine<T>(chaine: string | undefined, travail: () => T): T {
  return estUneChaine(chaine) ? portee.run(chaine, travail) : travail();
}

/**
 * La chaîne en cours, si elle est connue : celle de l'appel d'outil en cours (ses `forwardedProps`,
 * posés par le serveur), sinon celle qu'un appelant a posée avec {@link avecChaine}.
 *
 * L'appel d'outil passe d'abord : il porte la chaîne de l'exécution qui l'a fait, même quand Bun
 * perd le contexte asynchrone en fin de flux du modèle (voir `native-approval.ts`).
 */
export function chaineCourante(): string | undefined {
  return (
    chaineDesProps(currentApprovalContext()?.forwardedProps) ??
    portee.getStore()
  );
}

/**
 * Où la porte du navigateur lit la chaîne d'une demande que le navigateur reprend. Installé au
 * démarrage (`index.ts`), comme les contrôles d'entreprise. Absent, une relance ouvre une chaîne.
 */
export type LecteurDeReprise = (demande: {
  personneId: string;
  threadId: string;
  /** Ce que le navigateur a nommé : l'id d'une demande de validation, ou l'appel d'une carte. */
  reprise: string;
}) => Promise<string | undefined>;

let lecteur: LecteurDeReprise | undefined;

export function installerLecteurDeReprise(
  suivant: LecteurDeReprise | undefined,
): void {
  lecteur = suivant;
}

export function lecteurDeReprise(): LecteurDeReprise | undefined {
  return lecteur;
}

/**
 * Un run du navigateur, tel que la porte l'a admis : la personne, la conversation, le run et le
 * collègue IA qui le sert.
 */
export type RunDuNavigateur = {
  personneId: string;
  threadId: string;
  runId: string;
  agentId: string;
};

/**
 * Escouade (#155) : où la porte du navigateur garde la chaîne qu'elle pose sur un run, et où les
 * routes que le navigateur appelle pendant ce run la relisent : une action d'ordinateur postée à
 * `/api/approvals/computer/:botId`, une lecture envoyée tout droit à `/api/computers/:botId/*`.
 * Le navigateur nomme le run ; le serveur lit la chaîne, seulement pour la même personne, la même
 * conversation et le même collègue IA. Installé au démarrage (`index.ts`). Absent, ces routes
 * écrivent hors chaîne.
 */
export type ChainesDesRuns = {
  garder(run: RunDuNavigateur & { chaine: string }): Promise<void>;
  lire(run: RunDuNavigateur): Promise<string | undefined>;
  /**
   * La chaîne du dernier run gardé pour cette personne, cette conversation et ce collègue IA : celle
   * qu'un run qui continue la demande (après un outil du navigateur) reprend.
   */
  derniere(run: Omit<RunDuNavigateur, "runId">): Promise<string | undefined>;
};

let chainesDesRuns: ChainesDesRuns | undefined;

export function installerChainesDesRuns(
  suivant: ChainesDesRuns | undefined,
): void {
  chainesDesRuns = suivant;
}

/** Garder la chaîne d'un run admis. Un échec est écrit au journal : le run n'en est pas refusé. */
export async function garderLaChaineDuRun(
  run: RunDuNavigateur & { chaine: string },
): Promise<void> {
  if (!chainesDesRuns) return;
  try {
    await chainesDesRuns.garder(run);
  } catch (error) {
    console.error(
      JSON.stringify({ type: "chaine-run-non-gardee", error: String(error) }),
    );
  }
}

/**
 * La chaîne qu'un run du navigateur a reçue de la porte, pour cette personne, cette conversation et
 * ce collègue IA. Rien si le run est inconnu, à quelqu'un d'autre, à un autre collègue ou illisible :
 * l'action s'écrit alors hors chaîne.
 */
export async function chaineDuRun(
  run: Partial<RunDuNavigateur>,
): Promise<string | undefined> {
  const { personneId, threadId, runId, agentId } = run;
  if (!chainesDesRuns || !personneId || !threadId || !runId || !agentId)
    return undefined;
  try {
    const chaine = await chainesDesRuns.lire({
      personneId,
      threadId,
      runId,
      agentId,
    });
    return estUneChaine(chaine) ? chaine : undefined;
  } catch (error) {
    console.error(
      JSON.stringify({ type: "chaine-run-illisible", error: String(error) }),
    );
    return undefined;
  }
}

/** Escouade (#155) : un en-tête que l'app encode (`encodeURIComponent`), décodé ; rien s'il est illisible. */
export function enTeteDecode(valeur: string | undefined): string | undefined {
  if (!valeur) return undefined;
  try {
    return decodeURIComponent(valeur);
  } catch {
    return undefined;
  }
}

/**
 * La chaîne que continue un run sans nouveau message de la personne : celle du dernier run gardé
 * pour elle, dans cette conversation, avec ce collègue IA. Rien sinon, et le run en ouvre une.
 */
export async function chaineDuRunPrecedent(
  run: Omit<RunDuNavigateur, "runId">,
): Promise<string | undefined> {
  if (!chainesDesRuns) return undefined;
  try {
    const chaine = await chainesDesRuns.derniere(run);
    return estUneChaine(chaine) ? chaine : undefined;
  } catch (error) {
    console.error(
      JSON.stringify({
        type: "chaine-run-precedent-illisible",
        error: String(error),
      }),
    );
    return undefined;
  }
}

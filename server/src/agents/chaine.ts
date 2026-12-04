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
} from "@openbot/shared/chaine";
import { currentApprovalContext } from "@openbot/toolkit/continuation";

export {
  CHAINE_PROP,
  chaineDesProps,
  estUneChaine,
  propsAvecChaine,
  REPRISE_PROP,
} from "@openbot/shared/chaine";

/**
 * La chaîne d'un tour : celle qu'il porte déjà, sinon une nouvelle. Une valeur mal formée n'est pas
 * une chaîne, et le tour en ouvre une.
 */
export function ouvrirChaine(existante?: string | null): string {
  return estUneChaine(existante) ? existante : randomUUID();
}

/**
 * Des `forwardedProps` venus du navigateur, sans chaîne ni demande de reprise : seul le serveur
 * écrit une chaîne, et seule la porte d'admission lit une reprise.
 */
export function sansChaine(props: unknown): unknown {
  if (!props || typeof props !== "object" || Array.isArray(props)) return props;
  const {
    [CHAINE_PROP]: _chaine,
    [REPRISE_PROP]: _reprise,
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

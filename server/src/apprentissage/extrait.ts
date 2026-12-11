// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { isCarriedSummary } from "@openbot/shared/resume-sujet";
import { readFiring } from "@openbot/shared/routine-firing";
import { EXTRAIT_MAX } from "./config";

/**
 * Ce qu'une analyse lit d'une conversation : les messages de la personne et les réponses écrites du
 * collègue IA. Rien d'autre : ni une consigne de routine, ni le résumé porté au sujet (#507), écrits
 * par le serveur.
 *
 * Les résultats d'outils (pages web, documents, courriels, réponses des connecteurs) et les
 * arguments des appels d'outils sont laissés de côté. C'est là que se concentrent les données de
 * mission, et c'est la voie d'injection la plus probable. Les messages système aussi : ce ne sont
 * pas les mots de la personne.
 */

export type Extrait = {
  /** Le texte envoyé au modèle, borné à `EXTRAIT_MAX` caractères. */
  texte: string;
  /** Les messages écrits par la personne. Une consigne de routine n'en est pas un. */
  messagesPersonne: number;
  caracteresPersonne: number;
};

/** `content` est une chaîne ou une liste de morceaux ; le reste n'est pas du texte. */
export function texteDe(content: unknown): string {
  if (typeof content === "string") return content.trim();
  if (!Array.isArray(content)) return "";
  return content
    .map((part) =>
      part &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
        ? (part as { text: string }).text
        : "",
    )
    .join(" ")
    .trim();
}

/** Les messages de la personne : rôle `user`, du texte, et pas une consigne de routine. */
export function messagesDeLaPersonne(messages: readonly unknown[]): string[] {
  const textes: string[] = [];
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const { role, content } = message as { role?: unknown; content?: unknown };
    if (role !== "user") continue;
    const texte = texteDe(content);
    if (!texte || readFiring(texte) !== null) continue;
    textes.push(texte);
  }
  return textes;
}

export function construireExtrait(
  messages: readonly unknown[],
  max = EXTRAIT_MAX,
): Extrait {
  const lignes: string[] = [];
  let messagesPersonne = 0;
  let caracteresPersonne = 0;
  for (const message of messages) {
    if (!message || typeof message !== "object") continue;
    const { role, content } = message as { role?: unknown; content?: unknown };
    const texte = texteDe(content);
    if (!texte) continue;
    if (role === "user") {
      if (readFiring(texte) !== null || isCarriedSummary(message)) continue;
      messagesPersonne++;
      caracteresPersonne += texte.length;
      lignes.push(`Personne : ${texte}`);
    } else if (role === "assistant") {
      lignes.push(`Collègue IA : ${texte}`);
    }
    // `tool`, `system`, `developer`, `reasoning` : laissés de côté.
  }
  let texte = lignes.join("\n\n");
  if (texte.length > max) {
    // Le début dit ce qui était demandé, la fin comment c'est allé.
    const debut = Math.floor(max * 0.4);
    const fin = max - debut - 10;
    texte = `${texte.slice(0, debut)}\n\n[…]\n\n${texte.slice(-fin)}`;
  }
  return { texte, messagesPersonne, caracteresPersonne };
}

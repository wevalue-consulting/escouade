// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#887) : un administrateur confirme qu'un outil d'un serveur ajouté par adresse ne fait
 * que lire.
 *
 * Un serveur ajouté par adresse n'a pas d'entrée de catalogue, et `classifyTool` tient chacun de ses
 * outils pour une écriture : son `readOnlyHint` est le serveur qui se décrit lui-même, et il n'est
 * jamais cru seul. Un connecteur qui ne fait que lire, Judilibre par exemple, ouvrait donc une carte
 * de validation au premier appel de chaque outil, pour chaque agent.
 *
 * DEUX CLÉS, ET LES DEUX SONT EXIGÉES. Le serveur déclare l'outil en lecture seule (`readOnlyHint`,
 * sans `destructiveHint`), et une personne qui administre l'instance l'a relu et le confirme. Ni
 * l'une ni l'autre ne suffit : un outil que le serveur ne déclare pas en lecture ne se confirme pas,
 * et une déclaration sans confirmation reste une écriture.
 *
 * LA CONFIRMATION VAUT POUR CE QUI A ÉTÉ RELU, PAS POUR UN NOM. Elle garde l'empreinte de l'outil
 * tel que l'administrateur l'a vu : l'adresse du serveur, le nom, la description, le schéma des
 * arguments et ce que le serveur en dit (lecture seule, destructeur). Elle n'est lue qu'au moment de
 * décider, comparée à l'outil tel qu'il est enregistré à cet instant : un serveur qui retire
 * `readOnlyHint`, déclare `destructiveHint`, change la description ou le schéma de l'outil, ou une
 * adresse qui change, et l'empreinte ne correspond plus. L'outil redevient une écriture sans qu'aucun
 * nettoyage ait à passer d'abord ; celui qui suit la relecture des outils
 * (`balayerLecturesConfirmees`) ne fait que retirer la ligne et le dire au registre.
 *
 * OÙ ELLE EST GARDÉE : une ligne d'`enterprise_settings` par outil, sous la clé
 * `mcp_read_confirmed:<serveur>/<outil>`, comme les autres clés internes de cette table
 * (`personal_skills_given:<collègue>`, `grist_approval_mode`). Pas dans `mcp_tools`, que chaque
 * relecture remplace en entier et dont la colonne `effect` est la parole de l'éditeur. Une ligne par
 * outil plutôt qu'une liste, pour que deux confirmations simultanées ne s'effacent pas l'une l'autre.
 *
 * Ce module ne touche pas la base : il dit ce qu'est une empreinte, et si une confirmation tient.
 */
import { createHash } from "node:crypto";
import type { CatalogueEntry } from "./catalogue";

/** Le début de la clé d'`enterprise_settings` de chaque confirmation. */
export const PREFIXE_LECTURE_CONFIRMEE = "mcp_read_confirmed:";

/**
 * La clé d'une confirmation. L'identifiant d'un serveur ajouté par adresse ne porte ni `/` ni `_`
 * (`addCustomServer`), et le nom d'un outil ni `/` : la clé ne désigne qu'un outil.
 */
export function cleDeLectureConfirmee(
  serverId: string,
  toolName: string,
): string {
  return `${PREFIXE_LECTURE_CONFIRMEE}${serverId}/${toolName}`;
}

/** Le début des clés de toutes les confirmations d'un serveur. */
export function prefixeDesLecturesDe(serverId: string): string {
  return `${PREFIXE_LECTURE_CONFIRMEE}${serverId}/`;
}

/** Ce que la confirmation relit d'un outil : la ligne de `mcp_tools`, telle que la relecture l'a écrite. */
export type OutilRelu = {
  name: string;
  description: string;
  inputSchema: unknown;
  /** Ce que l'éditeur a dit de l'outil : `write` pour un `destructiveHint`, rien sinon. */
  effect: string | null;
  destructive: boolean;
  unclassified: boolean;
  /** Le `readOnlyHint` du serveur, tel qu'il l'a dit. */
  declaredRead: boolean;
};

/** Le serveur de l'outil : ce qui dit qu'il a été ajouté par adresse, et où. */
export type ServeurRelu = { url: string; provenance: string };

/** Ce que garde la ligne d'`enterprise_settings`, dans `{ value: … }`. */
export type LectureConfirmeeEnregistree = {
  empreinte: string;
  /** L'adresse de l'administrateur qui a confirmé, comme la nomme le registre. */
  par: string;
  /** Quand, en ISO 8601. */
  le: string;
};

/** Où en est la confirmation d'un outil, pour la page de l'outil. */
export type ConfirmationDeLecture = {
  /**
   * `confirmee` : la confirmation tient ; `possible` : le serveur déclare l'outil en lecture seule
   * et personne ne l'a confirmé (ou l'outil a changé depuis) ; `non_declaree` : le serveur ne le
   * déclare pas en lecture seule ; `destructive` : il le déclare destructeur.
   */
  etat: "confirmee" | "possible" | "non_declaree" | "destructive";
  /** L'empreinte de l'outil tel qu'il est enregistré : ce que l'administrateur confirme. */
  empreinte: string;
  /** Qui a confirmé, et quand, pour une confirmation qui tient. */
  par?: string;
  le?: string;
};

/**
 * Pourquoi un outil ne peut pas être confirmé en lecture, ou null quand il le peut.
 *
 * - `catalogue` : un outil d'une application du catalogue a sa liste relue dans le code ;
 * - `not_custom` : le serveur n'a pas été ajouté par adresse (un courtier, par exemple) ;
 * - `not_declared_read` : le serveur ne le déclare pas en lecture seule ;
 * - `destructive` : le serveur le déclare destructeur, ou un courtier n'en a rien dit ;
 * - `recorded_write` : ce que l'éditeur a enregistré en fait une écriture.
 */
export type RefusDeConfirmation =
  | "catalogue"
  | "not_custom"
  | "not_declared_read"
  | "destructive"
  | "recorded_write";

export function refusDeConfirmation(
  entry: CatalogueEntry | null,
  serveur: ServeurRelu,
  outil: OutilRelu,
): RefusDeConfirmation | null {
  if (entry) return "catalogue";
  if (serveur.provenance !== "custom") return "not_custom";
  if (outil.destructive || outil.unclassified) return "destructive";
  if (typeof outil.effect === "string" && outil.effect !== "read")
    return "recorded_write";
  if (!outil.declaredRead) return "not_declared_read";
  return null;
}

/**
 * Un JSON aux clés triées : PostgreSQL rend les clés d'un `jsonb` dans un ordre à lui, et deux
 * lectures du même schéma doivent donner la même empreinte.
 */
export function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) =>
    inner && typeof inner === "object" && !Array.isArray(inner)
      ? Object.fromEntries(
          Object.entries(inner).sort(([left], [right]) =>
            left < right ? -1 : left > right ? 1 : 0,
          ),
        )
      : inner,
  );
}

/** L'empreinte de l'outil tel qu'il est relu : tout ce qui, changé, défait la confirmation. */
export function empreinteDeLecture(
  serveur: ServeurRelu,
  outil: OutilRelu,
): string {
  return createHash("sha256")
    .update(
      sortedJson({
        url: serveur.url,
        name: outil.name,
        description: outil.description,
        inputSchema: outil.inputSchema ?? {},
        effect: outil.effect ?? null,
        destructive: outil.destructive,
        unclassified: outil.unclassified,
        declaredRead: outil.declaredRead,
      }),
    )
    .digest("hex");
}

/** La confirmation telle que la ligne la garde, ou null pour une valeur qu'on ne sait pas lire. */
export function lectureEnregistree(
  valeur: unknown,
): LectureConfirmeeEnregistree | null {
  const inner =
    valeur && typeof valeur === "object"
      ? (valeur as { value?: unknown }).value
      : undefined;
  if (!inner || typeof inner !== "object") return null;
  const { empreinte, par, le } = inner as Record<string, unknown>;
  if (typeof empreinte !== "string" || empreinte.length === 0) return null;
  return {
    empreinte,
    par: typeof par === "string" ? par : "",
    le: typeof le === "string" ? le : "",
  };
}

/**
 * Si la confirmation enregistrée vaut pour l'outil tel qu'il est maintenant : l'outil peut encore
 * être confirmé, et son empreinte est celle qui a été relue. Faux pour toute autre réponse, une
 * valeur illisible comprise.
 */
export function lectureConfirmeeTient(
  enregistree: LectureConfirmeeEnregistree | null | undefined,
  entry: CatalogueEntry | null,
  serveur: ServeurRelu,
  outil: OutilRelu,
): boolean {
  if (!enregistree) return false;
  if (refusDeConfirmation(entry, serveur, outil) !== null) return false;
  return enregistree.empreinte === empreinteDeLecture(serveur, outil);
}

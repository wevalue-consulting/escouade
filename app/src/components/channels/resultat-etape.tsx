// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  OUTILS_DONNEES_OUVERTES_PREFIXE,
  sansLigneDesSources,
} from "@openbot/shared/sources-lues";
import { OUTILS_LEGIFRANCE_PREFIXE } from "@openbot/shared/textes-lus";
import {
  type CreneauxVue,
  creneauxPourPersonne,
  creneauxVusPourPersonne,
  estUneRechercheDeCreneaux,
} from "@/lib/plugins/agenda-creneaux";
import {
  estUneLectureAgenda,
  evenementsPourPersonne,
  type LectureVue,
  lectureAgendaPourPersonne,
} from "@/lib/plugins/agenda-evenements";
import { CreneauxLibres } from "./creneaux-libres";
import { LectureAgenda } from "./lecture-agenda";

/**
 * Escouade (#1905) : ce qu'une étape montre de son résultat, par le même code qu'elle soit seule sur sa
 * ligne (`ServerToolLine`, chat-transcript.tsx) ou repliée avec d'autres (`StepRow`,
 * tool-activity.tsx). Repliée, elle montrait le texte écrit pour le modèle et la ligne écrite pour
 * l'écran.
 */
export type VueAgenda = { lecture: LectureVue } | { creneaux: CreneauxVue };

/**
 * Une lecture d'agenda (#1614) ou une recherche de créneaux libres (#1665), dite depuis sa partie
 * structurée : chaque valeur d'un tiers y est un nœud de texte, jamais du Markdown (revues de la PR
 * 1630). Des disponibilités incertaines ou un agenda nommé illisible sont une erreur du connecteur qui
 * porte sa partie structurée : l'étape garde son statut d'échec, et se lit comme les autres.
 */
export function vueAgendaDuResultat(
  name: string,
  answer: string | undefined,
  { refused, failed }: { refused: boolean; failed: boolean },
): VueAgenda | undefined {
  if (refused) return undefined;
  const lecture = failed ? undefined : lectureAgendaPourPersonne(name, answer);
  if (lecture) return { lecture };
  const creneaux = creneauxVusPourPersonne(name, answer);
  return creneaux ? { creneaux } : undefined;
}

export function ResultatAgenda({ vue }: { vue: VueAgenda }) {
  return "lecture" in vue ? (
    <LectureAgenda vue={vue.lecture} />
  ) : (
    <CreneauxLibres vue={vue.creneaux} />
  );
}

/** Un refus d'une lecture d'agenda (#1614) ou d'une recherche de créneaux (#1665) est du texte brut. */
export function refusAgendaEnTexteBrut(
  name: string,
  answer: string | undefined,
): boolean {
  return (
    evenementsPourPersonne(name, answer) !== undefined ||
    creneauxPourPersonne(name, answer) !== undefined
  );
}

/**
 * Le résultat sans la partie structurée que l'application écrit en dernière ligne, pour l'écran et non
 * pour la personne : Données ouvertes (#874), Légifrance (#1785), l'agenda (#1614, #1665). La mention
 * « Lu à la source » la lit dans le résultat brut, que ceci ne change pas.
 */
export function sansLignePourEcran(name: string, texte: string): string {
  return name.startsWith(OUTILS_DONNEES_OUVERTES_PREFIXE) ||
    name.startsWith(OUTILS_LEGIFRANCE_PREFIXE) ||
    estUneLectureAgenda(name) ||
    estUneRechercheDeCreneaux(name)
    ? sansLigneDesSources(texte)
    : texte;
}

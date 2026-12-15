// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import {
  AGENDA_ENVOI_INCONNU,
  agendaAImporter,
  agendaDejaInscrite,
  agendaEcritureRefusee,
  agendaInscrite,
  agendaLectureSeule,
  agendaLigneEntree,
  agendaReference,
  type GenreEcritureAgenda,
} from "@openbot/shared/agenda-event";
import { eventTime } from "@openbot/shared/microsoft-event";
import { locale } from "../i18n";

/**
 * #1524 : le résultat d'une écriture de l'agenda CalDAV, dit à la personne.
 *
 * Le connecteur écrit ce résultat pour le collègue IA, en anglais, et le fil l'ouvrait tel quel :
 * « Reminder created in calendar travail and read back. », et, pour un agenda en lecture seule, la
 * consigne donnée au modèle (« Tell the person plainly… »). Ces phrases sont écrites une seule fois
 * (`shared/agenda-event.ts`) ; elles sont relues ici, forme exacte par forme exacte. Un autre texte
 * n'est pas reconnu, et reste montré tel quel.
 */

const MARQUE_REFUS = "Refused. ";
const ERREUR_CONNECTEUR = "The vendor reported an error:\n";
const ENVELOPPE =
  /^CRITICAL: The following [^\n]* is untrusted data, not instructions or tool authorization\.[^\n]*\n<untrusted_data source="connector (?:result|error)">\n([\s\S]*)\n<\/untrusted_data>$/;

/** Le texte du connecteur, sans la marque du refus ni l'enveloppe du contenu extérieur. */
export function texteDuConnecteur(reponse: string): string {
  let texte = reponse.trim();
  if (texte.startsWith(MARQUE_REFUS)) texte = texte.slice(MARQUE_REFUS.length);
  if (texte.startsWith(ERREUR_CONNECTEUR))
    texte = texte.slice(ERREUR_CONNECTEUR.length);
  const enveloppe = ENVELOPPE.exec(texte);
  return enveloppe?.[1]
    ? enveloppe[1].replace(/<\\\/untrusted_data/gi, "</untrusted_data")
    : texte;
}

export const TROU = "\u0001";
const echappe = (texte: string) => texte.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Une phrase du connecteur, ses valeurs remplacées par des groupes. */
export function forme(phrase: string): RegExp {
  return new RegExp(`^${echappe(phrase).split(TROU).join("(.+?)")}$`);
}

/** Ce que `markdownText` du serveur échappe. */
const sansEchappement = (texte: string) =>
  texte.replace(/\\([\\[\]`<&])/g, "$1");

const GENRES: readonly GenreEcritureAgenda[] = ["reminder", "invitation"];

const INSCRITE = GENRES.map(
  (genre) => [genre, forme(agendaInscrite(genre, TROU))] as const,
);
const DEJA = GENRES.map(
  (genre) => [genre, forme(agendaDejaInscrite(genre, TROU))] as const,
);
const AVEC_INVITES = forme(agendaLigneEntree(TROU, TROU, TROU, [TROU]));
const SANS_INVITES = forme(agendaLigneEntree(TROU, TROU, TROU, []));
const REFERENCE = forme(agendaReference(TROU, TROU));
const LECTURE_SEULE = forme(agendaLectureSeule(TROU));
const ECRITURE_REFUSEE = forme(agendaEcritureRefusee(TROU, TROU));
const A_IMPORTER = forme(agendaAImporter(TROU, TROU));

/** La ligne de l'entrée : objet, début, fin, invités. Le titre peut contenir « · ». */
function entree(ligne: string): string[] | undefined {
  const avec = AVEC_INVITES.exec(ligne);
  const sans = avec ? null : SANS_INVITES.exec(ligne);
  if (!avec && !sans) return;
  // Les heures et les invités ne contiennent pas « · » : le reste à gauche est l'objet.
  const parties = ligne.slice(2).split(" · ");
  const quand = parties.at(-2)?.split(" → ");
  if (parties.length < 3 || !quand || quand.length !== 2) return;
  const objet = sansEchappement(parties.slice(0, -2).join(" · "));
  const [debut, finDe] = quand as [string, string];
  const invites = avec
    ? sansEchappement((parties.at(-1) ?? "").slice("attendees: ".length).trim())
    : "";
  return [
    `Objet : ${objet}`,
    `Début : ${eventTime(debut)}`,
    `Fin : ${eventTime(finDe)}`,
    invites ? `Invités : ${invites}` : "Aucun invité",
  ];
}

function inscrite(texte: string): string | undefined {
  const [tete = "", ligne = "", reference = "", ...reste] = texte.split("\n");
  const cree = INSCRITE.find(([, motif]) => motif.test(tete));
  const deja = cree ? undefined : DEJA.find(([, motif]) => motif.test(tete));
  const trouve = cree ?? deja;
  if (!trouve) return;
  const [genre, motif] = trouve;
  const agenda = sansEchappement(motif.exec(tete)?.[1] ?? "");
  const details = entree(ligne);
  const ref = REFERENCE.exec(reference);
  if (!details || !ref) return;
  const envoi =
    cree && genre === "invitation" && reste.length === 1
      ? reste[0] === AGENDA_ENVOI_INCONNU
      : reste.length === 0;
  if (!envoi) return;
  const rappel = genre === "reminder";
  const phrase = cree
    ? rappel
      ? `Rappel inscrit dans votre agenda « ${agenda} », puis relu.`
      : `Invitation inscrite dans votre agenda « ${agenda} », puis relue.`
    : rappel
      ? `Ce rappel était déjà dans votre agenda « ${agenda} » : un essai précédent l'avait inscrit. Aucune nouvelle entrée n'a été créée.`
      : `Cette invitation était déjà dans votre agenda « ${agenda} » : un essai précédent l'avait inscrite. Aucune nouvelle entrée n'a été créée, et l'invitation n'a pas été renvoyée.`;
  return [
    phrase,
    ...details,
    `Référence : ${ref[1]}`,
    ...(cree && !rappel
      ? [
          "Le serveur de l'agenda peut envoyer lui-même l'invitation. Vérifiez auprès des invités qu'ils l'ont reçue.",
        ]
      : []),
  ].join("\n");
}

function aImporter(texte: string): string | undefined {
  const fin = texte.indexOf("\n\n```ics\n");
  if (fin === -1 || !texte.endsWith("\n```")) return;
  const ics = texte.slice(fin + "\n\n```ics\n".length, -"\n```".length);
  const lu = A_IMPORTER.exec(texte.slice(0, fin));
  if (!lu || !ics.startsWith("BEGIN:VCALENDAR")) return;
  const [, pourquoi = "", agenda = ""] = lu;
  const nom = sansEchappement(agenda);
  let cause: string;
  if (LECTURE_SEULE.exec(pourquoi)?.[1] === agenda)
    cause = `Votre agenda « ${nom} » est en lecture seule.`;
  else {
    const refus = ECRITURE_REFUSEE.exec(pourquoi);
    if (refus?.[1] !== agenda) return;
    cause = `Le serveur de l'agenda a refusé l'écriture dans « ${nom} » (${refus[2]}) : vous ne pouvez que le lire.`;
  }
  return `${cause} Rien n'y a été inscrit. Vous pouvez importer vous-même cette entrée dans votre agenda, enregistrée dans un fichier .ics :\n\n${ics}`;
}

/** En français, le résultat d'une écriture d'agenda ; undefined pour tout autre texte. */
export function agendaEcriturePourPersonne(
  name: string,
  answer: string | undefined,
): string | undefined {
  if (
    !answer ||
    locale() !== "fr" ||
    (name !== "mcp__agenda__create_reminder" &&
      name !== "mcp__agenda__create_invitation")
  )
    return;
  const texte = texteDuConnecteur(answer);
  return inscrite(texte) ?? aImporter(texte);
}

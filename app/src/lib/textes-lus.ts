// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { TexteLu } from "@openbot/shared/textes-lus";
import { intlLocale, locale, t } from "@/lib/i18n";

/**
 * Escouade (#1787, spec 25 §3) : ce que dit la mention d'un lien vers Légifrance, à l'écran et dans son
 * détail. Tout vient de la partie structurée des résultats (`@openbot/shared/textes-lus`), jamais du
 * texte du lien ni de celui d'un article.
 *
 * NE JAMAIS RASSURER À TORT. « Lu à la source » ou « Référence vérifiée » ne va seul que pour une
 * version en vigueur, sans nota, sans fin annoncée ou passée, et lue en entier. Tout le reste s'écrit
 * à côté, à l'écran : le détail ne s'ouvre qu'au survol, au focus ou au toucher. Et rien ne dit jamais
 * « sans nota » : l'API ne le rend pas toujours (`TexteLu.nota`).
 *
 * `detail` et `reference` viennent de Légifrance par le serveur, en français : l'interface en anglais
 * les montre tels quels.
 */

/** Un `detail` plus long va dans le détail seulement : la mention tient dans la ligne. */
const DETAIL_A_L_ECRAN_MAX = 60;

/** « 1er octobre 2016 », d'un jour `AAAA-MM-JJ`. */
function enClair(jour: string): string {
  const date = new Intl.DateTimeFormat(intlLocale(), {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(`${jour}T00:00:00Z`));
  return locale() === "fr" ? date.replace(/^1 /, "1er ") : date;
}

function resultatALEcran({
  resultat,
  detail,
  fin,
  luLe,
}: TexteLu): string | undefined {
  switch (resultat) {
    // « modifié depuis le … », « cette version prend fin le … » : en vigueur à la date demandée, qui
    // n'est pas forcément aujourd'hui. Une fin que le serveur n'a pas commentée se dit aussi.
    case "en-vigueur":
      if (detail || !fin) return detail;
      return fin > luLe
        ? t(
            `cette version prend fin le ${enClair(fin)}`,
            `this version ends on ${enClair(fin)}`,
          )
        : t(
            `cette version a pris fin le ${enClair(fin)}`,
            `this version ended on ${enClair(fin)}`,
          );
    case "pas-en-vigueur":
      return detail ?? t("pas en vigueur", "not in force");
    case "non-consolide":
      return t(
        "état non suivi par Légifrance",
        "status not tracked by Légifrance",
      );
    case "a-verifier": {
      const aVerifier = t("à vérifier", "to be checked");
      return detail && detail.length <= DETAIL_A_L_ECRAN_MAX
        ? t(`${aVerifier} : ${detail}`, `${aVerifier}: ${detail}`)
        : aVerifier;
    }
  }
}

/** Les mots de la mention, et si elle porte une réserve à lire avant de se servir de la référence. */
export function motsDuTexte(texte: TexteLu): {
  mots: string;
  reserve: boolean;
} {
  const reserves = [
    resultatALEcran(texte),
    texte.nota && texte.resultat === "en-vigueur"
      ? t("nota à lire", "note to read")
      : undefined,
    texte.coupe
      ? t("début du texte seulement", "start of the text only")
      : undefined,
  ].filter((reserve) => reserve !== undefined);
  return {
    mots: [
      texte.lecture === "lu"
        ? t("Lu à la source", "Read at the source")
        : t("Référence vérifiée", "Reference checked"),
      ...reserves,
    ].join(" · "),
    reserve: reserves.length > 0,
  };
}

/**
 * Les dates de la version. La fin est exclue (`TexteLu.fin`), et c'est elle que Légifrance écrit : la
 * même date, dite exclue, pour que la personne la retrouve sur la page.
 */
function versionEnClair(texte: TexteLu): string {
  const { debut, fin, publication, resultat } = texte;
  if (publication)
    return t(
      `publication au Journal officiel le ${enClair(publication)}`,
      `published in the Journal officiel on ${enClair(publication)}`,
    );
  if (!debut) return t("version sans date", "undated version");
  const version =
    resultat === "en-vigueur"
      ? t("version en vigueur", "version in force")
      : t("version", "version");
  return fin
    ? t(
        `${version} du ${enClair(debut)} au ${enClair(fin)} (exclu)`,
        `${version} from ${enClair(debut)} to ${enClair(fin)} (excluded)`,
      )
    : t(
        `${version} depuis le ${enClair(debut)}`,
        `${version} since ${enClair(debut)}`,
      );
}

function resultatEnClair(texte: TexteLu): string | undefined {
  const { resultat, dateDemandee, luLe } = texte;
  const detail = texte.detail
    ? t(` : ${texte.detail}`, `: ${texte.detail}`)
    : "";
  switch (resultat) {
    case "en-vigueur":
      return detail || dateDemandee !== luLe
        ? t(
            `En vigueur au ${enClair(dateDemandee)}${detail}.`,
            `In force on ${enClair(dateDemandee)}${detail}.`,
          )
        : undefined;
    case "pas-en-vigueur":
      return t(
        `Pas en vigueur au ${enClair(dateDemandee)}${detail}.`,
        `Not in force on ${enClair(dateDemandee)}${detail}.`,
      );
    // Sans son jour, « dernière version connue jusqu'au … » se lirait comme vrai aujourd'hui (#1796).
    case "a-verifier":
      return dateDemandee === luLe
        ? t(`À vérifier${detail}.`, `To be checked${detail}.`)
        : t(
            `À vérifier pour le ${enClair(dateDemandee)}${detail}.`,
            `To be checked for ${enClair(dateDemandee)}${detail}.`,
          );
    case "non-consolide":
      return t(
        "Légifrance ne suit pas l'état de ce texte : il a pu être modifié ou abrogé depuis.",
        "Légifrance does not track this text: it may have been amended or repealed since.",
      );
  }
}

/** Le détail : la référence telle que l'application l'a rendue, sa version, puis ce qu'il faut savoir. */
export function detailDuTexte(texte: TexteLu): string {
  const luLe = enClair(texte.luLe);
  const lecture =
    texte.lecture === "lu"
      ? t(`lu sur Légifrance le ${luLe}`, `read on Légifrance on ${luLe}`)
      : t(
          `référence vérifiée sur Légifrance le ${luLe}, texte non lu`,
          `reference checked on Légifrance on ${luLe}, text not read`,
        );
  return [
    `${[texte.reference, versionEnClair(texte), lecture].join(", ")}.`,
    resultatEnClair(texte),
    texte.nota
      ? t(
          "Légifrance y joint un nota, qui peut en limiter la vigueur à un territoire ou à une date. Ouvrez le lien pour le lire avant de vous servir de la référence.",
          "Légifrance attaches a note, which may limit it to a territory or a date. Open the link to read it before using the reference.",
        )
      : undefined,
    texte.coupe
      ? t(
          "Le collègue IA n'a lu que le début du texte, trop long pour un seul résultat.",
          "The Bot read only the start of the text, too long for one result.",
        )
      : undefined,
  ]
    .filter(Boolean)
    .join(" ");
}

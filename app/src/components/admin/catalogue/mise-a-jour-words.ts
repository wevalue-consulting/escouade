// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { limite, outil } from "@/components/admin/catalogue/plan-words";
import type {
  MembreDuDifferentiel,
  PartieDuDifferentiel,
} from "@/lib/catalogue/queries";
import { t } from "@/lib/i18n";

/**
 * Escouade (#98, spec 02 §4) : les mots de l'écran de mise à jour, partie par partie. Une page
 * d'administration : les outils et les motifs des règles sont nommés tels quels.
 */

/** Ce que la ligne d'une partie nomme. */
export function titreDePartie(partie: PartieDuDifferentiel): string {
  const libelle = partie.libelle ?? partie.cle ?? "";
  switch (partie.genre) {
    case "name":
      return t("Nom", "Name");
    case "title":
      return t("Titre", "Title");
    case "roleDescription":
      return t("Ce qu'il fait", "What it does");
    case "avatarSeed":
      return t("Tête", "Face");
    case "systemPrompt":
      return t("Consignes de la fiche", "Entry instructions");
    case "tool":
      return t(
        `Outil ${outil(partie.cle ?? "")} (${libelle})`,
        `Tool ${outil(partie.cle ?? "")} (${libelle})`,
      );
    case "skill":
      return t(`Compétence « ${libelle} »`, `Skill "${libelle}"`);
    case "canAsk":
      return t(`Solliciter ${libelle}`, `Ask ${libelle}`);
    case "rule": {
      const regle = partie.regle;
      const cible = regle
        ? `${regle.toolRef}${limite(regle.effect, regle.scope)}`
        : libelle;
      return t(`Règle sur ${cible}`, `Rule on ${cible}`);
    }
    case "member":
      return t("Place dans l'équipe", "Place in the team");
    case "askedBy":
      return t(`Être sollicité par ${libelle}`, `Be asked by ${libelle}`);
    case "skillTitle":
      return t("Titre de la compétence", "Skill title");
    case "skillSummary":
      return t("Résumé de la compétence", "Skill summary");
    case "skillInstructions":
      return t("Consignes de la compétence", "Skill instructions");
    case "skillTools":
      return t("Outils déclarés", "Declared tools");
  }
}

/** Une partie de texte : nom, titre, ce qu'il fait, tête, consignes de la fiche. */
export function estUnTexte(partie: PartieDuDifferentiel): boolean {
  return (
    partie.genre === "name" ||
    partie.genre === "title" ||
    partie.genre === "roleDescription" ||
    partie.genre === "avatarSeed" ||
    partie.genre === "systemPrompt"
  );
}

/** Escouade (#901) : une partie du contenu d'une compétence déjà écrite. */
export function estDUneCompetence(partie: PartieDuDifferentiel): boolean {
  return (
    partie.genre === "skillTitle" ||
    partie.genre === "skillSummary" ||
    partie.genre === "skillInstructions" ||
    partie.genre === "skillTools"
  );
}

/** Ce que vaut une règle, dans une phrase. */
export function comportement(valeur: string | null): string {
  switch (valeur) {
    case "ask":
      return t("Demande une validation", "Asks for approval");
    case "hand_off":
      return t(
        "La personne le fait elle-même",
        "The person does it themselves",
      );
    case "allow":
      return t("Passe sans validation", "Goes through without approval");
    case "pre_approved":
      return t(
        "Passe quand la personne l'a demandé",
        "Goes through when the person asked for it",
      );
    case null:
      return t("Aucune règle", "No rule");
    default:
      return valeur;
  }
}

/** Ce que vaut un droit (outil, compétence, collègue à solliciter) d'un côté. */
function droit(valeur: string | null): string {
  switch (valeur) {
    case "present":
      return t("Oui", "Yes");
    case "catalogue":
      return t("Oui (par la fiche)", "Yes (by the entry)");
    case "main":
      return t("Oui (à la main)", "Yes (by hand)");
    default:
      return t("Non", "No");
  }
}

/** Une valeur d'une partie, telle que l'écran la montre. */
function valeur(partie: PartieDuDifferentiel, brute: string | null): string {
  if (estUnTexte(partie) || estDUneCompetence(partie)) return brute ?? "";
  if (partie.genre === "rule") return comportement(brute);
  return droit(brute);
}

/**
 * Les valeurs d'une partie à comparer : la version installée et la nouvelle, et celle d'ici quand
 * elle a été changée depuis l'installation. Pour une compétence, celle d'ici est toujours montrée,
 * et la version précédente de la fiche seulement si on la connaît et qu'elle en diffère.
 */
export function valeursDePartie(
  partie: PartieDuDifferentiel,
): { libelle: string; texte: string }[] {
  if (partie.genre === "member") return [];
  // Rien à comparer sur un collègue à ajouter : seulement ce que vaut une règle.
  if (partie.etat === "ajout")
    return partie.genre === "rule"
      ? [
          {
            libelle: t("Nouvelle version", "New version"),
            texte: valeur(partie, partie.apres),
          },
        ]
      : [];
  const sansInstallee =
    estDUneCompetence(partie) &&
    (partie.avant === null || partie.avant === partie.local);
  return [
    ...(sansInstallee
      ? []
      : [
          {
            libelle: estDUneCompetence(partie)
              ? t(
                  "Version précédente de la fiche",
                  "The entry's previous version",
                )
              : t("Version installée", "Installed version"),
            texte: valeur(partie, partie.avant),
          },
        ]),
    ...(partie.etat === "conflit"
      ? [
          {
            libelle: t("La vôtre", "Yours"),
            texte: valeur(partie, partie.local),
          },
        ]
      : []),
    {
      libelle: t("Nouvelle version", "New version"),
      texte: valeur(partie, partie.apres),
    },
  ];
}

/** Ce que la mise à jour fait de cette partie, en une phrase. */
export function phraseDePartie(partie: PartieDuDifferentiel): string {
  const libelle = partie.libelle ?? partie.cle ?? "";
  switch (partie.etat) {
    case "deja":
      return t("Déjà ainsi : rien ne change.", "Already so: nothing changes.");
    case "conflit":
      /*
       * Rien sur ce qui a été changé ici : après une correction refusée, la version précédente de la
       * fiche n'a jamais été écrite, et votre version en diffère sans que personne y ait touché.
       */
      if (estDUneCompetence(partie))
        return t(
          "Votre version diffère de celle de la fiche. Choisissez la version à garder : sans choix, la vôtre reste.",
          "Your version differs from the entry's. Choose the version to keep: without a choice, yours stays.",
        );
      return t(
        "Changé ici depuis l'installation. Choisissez la version à garder : sans choix, la vôtre reste.",
        "Changed here since installing. Choose the version to keep: without a choice, yours stays.",
      );
    case "manquante":
      return partie.manque === "competence"
        ? t(
            "Pas accordée : une autre compétence porte déjà ce nom.",
            "Not granted: another skill already has this name.",
          )
        : partie.manque === "collegue"
          ? t(
              `${libelle} n'est pas installé. Si vous l'ajoutez, sous son nom sur cette page, ce droit s'y confirme. Sinon, il n'est pas accordé.`,
              `${libelle} isn't installed. If you add it, under its name on this page, you confirm this grant there. Otherwise it isn't granted.`,
            )
          : t(
              `Pas accordé : ${libelle} n'est pas branchée sur ce déploiement, ou n'annonce pas cet outil.`,
              `Not granted: ${libelle} isn't set up on this deployment, or doesn't list this tool.`,
            );
    case "ajout":
      if (partie.genre === "member")
        return t(
          "Sans votre choix, il n'est pas créé. Ajouté, il est visible de toutes les personnes de ce déploiement, et ses règles d'action valent pour toutes.",
          "Without your choice, it isn't created. Once added, everyone on this deployment can see it, and its approval rules apply to everyone.",
        );
      if (partie.genre === "rule")
        return t("Posée si vous l'ajoutez.", "Set if you add it.");
      return partie.avec.length > 1
        ? t(
            `Accordé seulement si vous ajoutez aussi ${libelle}.`,
            `Granted only if you also add ${libelle}.`,
          )
        : t("Accordé si vous l'ajoutez.", "Granted if you add it.");
    case "reportee":
      if (partie.genre === "member")
        return t(
          "La nouvelle version le retire de l'équipe. Il reste installé, sans équipe : il ne sollicite plus ses collègues, et eux ne le sollicitent plus.",
          "The new version takes it out of the team. It stays installed, on its own: it no longer asks its colleagues, and they no longer ask it.",
        );
      if (estUnTexte(partie))
        return t(
          "La nouvelle version remplace celle installée.",
          "The new version replaces the installed one.",
        );
      if (partie.genre === "rule")
        return partie.apres === null
          ? t(
              "La mise à jour retire cette règle.",
              "The update removes this rule.",
            )
          : partie.avant === null
            ? t(
                "La mise à jour pose cette règle.",
                "The update sets this rule.",
              )
            : t(
                "La mise à jour change cette règle.",
                "The update changes this rule.",
              );
      return partie.apres === null
        ? t("La mise à jour retire ce droit.", "The update removes this grant.")
        : t("La mise à jour l'accorde.", "The update grants it.");
  }
}

/** La case à cocher d'une partie qui élargit : ce que l'administrateur accorde. */
export function confirmationDePartie(partie: PartieDuDifferentiel): string {
  return partie.genre === "rule"
    ? t(
        "J'accepte que ce collègue IA demande moins de validations",
        "I accept that this Bot asks for fewer approvals",
      )
    : t("J'accorde ce droit", "I grant this");
}

/** Escouade (#901) : sous le titre d'une compétence que la nouvelle version corrige. */
export function phraseDeLaCompetence(): string {
  return t(
    "La nouvelle version de la fiche a un autre contenu pour cette compétence. Elle est partagée : la version que vous gardez vaut pour tous les collègues IA qui l'ont.",
    "The new version of the entry has different content for this skill. It's shared: the version you keep applies to every Bot that has it.",
  );
}

/** Ce qui arrive à un collègue de l'installation, sous son nom. */
export function phraseDuMembre(membre: MembreDuDifferentiel): string {
  /*
   * Une place de la fiche qu'aucun collègue de l'installation n'occupe : la nouvelle version l'ajoute,
   * ou l'administrateur a supprimé ce collègue. Le différentiel ne distingue pas les deux : la phrase
   * dit les deux. Il s'ajoute sur un choix (#900).
   */
  if (membre.statut === "absent")
    return t(
      "La nouvelle version a ce collègue IA dans l'équipe, mais il n'est pas installé : elle l'ajoute, ou il a été supprimé. Vous pouvez l'ajouter à l'équipe.",
      "The new version has this Bot in the team, but it isn't installed: the version adds it, or it was deleted. You can add it to the team.",
    );
  if (membre.statut === "retire")
    return t(
      "La nouvelle version n'a plus ce collègue IA dans l'équipe.",
      "The new version no longer has this Bot in the team.",
    );
  return membre.parties.length === 0
    ? t(
        "La nouvelle version ne change rien pour ce collègue IA.",
        "The new version changes nothing for this Bot.",
      )
    : t(
        "Ce que la nouvelle version change. Le reste, même modifié ici, ne bouge pas.",
        "What the new version changes. Everything else, even if changed here, stays.",
      );
}

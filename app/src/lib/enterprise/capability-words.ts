// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { t } from "@/lib/i18n";
import { keyedLookup } from "@/lib/lookup";
import type { CapabilityKey } from "./queries";

/**
 * Escouade (#2240) : les autorisations en français. Le serveur envoie leur nom et leur description en
 * anglais (`CAPABILITY_LABELS`, `server/src/admin/capabilities.ts`), que l'interface anglaise montre.
 * `Record` : une autorisation ajoutée sans ses mots ne compile pas.
 */
export const AUTORISATIONS_FR: Record<
  CapabilityKey,
  { title: string; description: string }
> = {
  useBots: {
    title: "Utiliser les collègues IA",
    description:
      "Une personne peut écrire aux collègues IA et les faire travailler en son nom.",
  },
  cloudBrowser: {
    title: "Navigateur des collègues IA",
    description:
      "Les collègues IA peuvent se servir du navigateur de leur ordinateur.",
  },
  cloudNetwork: {
    title: "Accès à Internet des collègues IA",
    description:
      "Les ordinateurs des collègues IA peuvent joindre Internet, dans les limites de la politique réseau.",
  },
  cloudComputer: {
    title: "Commandes et fichiers des collègues IA",
    description:
      "Les collègues IA peuvent lancer des commandes, et lire et écrire des fichiers, sur leur ordinateur.",
  },
  localComputer: {
    title: "Ordinateur de la personne",
    description:
      "Les collègues IA peuvent se servir de dossiers et de commandes sur l'ordinateur de la personne.",
  },
  customRules: {
    title: "Règles de validation personnelles",
    description:
      "Une personne peut enregistrer ses propres règles : toujours autoriser, ou demander d'abord.",
  },
  passwordManager: {
    title: "Mots de passe enregistrés",
    description:
      "Une personne peut enregistrer des identifiants et s'en servir pour connecter le navigateur d'un collègue IA.",
  },
  savedLoginGrants: {
    title: "Connexions sans redemander",
    description:
      "Une personne peut permettre à un collègue IA de se connecter à un site avec l'un de ses identifiants enregistrés, sans lui redemander, quand personne ne regarde.",
  },
  slackTeams: {
    title: "Collègues IA dans Slack et Teams",
    description:
      "Une personne peut relier un collègue IA à une conversation Slack ou Teams.",
  },
  teamBots: {
    title: "Partage avec l'équipe",
    description:
      "Une personne peut publier un collègue IA pour que toute l'équipe s'en serve.",
  },
  ownerApps: {
    title: "Applications données à ses collègues IA",
    description:
      "Une personne peut laisser ses propres collègues IA utiliser les applications qu'elle a connectées.",
  },
  isolatedComputers: {
    title: "Collègues IA isolés",
    description:
      "Une personne peut donner à un collègue IA un ordinateur pour lui seul, au lieu de celui que ses collègues IA partagent.",
  },
  proactive: {
    title: "Points de suivi",
    description:
      "Les collègues IA consultent en arrière-plan les applications d'une personne et la préviennent quand quelque chose l'attend.",
  },
};

const MOTS = new Map(Object.entries(AUTORISATIONS_FR));

/** Le nom d'une autorisation, dans la langue de l'interface ; `title` est celui du serveur. */
export function capabilityTitle(capability: string, title: string): string {
  return t(keyedLookup(MOTS, capability)?.title ?? title, title);
}

/** Ce que compte l'aperçu d'un changement, écrit en anglais par le serveur, après un nombre. */
export function capabilityUse(what: string): string {
  return what === "actions on their own computer"
    ? t("actions sur l'ordinateur de la personne", what)
    : what;
}

/** Un interrupteur, son nom et sa description dans la langue de l'interface. */
export function capabilityWords<
  Setting extends { capability: string; title: string; description: string },
>(setting: Setting): Setting {
  return {
    ...setting,
    title: capabilityTitle(setting.capability, setting.title),
    description: t(
      keyedLookup(MOTS, setting.capability)?.description ?? setting.description,
      setting.description,
    ),
  };
}

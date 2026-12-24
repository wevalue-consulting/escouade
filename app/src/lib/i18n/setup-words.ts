// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { SetupDetailCode, SetupRow } from "@/lib/setup/queries";
import { t } from "./index";

/**
 * Escouade (#192, spec 11) : la phrase d'une ligne de Paramètres > Configuration, dans la langue de
 * l'interface.
 *
 * Le serveur envoie la phrase anglaise (`detail`), et pour celles qui en ont un, son code et ses
 * valeurs (`detailCode`, `detailParams`). Le français et l'anglais sont écrits ici ; une ligne
 * sans code, ou dont le code est inconnu de cette version, garde la phrase du serveur. Le type exige
 * une phrase pour chaque code.
 */
const PHRASES: Readonly<
  Record<SetupDetailCode, (params: Readonly<Record<string, string>>) => string>
> = {
  "setup.model.ready": ({ product = "" }) =>
    t(`Permet à ${product} de vous répondre.`, `Lets ${product} answer you.`),
  "setup.model.no_key": ({ product = "" }) =>
    t(
      `Sans clé de modèle, ${product} ne peut pas répondre.`,
      `Without a model key, ${product} can't answer.`,
    ),
  "setup.model.refused_key": ({ product = "", endpoint = "" }) =>
    t(
      `${endpoint} a refusé la clé du modèle : ${product} ne peut pas répondre.`,
      `${endpoint} refused the model key, so ${product} can't answer.`,
    ),
  "setup.model.refused_model": ({ product = "", model = "", host }) =>
    host
      ? t(
          `${host} ne propose pas ${model} à la clé du modèle : ${product} ne peut pas répondre.`,
          `${host} doesn't offer ${model} to the model key, so ${product} can't answer.`,
        )
      : t(
          `La clé du modèle ne permet pas d'utiliser ${model} : ${product} ne peut pas répondre.`,
          `The model key can't use ${model}, so ${product} can't answer.`,
        ),
  "setup.model.not_checked": ({ endpoint = "" }) =>
    t(
      `La clé est définie, mais elle n'a pas encore été vérifiée. Vérifiez à nouveau pour interroger ${endpoint}.`,
      `The key is set but hasn't been checked. Check again to ask ${endpoint}.`,
    ),
  "setup.model.cannot_check": ({ product = "", host }) =>
    host
      ? t(
          `La clé est définie. ${product} ne peut pas vérifier ${host}.`,
          `The key is set. ${product} can't check ${host}.`,
        )
      : t(
          `La clé est définie. ${product} ne peut pas vérifier un point d'accès personnalisé.`,
          `The key is set. ${product} can't check a custom endpoint.`,
        ),
  // Escouade (#2108) : la ligne de l'ordinateur, et ce que lit un membre.
  "setup.computer.ready": () =>
    t(
      "Les collègues IA peuvent ouvrir des pages web et travailler sur des fichiers.",
      "Bots can browse the web and work with files.",
    ),
  "setup.computer.missing": () =>
    t(
      "Sans lui, les collègues IA ne peuvent ni ouvrir de page web ni travailler sur des fichiers.",
      "Without it, Bots can't browse the web or work with files.",
    ),
  "setup.computer.not_checked": () =>
    t(
      "Il est configuré. Un ordinateur démarre quand un collègue IA en a besoin pour la première fois.",
      "It's set up. A computer starts when a Bot first needs one.",
    ),
  "setup.member.missing": () =>
    t("L'administrateur s'en occupe.", "Your admin sets this up."),
  "setup.member.not_checked": () =>
    t(
      "C'est configuré, mais pas encore vérifié.",
      "It's set up but hasn't been checked yet.",
    ),
};

/** Escouade (#2108) : le titre d'une ligne. Les autres lignes (#182) gardent celui du serveur. */
export function setupTitle(row: Pick<SetupRow, "id" | "title">): string {
  if (row.id === "model") return t("Modèle", row.title);
  if (row.id === "computer") return t("Ordinateur des collègues IA", row.title);
  return row.title;
}

/** Escouade (#2108) : le nom de la page qui règle une ligne, comme son propre menu l'écrit. */
export function setupPageLabel(page: { label: string; path: string }): string {
  if (page.path === "/admin/computers") return t("Ordinateurs", page.label);
  if (page.path === "/admin/credentials") return t("Identifiants", page.label);
  return page.label;
}

/** La phrase d'une ligne, dans la langue de l'interface quand son code est connu. */
export function setupDetail(
  row: Pick<SetupRow, "detail" | "detailCode" | "detailParams">,
): string {
  const code = row.detailCode;
  if (!code || !Object.hasOwn(PHRASES, code)) return row.detail;
  return PHRASES[code](row.detailParams ?? {});
}

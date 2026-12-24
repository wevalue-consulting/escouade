// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { COPIES_SUR_ORDINATEUR } from "@openbot/shared/tool-name-fr";
import { intlLocale, t } from "@/lib/i18n";
import { asText, withoutUntrustedEnvelope } from "./tool-result";

/** Le reçu d'une copie sur l'ordinateur du collègue IA, dit à la personne. */
export type CopieRecue = {
  /** Le nom du fichier d'origine ; absent d'un reçu écrit avant #1993. */
  nom?: string;
  /** Ce que la ligne dépliée montre, en texte brut : le nom vient d'un tiers. */
  texte: string;
};

/**
 * Escouade (#1993) : le reçu d'un fichier copié de Fichiers, de Microsoft 365 ou de Google Drive sur
 * l'ordinateur du collègue IA (`saveDownloadedFile`, `server/src/plugins/fichier-ordinateur.ts`). La ligne
 * montrait son JSON, sans le nom : vingt copies se lisaient toutes pareil.
 *
 * Le serveur a déjà mis le nom sur une ligne, sans caractère invisible, et coupé. L'écran l'affiche en
 * texte, jamais en Markdown. Une autre réponse (un refus, une autre forme) ne donne rien : la ligne la
 * montre comme avant.
 */
export function copieRecue(
  name: string,
  answer: string | undefined,
): CopieRecue | undefined {
  const [, server, ...rest] = name.split("__");
  if (
    answer === undefined ||
    !COPIES_SUR_ORDINATEUR.has(`${server}/${rest.join("__")}`)
  )
    return undefined;
  let recu: unknown;
  try {
    recu = JSON.parse(withoutUntrustedEnvelope(asText(answer)).trim());
  } catch {
    return undefined;
  }
  if (typeof recu !== "object" || recu === null) return undefined;
  const { name: nom, path, size } = recu as Record<string, unknown>;
  if (typeof path !== "string" || typeof size !== "number") return undefined;
  const octets = new Intl.NumberFormat(intlLocale()).format(size);
  const connu = typeof nom === "string" && nom.trim() ? nom : undefined;
  return {
    ...(connu ? { nom: connu } : {}),
    texte: [
      ...(connu ? [t(`Fichier : ${connu}`, `File: ${connu}`)] : []),
      t(`Taille : ${octets} octets`, `Size: ${octets} bytes`),
      t(
        `Enregistré sur l'ordinateur du collègue IA sous : ${path}`,
        `Saved on the Bot's computer as: ${path}`,
      ),
    ].join("\n"),
  };
}

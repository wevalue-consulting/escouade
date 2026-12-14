// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Message } from "@ag-ui/core";
import {
  lienNormalise,
  type SourceLue,
  sourcesLuesDuFil,
} from "@openbot/shared/sources-lues";
import { IconCircleCheck } from "@tabler/icons-react";
import { type ComponentProps, createContext, useContext, useId } from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { t } from "@/lib/i18n";
import { markdownComponents } from "@/lib/markdown";
import { asText } from "@/lib/plugins/tool-result";

/**
 * Escouade (#874, spec 29 §4, spec 25 §3) : la mention « Lu à la source » sur les liens d'une réponse.
 *
 * Posée par l'écran, jamais par le modèle : un lien de la réponse porte la mention quand son adresse,
 * normalisée (casse de l'hôte, barre finale), est celle d'un jeu ou d'une API que l'application
 * « Données ouvertes » a rendu dans ce fil (`@openbot/shared/sources-lues`). Tout autre lien, vers
 * data.gouv.fr ou ailleurs, n'en porte aucune. La mention ne change ni le lien ni le texte du modèle.
 *
 * POURQUOI ICI, ET PAS SUR LE SERVEUR. La question 5 de la spec 25 propose de la calculer dans
 * l'application, à partir des résultats d'outil du fil affiché, qu'elle a déjà : rien de neuf ne
 * transite, et le calcul se refait à chaque affichage. Après la coupe d'un sujet, ses résultats ne
 * sont plus dans le fil : un lien du sujet précédent ne porte plus de mention.
 *
 * CE QUE C'EST, ET CE QUE CE N'EST PAS. Une aide à la relecture : elle dit que le lien mène à une
 * source que l'application a bien rendue, pas que la phrase qui l'entoure la cite fidèlement.
 */

/** Ce que le fil affiché a lu, lien normalisé par lien. Vide hors d'un fil. */
export const SourcesLuesContext = createContext<ReadonlyMap<string, SourceLue>>(
  new Map(),
);

/** Les sources d'une liste d'appels d'outil du fil : leur nom, et leur résultat tel que le fil le garde. */
export function sourcesDesAppels(
  appels: Iterable<{ nom: string; resultat?: string }>,
): ReadonlyMap<string, SourceLue> {
  const decodes = [...appels].map(({ nom, resultat }) => ({
    nom,
    ...(resultat === undefined ? {} : { resultat: asText(resultat) }),
  }));
  return sourcesLuesDuFil(decodes);
}

/**
 * Les sources d'un fil de messages AG-UI : chaque appel d'outil d'une réponse, avec le résultat que
 * porte le message d'outil du même identifiant.
 */
export function sourcesDesMessages(
  messages: readonly Message[] | undefined,
): ReadonlyMap<string, SourceLue> {
  if (!messages?.length) return new Map();
  const resultats = new Map<string, string>();
  for (const message of messages)
    if (message.role === "tool" && typeof message.content === "string")
      resultats.set(message.toolCallId, message.content);
  const appels: { nom: string; resultat?: string }[] = [];
  for (const message of messages)
    if (message.role === "assistant")
      for (const appel of message.toolCalls ?? []) {
        const resultat = resultats.get(appel.id);
        appels.push({
          nom: appel.function.name,
          ...(resultat === undefined ? {} : { resultat }),
        });
      }
  return sourcesDesAppels(appels);
}

/** Le détail de la mention : la source telle que sa fiche la nomme. */
export function detailDeLaSource(source: SourceLue): string {
  const quoi = source.fichier
    ? t(
        `« ${source.titre} » (fichier « ${source.fichier} »)`,
        `“${source.titre}” (file “${source.fichier}”)`,
      )
    : t(`« ${source.titre} »`, `“${source.titre}”`);
  const morceaux = [
    quoi,
    source.producteur,
    source.licence,
    source.date
      ? t(`mis à jour le ${source.date}`, `updated ${source.date}`)
      : undefined,
  ].filter(Boolean);
  return t(
    `Lu sur data.gouv.fr : ${morceaux.join(", ")}.`,
    `Read on data.gouv.fr: ${morceaux.join(", ")}.`,
  );
}

/**
 * La mention, après le lien. Un texte visible, pas seulement une couleur ; son détail s'ouvre au
 * survol et au focus du clavier (l'infobulle de l'interface), et un lecteur d'écran le lit comme la
 * description du bouton, par une copie cachée que `aria-describedby` désigne.
 */
function MentionLuALaSource({ source }: { source: SourceLue }) {
  const id = useId();
  const detail = detailDeLaSource(source);
  return (
    <>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              aria-describedby={id}
              className="ml-1 inline-flex items-center gap-1 rounded border bg-muted/40 px-1.5 py-0.5 align-middle font-normal text-muted-foreground text-xs leading-tight"
              type="button"
            />
          }
        >
          <IconCircleCheck aria-hidden="true" className="size-3 shrink-0" />
          {t("Lu à la source", "Read at the source")}
        </TooltipTrigger>
        <TooltipContent>{detail}</TooltipContent>
      </Tooltip>
      <span hidden id={id}>
        {detail}
      </span>
    </>
  );
}

const LienMarkdown = markdownComponents.a;

/** Un lien d'une réponse : celui de tout le Markdown, suivi de la mention s'il mène à une source lue. */
function LienDeReponse(props: ComponentProps<"a">) {
  const lues = useContext(SourcesLuesContext);
  const cle = lienNormalise(props.href);
  const source = cle ? lues.get(cle) : undefined;
  if (!source) return <LienMarkdown {...props} />;
  return (
    <>
      <LienMarkdown {...props} />
      <MentionLuALaSource source={source} />
    </>
  );
}

/**
 * Le rendu des liens dans la réponse d'un collègue IA. Seulement là : un lien dans le résultat d'un
 * outil, ou ailleurs, ne porte pas de mention.
 */
export const replyMarkdownComponents = {
  ...markdownComponents,
  a: LienDeReponse,
};

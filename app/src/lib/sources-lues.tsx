// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Message } from "@ag-ui/core";
import {
  appelsDuFil,
  lienNormalise,
  type SourceLue,
  sourcesLuesDuFil,
} from "@openbot/shared/sources-lues";
import { type TexteLu, textesLusDuFil } from "@openbot/shared/textes-lus";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconHelpCircle,
} from "@tabler/icons-react";
import {
  type ComponentProps,
  createContext,
  useContext,
  useId,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { StreamdownContext } from "streamdown";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { t } from "@/lib/i18n";
import { markdownComponents } from "@/lib/markdown";
import { asText } from "@/lib/plugins/tool-result";
import { EnTeteDeTableau } from "@/lib/tableau-reponse";
import { detailDuTexte, motsDuTexte } from "@/lib/textes-lus";
import { titresDeReponse } from "@/lib/titres-reponse";

/**
 * Escouade (#874, spec 29 §4 ; #1787, spec 25 §3) : la mention à côté d'un lien d'une réponse.
 *
 * Posée par l'écran, jamais par le modèle, en comparant l'adresse du lien, normalisée (casse de
 * l'hôte, barre finale), à celles que les applications intégrées ont rendues dans ce fil :
 * - « Données ouvertes » (`@openbot/shared/sources-lues`) : « Lu à la source » sur un jeu ou une API
 *   rendu. Tout autre lien vers data.gouv.fr n'en porte aucune.
 * - « Légifrance » (`@openbot/shared/textes-lus`) : « Lu à la source » pour un article dont le texte a
 *   été rendu, « Référence vérifiée » pour ce qui n'a été que vérifié, avec l'état qui appelle une
 *   réserve (`./textes-lus`). Tout autre lien vers Légifrance porte « Non vérifié ».
 * La mention ne change ni le lien ni le texte du modèle.
 *
 * POURQUOI ICI, ET PAS SUR LE SERVEUR. La question 5 de la spec 25 propose de la calculer dans
 * l'application, à partir des résultats d'outil du fil affiché, qu'elle a déjà : rien de neuf ne
 * transite, et le calcul se refait à chaque affichage. Après la coupe d'un sujet, ses résultats ne
 * sont plus dans le fil : un lien du sujet précédent n'est plus lu dans le nouveau. Une conversation
 * de groupe n'a pas ces résultats : le serveur y joint à chaque réponse les versions de Légifrance
 * qu'elle cite (`@openbot/shared/textes-cites`).
 *
 * CE QUE C'EST, ET CE QUE CE N'EST PAS. Une aide à la relecture : elle dit que le lien mène à une
 * source que l'application a bien rendue, pas que la phrase qui l'entoure la cite fidèlement.
 */

/** Ce qu'une adresse désigne : un jeu ou une API, ou une version de Légifrance. Les sites sont disjoints. */
type Lecture = SourceLue | TexteLu;
export type Lectures = ReadonlyMap<string, Lecture>;

/** Ce que le fil affiché a lu, lien normalisé par lien. Vide hors d'un fil. */
export const SourcesLuesContext = createContext<Lectures>(new Map());

function lecturesDuFil(
  appels: readonly { nom: string; resultat?: string }[],
): Lectures {
  return new Map<string, Lecture>([
    ...sourcesLuesDuFil(appels),
    ...textesLusDuFil(appels),
  ]);
}

/** Les sources d'une liste d'appels d'outil du fil : leur nom, et leur résultat tel que le fil le garde. */
export function sourcesDesAppels(
  appels: Iterable<{ nom: string; resultat?: string }>,
): Lectures {
  return lecturesDuFil(
    [...appels].map(({ nom, resultat }) => ({
      nom,
      ...(resultat === undefined ? {} : { resultat: asText(resultat) }),
    })),
  );
}

/**
 * Les sources d'un fil de messages AG-UI : chaque appel d'outil d'une réponse, avec le résultat que
 * porte le message d'outil du même identifiant.
 */
export function sourcesDesMessages(
  messages: readonly Message[] | undefined,
): Lectures {
  return lecturesDuFil(appelsDuFil(messages ?? []));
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
 * La mention, après le lien. Un texte visible, pas seulement une couleur ni une icône ; son détail
 * s'ouvre au survol, au focus du clavier et au toucher (l'infobulle de l'interface), et un lecteur
 * d'écran le lit comme la description du bouton, par une copie cachée que `aria-describedby` désigne.
 * Ce qui compte pour se servir de la référence est dans les mots, donc dans le nom du bouton : une
 * description peut ne pas être lue.
 *
 * AUCUN NŒUD DE TEXTE DANS LA RÉPONSE. « Copier le tableau » et « Télécharger le tableau » relèvent
 * tous ceux d'une cellule, même cachés : la mention et son détail se collaient au texte du modèle.
 * D'où un `<input>`, dont les mots sont la valeur, et une copie cachée hors de la réponse.
 */
function Mention({
  mots,
  detail,
  icone: Icone,
}: {
  mots: string;
  detail: string;
  icone: typeof IconCircleCheck;
}) {
  const id = useId();
  // Tenue ici pour le toucher : l'infobulle ne s'ouvre d'elle-même qu'à la souris et au clavier.
  const [ouvert, setOuvert] = useState(false);
  return (
    <span className="relative ml-1 inline-block max-w-full align-middle text-muted-foreground text-xs leading-tight">
      <Tooltip onOpenChange={setOuvert} open={ouvert}>
        <TooltipTrigger
          closeOnClick={false}
          onClick={() => setOuvert(true)}
          render={
            <input
              aria-describedby={id}
              className="inline-block max-w-full whitespace-normal rounded border bg-muted/40 py-0.5 pr-1.5 pl-5.5 text-left font-normal"
              type="button"
              value={mots}
            />
          }
        />
        <TooltipContent>{detail}</TooltipContent>
      </Tooltip>
      <Icone
        aria-hidden="true"
        className="-translate-y-1/2 pointer-events-none absolute top-1/2 left-1.5 size-3"
      />
      {createPortal(
        <span hidden id={id}>
          {detail}
        </span>,
        document.body,
      )}
    </span>
  );
}

const SITES_DE_LEGIFRANCE: readonly string[] = [
  "www.legifrance.gouv.fr",
  "legifrance.gouv.fr",
];

/** Un lien vers Légifrance, quelle que soit sa forme : c'est l'hôte exact qui le dit, rien d'autre. */
function versLegifrance(adresse: string | undefined): boolean {
  if (!adresse) return false;
  try {
    const { protocol, hostname } = new URL(adresse);
    return (
      (protocol === "https:" || protocol === "http:") &&
      SITES_DE_LEGIFRANCE.includes(hostname)
    );
  } catch {
    return false;
  }
}

/** La mention de ce lien, ou rien. */
function MentionDuLien({ href }: { href: string | undefined }) {
  const lectures = useContext(SourcesLuesContext);
  // La réponse arrive encore (`isAnimating` de chaque vue) : une adresse à moitié écrite, ou les
  // lectures d'un groupe, que le serveur ne joint qu'à une réponse finie, ne disent pas « Non vérifié ».
  const { isAnimating: enCours } = useContext(StreamdownContext);
  const cle = lienNormalise(href);
  const lecture = cle ? lectures.get(cle) : undefined;
  if (lecture && "lecture" in lecture) {
    const { mots, reserve } = motsDuTexte(lecture);
    return (
      <Mention
        detail={detailDuTexte(lecture)}
        icone={reserve ? IconAlertTriangle : IconCircleCheck}
        mots={mots}
      />
    );
  }
  if (lecture)
    return (
      <Mention
        detail={detailDeLaSource(lecture)}
        icone={IconCircleCheck}
        mots={t("Lu à la source", "Read at the source")}
      />
    );
  if (enCours || !versLegifrance(href)) return null;
  return (
    <Mention
      detail={t(
        "Cette adresse n'a été ni lue ni vérifiée sur Légifrance dans cette conversation. Ouvrez le lien pour contrôler la référence avant de vous en servir.",
        "This address was neither read nor checked on Légifrance in this conversation. Open the link to check the reference before using it.",
      )}
      icone={IconHelpCircle}
      mots={t("Non vérifié", "Not checked")}
    />
  );
}

const LienMarkdown = markdownComponents.a;

/** Un lien d'une réponse : celui de tout le Markdown, suivi de sa mention s'il en porte une. */
function LienDeReponse(props: ComponentProps<"a">) {
  return (
    <>
      <LienMarkdown {...props} />
      <MentionDuLien href={props.href} />
    </>
  );
}

/**
 * Le rendu des liens et des tableaux dans la réponse d'un collègue IA. Seulement là : un lien dans le
 * résultat d'un outil, ou ailleurs, ne porte pas de mention. Un tableau y défile au clavier (#1813).
 * Ses titres se rangent sous ceux de la page (#2194).
 */
export const replyMarkdownComponents = {
  ...markdownComponents,
  ...titresDeReponse,
  a: LienDeReponse,
  thead: EnTeteDeTableau,
};

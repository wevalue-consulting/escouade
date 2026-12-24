// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { DocumentCut } from "@openbot/shared/document-cut";
import { IconAlertTriangle } from "@tabler/icons-react";
import { locale, t } from "@/lib/i18n";

/** Où la lecture s'est arrêtée, et si la suite du texte manque ; undefined si tout le texte est lu. */
function arret(
  lecture: DocumentCut,
): { titre?: string; phrase: string } | undefined {
  const titre = t("Lecture partielle", "Partial read");
  if (lecture.kind === "pdf")
    return lecture.cut
      ? {
          titre,
          phrase: t(
            `Arrêt à la page ${lecture.read} sur ${lecture.pages}. La suite n'a pas été lue.`,
            `Stopped at page ${lecture.read} of ${lecture.pages}. The rest was not read.`,
          ),
        }
      : undefined;
  const { kind, percent } = lecture;
  if (percent === 100)
    return {
      phrase: t(
        "Le corps du texte a été lu en entier. La fin de ce qui l'accompagne manque : en-têtes et pieds de page, commentaires, modifications suivies ou notes.",
        "The body was read in full. The end of what comes with it is missing: headers and footers, comments, tracked changes or notes.",
      ),
    };
  return {
    titre,
    phrase:
      kind === "slides"
        ? t(
            `Arrêt vers ${percent} % des diapositives. La suite n'a pas été lue.`,
            `Stopped around ${percent}% of the slides. The rest was not read.`,
          )
        : t(
            `Arrêt vers ${percent} % du document. La suite n'a pas été lue.`,
            `Stopped around ${percent}% of the document. The rest was not read.`,
          ),
  };
}

/** Les pages lues sans texte : « Pages 2, 5 à 7 et 12 autres sans texte : … ». */
function pagesSansTexte(lecture: DocumentCut): string | undefined {
  if (lecture.kind !== "pdf" || lecture.empty.length === 0) return;
  const pages = lecture.empty.map(([premiere, derniere]) =>
    premiere === derniere
      ? `${premiere}`
      : t(`${premiere} à ${derniere}`, `${premiere} to ${derniere}`),
  );
  if (lecture.more > 0)
    pages.push(
      lecture.more === 1
        ? t("1 autre", "1 more")
        : t(`${lecture.more} autres`, `${lecture.more} more`),
    );
  const liste = new Intl.ListFormat(locale()).format(pages);
  const [premiere, derniere] = lecture.empty[0];
  return pages.length === 1 && premiere === derniere
    ? t(
        `Page ${liste} sans texte : elle est blanche, ou c'est une image (souvent un scan) qui n'a pas été lue.`,
        `Page ${liste} has no text: it is blank, or an image (often a scan) that was not read.`,
      )
    : t(
        `Pages ${liste} sans texte : elles sont blanches, ou ce sont des images (souvent des scans) qui n'ont pas été lues.`,
        `Pages ${liste} have no text: they are blank, or images (often scans) that were not read.`,
      );
}

/**
 * Escouade (#2124) : la tuile d'un PDF, d'un document ou d'une présentation dont une part n'a pas été
 * lue. Le collègue IA le sait ; sans elle, la personne dépendait de ce qu'il choisissait d'en dire.
 */
export function LectureDuDocument({
  lecture,
  nom,
}: {
  lecture: DocumentCut;
  nom?: string | undefined;
}) {
  const name = nom ?? t("Fichier sans nom", "Untitled file");
  const suite = arret(lecture);
  const pages = pagesSansTexte(lecture);
  return (
    <div
      role="note"
      aria-label={name}
      className="flex min-h-32 w-64 max-w-full flex-col gap-2 rounded-xl border border-border bg-muted/40 p-3 text-sm [overflow-wrap:anywhere]"
    >
      <p className="font-medium" dir="auto">
        {name}
      </p>
      {suite?.titre ? (
        <p className="flex items-center gap-1.5 font-medium">
          <IconAlertTriangle
            aria-hidden
            className="size-4 shrink-0 text-warning"
          />
          {suite.titre}
        </p>
      ) : null}
      {suite ? <p>{suite.phrase}</p> : null}
      {pages ? <p>{pages}</p> : null}
    </div>
  );
}

import { z } from "zod";
import type { GalleryComponent } from "@/lib/copilot/gallery-registry";
import { t } from "@/lib/i18n";
import { GalleryFrame } from "./frame";
import { GalleryMarkdown } from "./markdown";
import { euros } from "./nombres-francais";

export const QuoteCardProps = z.object({
  quote: z
    .string()
    .describe("The quotation itself, without surrounding quote marks"),
  attribution: z
    .string()
    .describe(
      "Who said or wrote it, e.g. 'Grace Hopper' or 'the 2026 annual report'",
    ),
  context: z
    .string()
    .optional()
    .describe(
      "One short line of context: where it is from, or why it matters here",
    ),
});

type QuoteArgs = z.infer<typeof QuoteCardProps>;

export function QuoteCard({ quote, attribution, context }: Partial<QuoteArgs>) {
  if (!quote) {
    return (
      <GalleryFrame title={t("Citation", "Quotation")}>
        <p className="text-sm text-muted-foreground">
          {t("Rien à citer.", "There is nothing to quote.")}
        </p>
      </GalleryFrame>
    );
  }

  return (
    <GalleryFrame caption={context} title={t("Citation", "Quotation")}>
      <blockquote className="border-l-2 border-border pl-4">
        <GalleryMarkdown className="text-sm leading-relaxed">
          {quote}
        </GalleryMarkdown>
        {attribution ? (
          <footer className="mt-2 text-xs text-muted-foreground">
            {attribution}
          </footer>
        ) : null}
      </blockquote>
    </GalleryFrame>
  );
}

export const GALLERY: GalleryComponent[] = [
  {
    name: "showQuote",
    title: t("Citation", "Quotation"),
    kind: "card",
    summary: t(
      "Montre une citation et son auteur.",
      "Shows a quotation and who said or wrote it.",
    ),
    description:
      "Show a quotation with its attribution. Use when the exact words matter, something a person said, or a line from a document you were given.",
    parameters: QuoteCardProps,
    Component: QuoteCard as GalleryComponent["Component"],
    // Escouade (#197) : en français, un exemple d'administration (spec 11, question 2).
    preview: {
      quote: t(
        `Un repas de moins de ${euros(75, { minimumFractionDigits: 0 })} ne demande pas de justificatif. Au-delà, il en faut un, et au-delà de ${euros(500, { minimumFractionDigits: 0 })}, l'accord de votre responsable avant la dépense.`,
        "Meals under $75 need no receipt. Anything above needs one, and anything above $500 needs your manager before you spend it.",
      ),
      attribution: t(
        "le règlement des frais de déplacement",
        "the expense policy",
      ),
      context: t("Modifié en mars.", "Last changed in March."),
    },
    confirmation: "The quotation is now on screen for the person.",
  },
];

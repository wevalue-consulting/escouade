// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { ReactNode } from "react";
import { z } from "zod";

/**
 * Escouade (#490) : ce que chaque surcharge d'A2UI (`a2ui.ts`) lit des propriétés du composant du SDK
 * qu'elle remplace, déclaré comme le SDK les déclare. Chaque surcharge est typée par son contrat
 * (`ProprietesSousContrat`), et `app/tests/a2ui-surcharges.test.ts` confronte chaque contrat au
 * manifeste du SDK (`standardUI.manifestComponents`) : nom, type, valeurs permises et caractère
 * obligatoire de chaque propriété lue, propriétés modifiables (`writable`) et emplacements (`slots`).
 *
 * POURQUOI. Le SDK de CopilotKit (1.85.0) type ses composants standard avec Zod 3, et l'application
 * résout Zod 4 : les propriétés que `GenerativeUIComponentProps<typeof standardUI, …>` donne valent
 * `any`, et `tsc` ne confronte rien. Une surcharge qui lit une propriété que le SDK a renommée, retirée
 * ou changée de type s'afficherait vide, ou laisserait passer ce qu'elle devait retirer (l'image d'une
 * `EntityCard`, par exemple). Désormais, le composant ne lit que ce que son contrat déclare (`tsc`), et
 * le contrat ne déclare que ce que le SDK déclare (le test).
 *
 * Une propriété que la surcharge transmet telle quelle au composant du SDK (`TextField`, `EntityCard`)
 * n'a pas à y figurer : seules celles qu'elle lit ou qu'elle retire.
 */
export const CONTRATS_DES_SURCHARGES = {
  Code: {
    props: z.object({ text: z.string(), language: z.string().optional() }),
  },
  Markdown: {
    props: z.object({ text: z.string(), streaming: z.boolean().optional() }),
  },
  TextField: {
    props: z.object({
      value: z.union([z.string(), z.number()]).optional(),
      variant: z
        .enum([
          "shortText",
          "longText",
          "number",
          "obscured",
          "email",
          "url",
          "tel",
        ])
        .optional(),
    }),
    writable: ["value"],
  },
  Image: {
    props: z.object({ url: z.string(), description: z.string().optional() }),
  },
  ImageGrid: {
    props: z.object({
      images: z
        .array(
          z.object({
            url: z.string(),
            description: z.string().optional(),
            caption: z.string().optional(),
          }),
        )
        .optional(),
    }),
  },
  CarouselMediaItem: {
    props: z.object({
      url: z.string(),
      description: z.string().optional(),
      size: z.enum(["sm", "md", "lg"]).optional(),
    }),
    slots: { children: "multiple" },
  },
  Video: {
    props: z.object({ url: z.string(), title: z.string().optional() }),
  },
  AudioPlayer: {
    props: z.object({ url: z.string(), description: z.string().optional() }),
  },
  HtmlView: {
    props: z.object({ title: z.string().optional() }),
  },
  EntityCard: {
    props: z.object({ image: z.string().optional() }),
  },
} as const satisfies Record<string, ContratDeSurcharge>;

/** Le contrat d'une surcharge : les propriétés qu'elle lit, celles qu'elle écrit, ses emplacements. */
export type ContratDeSurcharge = {
  props: z.ZodObject;
  writable?: readonly string[];
  slots?: Readonly<Record<string, "single" | "multiple">>;
};

export type NomSousContrat = keyof typeof CONTRATS_DES_SURCHARGES;

type Contrat<N extends NomSousContrat> = (typeof CONTRATS_DES_SURCHARGES)[N];
type Lues<N extends NomSousContrat> = z.output<Contrat<N>["props"]>;
type Ecrites<N extends NomSousContrat> =
  Contrat<N> extends {
    writable: readonly (infer K extends string)[];
  }
    ? K & keyof Lues<N>
    : never;
type Emplacements<N extends NomSousContrat> =
  Contrat<N> extends {
    slots: infer S;
  }
    ? keyof S & string
    : never;

/**
 * Les propriétés qu'une surcharge reçoit, d'après son contrat : celles qu'elle lit, un `set…` pour
 * chacune de celles qu'elle écrit, et un nœud React par emplacement, comme le SDK les passe
 * (`GenerativeUIComponentProps`).
 */
export type ProprietesSousContrat<N extends NomSousContrat> = Lues<N> & {
  [K in Ecrites<N> as `set${Capitalize<K>}`]: (value: Lues<N>[K]) => void;
} & { [K in Emplacements<N>]?: ReactNode };

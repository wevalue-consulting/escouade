// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { standardUI } from "@copilotkit/react-core/v2/generative-ui";
import { z } from "zod";
import { SURCHARGES } from "@/lib/copilot/a2ui";
import {
  CONTRATS_DES_SURCHARGES,
  type ContratDeSurcharge,
} from "@/lib/copilot/a2ui-contrats";

/**
 * Escouade (#490) : chaque surcharge d'A2UI lit les propriétés du composant du SDK qu'elle remplace
 * sous les noms, les types et les valeurs que le SDK leur donne.
 *
 * `tsc` tient la moitié de la chaîne : une surcharge ne lit que ce que son contrat déclare
 * (`a2ui-contrats.ts`, `SURCHARGES` de `a2ui.ts`). Ce test tient l'autre : le contrat ne déclare que ce
 * que le SDK déclare, lu dans son manifeste (`standardUI.manifestComponents`, ce que le modèle reçoit).
 * Les types que le SDK donne à ses composants valent `any` dans l'application (Zod 3 dans le SDK, Zod 4
 * ici) : sans ce test, une montée du SDK qui renomme une propriété passerait sans bruit.
 */

/** Ce que ce test lit d'un schéma JSON. */
type Schema = {
  type?: string | string[];
  enum?: unknown[];
  anyOf?: Schema[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
};

type Manifeste = Record<string, { props: Schema } | undefined>;

/** Le manifeste du SDK, tel que le modèle le reçoit. */
const MANIFESTE = (standardUI as unknown as { manifestComponents: Manifeste })
  .manifestComponents;

/** Les types JSON qu'un schéma admet, `anyOf` compris, triés. */
function types(schema: Schema): string[] {
  if (schema.anyOf) return [...new Set(schema.anyOf.flatMap(types))].sort();
  return schema.type === undefined ? [] : [schema.type].flat().sort();
}

/** Les valeurs qu'un schéma énumère, `anyOf` compris, triées ; aucune s'il n'en énumère pas. */
function valeurs(schema: Schema): string[] {
  const toutes = [
    ...(schema.enum ?? []),
    ...(schema.anyOf ?? []).flatMap((membre) => membre.enum ?? []),
  ];
  return toutes.map((valeur) => JSON.stringify(valeur)).sort();
}

/**
 * Ce en quoi le contrat s'écarte du SDK, pour chaque propriété qu'il déclare, à toute profondeur : une
 * propriété que le SDK ne déclare pas, un autre type, d'autres valeurs permises, obligatoire d'un côté
 * et facultative de l'autre. Les propriétés que le contrat ne déclare pas ne comptent pas : la
 * surcharge ne les lit pas.
 */
function ecarts(
  contrat: Schema,
  sdk: Schema | undefined,
  chemin: string,
): string[] {
  if (!sdk) return [`${chemin} : le SDK ne la déclare pas`];
  const releves: string[] = [];
  const [typesContrat, typesSdk] = [types(contrat), types(sdk)];
  if (typesContrat.join("|") !== typesSdk.join("|"))
    releves.push(
      `${chemin} : de type ${typesContrat.join("|")} au contrat, ${typesSdk.join("|")} au SDK`,
    );
  const [valeursContrat, valeursSdk] = [valeurs(contrat), valeurs(sdk)];
  if (valeursContrat.join() !== valeursSdk.join())
    releves.push(
      `${chemin} : valeurs [${valeursContrat.join(", ")}] au contrat, [${valeursSdk.join(", ")}] au SDK`,
    );
  if (contrat.items)
    releves.push(...ecarts(contrat.items, sdk.items, `${chemin}[]`));
  for (const [nom, propriete] of Object.entries(contrat.properties ?? {})) {
    const sous = `${chemin}.${nom}`;
    const proprieteSdk = sdk.properties?.[nom];
    releves.push(...ecarts(propriete, proprieteSdk, sous));
    if (!proprieteSdk) continue;
    const [obligatoire, obligatoireSdk] = [
      contrat.required?.includes(nom) === true,
      sdk.required?.includes(nom) === true,
    ];
    if (obligatoire !== obligatoireSdk)
      releves.push(
        `${sous} : ${obligatoire ? "obligatoire" : "facultative"} au contrat, ${obligatoireSdk ? "obligatoire" : "facultative"} au SDK`,
      );
  }
  return releves;
}

/** Les écarts d'un contrat au composant du SDK qu'il nomme : propriétés, écritures, emplacements. */
function ecartsDuContrat(nom: string, contrat: ContratDeSurcharge): string[] {
  const definition = standardUI.components.get(nom);
  const manifeste = MANIFESTE[nom];
  if (!definition || !manifeste)
    return [`${nom} : le SDK n'a pas ce composant`];
  const releves = ecarts(
    z.toJSONSchema(contrat.props) as Schema,
    manifeste.props,
    nom,
  );
  for (const ecrite of contrat.writable ?? [])
    if (!(definition.writable ?? []).includes(ecrite))
      releves.push(`${nom}.${ecrite} : le SDK ne la rend pas modifiable`);
  const [emplacements, emplacementsSdk] = [
    JSON.stringify(Object.entries(contrat.slots ?? {}).sort()),
    JSON.stringify(Object.entries(definition.slots ?? {}).sort()),
  ];
  if (emplacements !== emplacementsSdk)
    releves.push(
      `${nom} : emplacements ${emplacements} au contrat, ${emplacementsSdk} au SDK`,
    );
  return releves;
}

describe("les surcharges d'A2UI et le SDK (#490)", () => {
  test("chaque surcharge a son contrat, et chaque contrat sa surcharge", () => {
    expect(Object.keys(SURCHARGES).sort()).toEqual(
      Object.keys(CONTRATS_DES_SURCHARGES).sort(),
    );
  });

  for (const [nom, contrat] of Object.entries(CONTRATS_DES_SURCHARGES))
    test(`${nom} : le contrat de la surcharge est celui du SDK`, () => {
      expect(ecartsDuContrat(nom, contrat)).toEqual([]);
    });

  test("un contrat qui ne correspond plus au SDK est relevé", () => {
    const code = (props: z.ZodObject): ContratDeSurcharge => ({ props });
    // Une propriété renommée, ou que le SDK ne déclare pas.
    expect(
      ecartsDuContrat("Code", code(z.object({ contenu: z.string() }))),
    ).toEqual(["Code.contenu : le SDK ne la déclare pas"]);
    // Un autre type.
    expect(
      ecartsDuContrat("Code", code(z.object({ text: z.number() }))),
    ).toEqual(["Code.text : de type number au contrat, string au SDK"]);
    // Obligatoire d'un côté, facultative de l'autre, dans les deux sens.
    expect(
      ecartsDuContrat("Code", code(z.object({ language: z.string() }))),
    ).toEqual(["Code.language : obligatoire au contrat, facultative au SDK"]);
    expect(
      ecartsDuContrat("Code", code(z.object({ text: z.string().optional() }))),
    ).toEqual(["Code.text : facultative au contrat, obligatoire au SDK"]);
    // Une valeur en moins, ou en trop.
    expect(
      ecartsDuContrat("CarouselMediaItem", {
        props: z.object({ size: z.enum(["sm", "lg"]).optional() }),
        slots: { children: "multiple" },
      }),
    ).toEqual([
      'CarouselMediaItem.size : valeurs ["lg", "sm"] au contrat, ["lg", "md", "sm"] au SDK',
    ]);
    // À l'intérieur d'une liste.
    expect(
      ecartsDuContrat("ImageGrid", {
        props: z.object({
          images: z.array(z.object({ adresse: z.string() })).optional(),
        }),
      }),
    ).toEqual(["ImageGrid.images[].adresse : le SDK ne la déclare pas"]);
    // Une écriture que le SDK ne permet pas, un emplacement qu'il n'a pas, un composant qu'il n'a plus.
    expect(
      ecartsDuContrat("Code", {
        props: z.object({ text: z.string() }),
        writable: ["text"],
        slots: { children: "single" },
      }),
    ).toEqual([
      "Code.text : le SDK ne la rend pas modifiable",
      'Code : emplacements [["children","single"]] au contrat, [] au SDK',
    ]);
    expect(
      ecartsDuContrat("Diaporama", code(z.object({ text: z.string() }))),
    ).toEqual(["Diaporama : le SDK n'a pas ce composant"]);
  });
});

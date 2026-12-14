// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { GalleryComponent } from "@/lib/copilot/gallery-registry";
import { setLocale } from "@/lib/i18n";
import { GALERIE_EN_ANGLAIS } from "./galerie-anglais.fixture";

/**
 * Escouade (#197, spec 11 question 2) : la galerie de composants montre ses exemples en français.
 *
 * Avant, la galerie (Paramètres, et Administration > Composants d'interface) montrait chaque
 * composant avec son exemple anglais d'origine : « Invoice 2043 », « Northwind Traders »,
 * « $4,280.00 ». Tranché par le pilotage le 5 décembre 2026 : des exemples d'administration en
 * français (dossier de subvention, courrier), des montants en euros au format `fr-FR`, et l'anglais
 * d'origine, mot pour mot, dans l'interface en anglais.
 *
 * L'exemple (`preview`) est écrit au chargement du module, par `t()`. Le test charge donc chaque
 * module de la galerie deux fois, à neuf, une fois dans chaque langue (`?en-197`, `?fr-197` : un
 * module chargé sous une autre adresse est évalué de nouveau), et compare les deux exemples champ par
 * champ :
 * - un texte est traduit : le français diffère de l'anglais ;
 * - un montant en dollars devient un montant en euros, écrit au format `fr-FR` (espace insécable
 *   avant « € ») ;
 * - un identifiant (`id`, `type`, `basis`, un ton, l'état d'une décision), un nombre ou un texte
 *   sans lettre reste le même : c'est le même exemple, dans l'autre langue.
 *
 * #602 : l'anglais des 14 exemples est fixé mot pour mot par `galerie-anglais.fixture.ts`. Sans lui,
 * l'anglais d'un graphique pouvait changer sans qu'aucun test échoue.
 */

const GALERIE = join(import.meta.dir, "..", "src", "components", "gallery");

/** Les clés dont la valeur est lue par le composant, jamais montrée telle quelle. */
const IDENTIFIANTS = new Set([
  "id",
  "type",
  "basis",
  "tone",
  "changeTone",
  "statusTone",
]);
const LETTRE = /\p{L}/u;

type Exemples = Map<string, Record<string, unknown>>;

/** Les exemples de chaque composant de la galerie, chargés à neuf dans une langue. */
async function exemples(langue: "fr" | "en"): Promise<Exemples> {
  setLocale(langue);
  const out: Exemples = new Map();
  for (const name of readdirSync(GALERIE).filter((n) => n.endsWith(".tsx"))) {
    const module = (await import(`${join(GALERIE, name)}?${langue}-197`)) as {
      GALLERY?: GalleryComponent[];
    };
    for (const composant of module.GALLERY ?? [])
      if (composant.preview) out.set(composant.name, composant.preview);
  }
  return out;
}

type Ecart = string;

/** Compare deux exemples, champ par champ ; chaque écart est noté avec son chemin. */
function comparer(
  fr: unknown,
  en: unknown,
  chemin: string,
  cle: string,
  ecarts: Ecart[],
  traduits: string[],
): void {
  if (typeof en === "function") return;
  if (Array.isArray(en)) {
    if (!Array.isArray(fr) || fr.length !== en.length) {
      ecarts.push(`${chemin} : pas la même liste`);
      return;
    }
    for (const [index, valeur] of en.entries())
      comparer(fr[index], valeur, `${chemin}[${index}]`, cle, ecarts, traduits);
    return;
  }
  if (en && typeof en === "object") {
    if (!fr || typeof fr !== "object") {
      ecarts.push(`${chemin} : pas le même objet`);
      return;
    }
    const cles = new Set([...Object.keys(en), ...Object.keys(fr)]);
    for (const k of cles)
      comparer(
        (fr as Record<string, unknown>)[k],
        (en as Record<string, unknown>)[k],
        `${chemin}.${k}`,
        k,
        ecarts,
        traduits,
      );
    return;
  }
  if (typeof en !== "string" || typeof fr !== "string") {
    if (fr !== en)
      ecarts.push(`${chemin} : ${String(fr)} au lieu de ${String(en)}`);
    return;
  }
  const identifiant =
    IDENTIFIANTS.has(cle) || (cle === "status" && en === "executing");
  if (en.includes("$")) {
    if (fr.includes("$") || !fr.includes(" €"))
      ecarts.push(
        `${chemin} : « ${fr} » n'est pas un montant en euros au format fr-FR`,
      );
    traduits.push(fr);
  } else if (!identifiant && !LETTRE.test(en) && /[.%]/.test(en)) {
    // Un nombre mis en forme (« 1.4% ») : écrit au format fr-FR, vérifié plus bas.
    if (fr === en)
      ecarts.push(`${chemin} : « ${en} » n'est pas au format fr-FR`);
    traduits.push(fr);
  } else if (identifiant || !LETTRE.test(en)) {
    if (fr !== en) ecarts.push(`${chemin} : « ${fr} » au lieu de « ${en} »`);
  } else if (fr === en) {
    ecarts.push(`${chemin} : « ${en} » n'est pas traduit`);
  } else traduits.push(fr);
  // Les nombres français : la virgule décimale, et une espace insécable, jamais une espace
  // ordinaire, entre les milliers et avant « € » et « % ».
  if (/\d ?[€%]|\d \d|\d\.\d/.test(fr))
    ecarts.push(`${chemin} : « ${fr} » n'est pas écrit au format fr-FR`);
}

describe("la galerie de composants en français (#197)", () => {
  let fr: Exemples;
  let en: Exemples;
  beforeAll(async () => {
    en = await exemples("en");
    fr = await exemples("fr");
  });
  afterAll(() => setLocale("en"));

  test("l'anglais des 14 exemples reste celui d'origine, mot pour mot (#602)", () => {
    // Sans leurs fonctions (`respond`), qu'un exemple ne montre pas.
    const anglais = JSON.parse(JSON.stringify(Object.fromEntries(en)));
    expect(Object.keys(GALERIE_EN_ANGLAIS)).toHaveLength(14);
    expect(anglais).toEqual(GALERIE_EN_ANGLAIS);
  });

  test("chaque exemple est traduit, avec ses montants en euros, et reste le même exemple", () => {
    expect([...fr.keys()].sort()).toEqual([...en.keys()].sort());
    expect(en.size).toBeGreaterThanOrEqual(12);
    const ecarts: Ecart[] = [];
    const traduits: string[] = [];
    for (const [nom, exemple] of en)
      comparer(fr.get(nom), exemple, nom, "", ecarts, traduits);
    expect(ecarts).toEqual([]);
    expect(traduits.length).toBeGreaterThan(80);
  });

  test("l'anglais reste celui d'origine, et le français dit un exemple d'administration", () => {
    expect(en.get("showRecord")).toEqual({
      title: "Invoice 2043",
      subtitle: "Northwind Traders",
      status: "Approved",
      fields: [
        { label: "Amount", value: "$4,280.00" },
        { label: "Raised", value: "12 March" },
        { label: "Owner", value: "Priya Raman" },
      ],
    });
    expect(fr.get("showRecord")).toEqual({
      title: "Dossier de subvention 2043",
      subtitle: "Association Les Jardins partagés",
      status: "Validé",
      fields: [
        { label: "Montant", value: "4 280,00 €" },
        { label: "Déposé le", value: "12 mars" },
        { label: "Instruit par", value: "Service de la vie associative" },
      ],
    });
    const metrics = fr.get("showMetrics")?.metrics as Record<string, string>[];
    expect(metrics.map(({ value }) => value)).toEqual([
      "412 k €",
      "38",
      "1,4 %",
    ]);
    expect(metrics[0]?.change).toBe("+12 % sur le mois dernier");
  });
});

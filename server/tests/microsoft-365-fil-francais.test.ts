// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1566) : chaque lecture de Microsoft 365 se dit en français dans le fil. Dépliée, la
 * ligne des appels montrait « Search files », « Read file », « Search mail » à une personne qui
 * cherchait la transcription de sa réunion dans OneDrive (#1052), alors que les mêmes lectures de
 * Docs, de Fichiers et de la Messagerie étaient en français (#1220, #1461).
 *
 * Tenu ici, à côté de la liste des outils que sert le serveur (`listTools`) : une lecture ajoutée au
 * connecteur sans son libellé dans `READ_STEPS_FR` (`shared/tool-name-fr.ts`) fait échouer ce test,
 * au lieu de s'afficher en anglais.
 */
import { describe, expect, test } from "bun:test";
import { readToolName } from "@openbot/shared/tool-name";
import { READ_STEPS_FR } from "@openbot/shared/tool-name-fr";
import { listTools } from "../src/plugins/microsoft-graph";

const APPLICATION = "microsoft-365";

/**
 * Les écritures du connecteur, nommées ailleurs : le brouillon (`MAIL_WRITES_FR`), l'événement
 * (`MICROSOFT_EVENT`) et la copie sur l'ordinateur, commune à Fichiers et Google Drive.
 */
const ECRITURES = new Set([
  "create_draft",
  "create_event",
  "save_file_to_computer",
]);

async function lectures(): Promise<string[]> {
  return (await listTools({ url: "https://graph.microsoft.com/v1.0" }))
    .map((tool) => tool.name)
    .filter((name) => !ECRITURES.has(name))
    .sort();
}

describe("#1566. Les lectures de Microsoft 365 dans le fil", () => {
  test("chaque lecture servie a son libellé français, et aucun autre outil de l'application n'en a", async () => {
    const servies = await lectures();
    expect(servies.length).toBeGreaterThan(0);
    const traduites = [...READ_STEPS_FR.keys()]
      .filter((name) => name.startsWith(`mcp__${APPLICATION}__`))
      .map((name) => name.slice(`mcp__${APPLICATION}__`.length))
      .sort();
    expect(traduites).toEqual(servies);
  });

  test("en français, l'étape dit ce qu'elle fait et nomme Microsoft 365 ; en anglais, rien ne change", async () => {
    for (const name of await lectures()) {
      const appel = `mcp__${APPLICATION}__${name}`;
      const fr = readToolName(appel, false, "fr");
      expect(fr.detail).toBe("Microsoft 365");
      expect(fr.label).toBe(READ_STEPS_FR.get(appel) ?? "");
      // Pendant l'appel, le même libellé : la ligne ne change pas de mots à l'arrivée du résultat.
      expect(readToolName(appel, true, "fr")).toEqual(fr);
      // L'anglais garde le nom de l'outil mis en mots.
      expect(readToolName(appel).label).not.toBe(fr.label);
      expect(readToolName(appel).detail).toBe("Microsoft 365");
    }
  });
});

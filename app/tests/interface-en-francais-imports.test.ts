// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * Escouade (#37) : l'interface lit l'issue d'une étape par `@/lib/i18n/server-words`, qui la dit
 * dans la langue de l'interface, et jamais directement par `@openbot/shared/approval-outcomes`, qui
 * la dit en anglais par défaut. Un nouvel écran qui importerait la version anglaise remontrerait
 * « You declined it. » à une personne qui lit l'interface en français.
 *
 * À part de `interface-en-francais.test.tsx` : là-bas, le DOM simulé est installé pour tout le
 * fichier, et lire les quelque 700 sources de l'app y prenait plus que le délai d'un test.
 */

const SOURCE = join(import.meta.dir, "..", "src");

function files(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    return statSync(path).isDirectory()
      ? files(path)
      : /\.(ts|tsx)$/.test(entry)
        ? [path]
        : [];
  });
}

const DIRECT_IMPORT =
  /import\s*\{[^}]*\boutcomeForPerson\b[^}]*\}\s*from\s*"@openbot\/shared\/approval-outcomes"/;

/**
 * Lire toutes les sources prend quelques dixièmes de seconde sous Linux, mais plus que les cinq
 * secondes par défaut d'un test sur un poste Windows chargé (mesuré le 2026-12-04) : le délai est
 * donc donné ici, plutôt que d'échouer selon la machine.
 */
const SCAN_TIMEOUT_MS = 60_000;

describe("le code de l'interface", () => {
  test(
    "passe toujours par la version traduite de l'issue d'une étape",
    () => {
      const direct = files(SOURCE).filter(
        (path) =>
          !path.endsWith(join("lib", "i18n", "server-words.ts")) &&
          DIRECT_IMPORT.test(readFileSync(path, "utf8")),
      );
      expect(direct).toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );

  test("le motif reconnaît bien un import direct", () => {
    expect(
      DIRECT_IMPORT.test(
        'import {\n  declinedByPerson,\n  outcomeForPerson,\n} from "@openbot/shared/approval-outcomes";',
      ),
    ).toBe(true);
    expect(
      DIRECT_IMPORT.test(
        'import { outcomeForPerson } from "@/lib/i18n/server-words";',
      ),
    ).toBe(false);
  });
});

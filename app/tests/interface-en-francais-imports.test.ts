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
 * Escouade (#24) : de même pour les étapes d'un collègue IA (« Opened page », « Save a file »),
 * lues par `@/lib/i18n/tool-words` et jamais directement par `@openbot/shared/tool-name`. Et côté
 * serveur, que `app/src` ne voit pas : un appel à `outcomeForPerson` sans langue, dans `server/src`
 * ou `shared`, renvoie l'anglais à une personne (la raison d'un refus montrée par un composant,
 * `server/src/components/functions.ts`, l'a fait).
 *
 * À part de `interface-en-francais.test.tsx` : là-bas, le DOM simulé est installé pour tout le
 * fichier, et lire les quelque 700 sources de l'app y prenait plus que le délai d'un test.
 */

const ROOT = join(import.meta.dir, "..", "..");
const SOURCE = join(ROOT, "app", "src");

function files(directory: string): string[] {
  return readdirSync(directory).flatMap((entry) => {
    const path = join(directory, entry);
    if (entry === "node_modules") return [];
    return statSync(path).isDirectory()
      ? files(path)
      : /\.(ts|tsx)$/.test(entry) && !/\.test\.tsx?$/.test(entry)
        ? [path]
        : [];
  });
}

const DIRECT_IMPORT =
  /import\s*\{[^}]*\boutcomeForPerson\b[^}]*\}\s*from\s*"@openbot\/shared\/approval-outcomes"/;

/**
 * Les étapes en anglais : `readToolName`, `ownToolLabel`, `ownToolAttempt` ou `appToolName` (#115)
 * pris dans `shared`. Et ce qu'une validation demande, `approvalPhrase` ou `approvalWords` (#255) :
 * le titre d'une carte disait « Save a file todo.txt in share » dans l'interface française. Et
 * `approvalDetails` et `ruleTitle` (#470) : « Yes » sous une carte, « Any action » sur une règle.
 * Et `inFolder` (#493) : une étape dans un dossier et sa ligne du registre disaient « todo.txt in
 * share ».
 */
const DIRECT_TOOL_WORDS =
  /import\s*\{[^}]*\b(readToolName|ownToolLabel|ownToolAttempt|appToolName|approvalPhrase|approvalWords|approvalDetails|ruleTitle|inFolder)\b[^}]*\}\s*from\s*"@openbot\/shared\/tool-name"/;

/**
 * Escouade (#251) : la phrase d'un appel d'outil refusé par la validation des entrées, prise dans
 * `shared`, où elle est en anglais par défaut.
 */
const DIRECT_INVALID_CALL =
  /import\s*\{[^}]*\binvalidToolCallForPerson\b[^}]*\}\s*from\s*"@openbot\/shared\/invalid-tool-call"/;

/**
 * Escouade (#322) : le refus du fournisseur du modèle, pris dans `shared`, où il est en anglais par
 * défaut.
 */
const DIRECT_PROVIDER_REFUSAL =
  /import\s*\{[^}]*\b(providerRefusalForPerson|providerRefusalWords)\b[^}]*\}\s*from\s*"@openbot\/shared\/provider-refusal"/;

/**
 * Escouade (#187) : le catalogue des codes d'erreur, lu par `@/lib/i18n/person-messages` dans la
 * langue de l'interface, jamais directement.
 */
const DIRECT_PERSON_MESSAGES = /from\s*"@openbot\/shared\/person-messages"/;

/**
 * Escouade (#189) : les mots du registre d'audit (colonne Action, filtres par type, rapport
 * d'activité), lus par `@/lib/i18n/audit-words` dans la langue de l'interface, jamais directement :
 * pris dans `shared`, ils sont en anglais par défaut, et la colonne lisait « Save a file ».
 */
const DIRECT_AUDIT_WORDS = /from\s*"@openbot\/shared\/audit-words"/;

/**
 * Un appel à `outcomeForPerson` avec un seul argument : aucune virgule hors des parenthèses
 * imbriquées (un niveau suffit pour `outcomeForPerson(text.trim())`).
 */
const WITHOUT_LANGUAGE = /\boutcomeForPerson\((?:[^(),]|\([^()]*\))*\)/;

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

  test(
    "passe toujours par la version traduite des étapes d'un collègue IA",
    () => {
      const direct = files(SOURCE).filter(
        (path) =>
          !path.endsWith(join("lib", "i18n", "tool-words.ts")) &&
          DIRECT_TOOL_WORDS.test(readFileSync(path, "utf8")),
      );
      expect(direct).toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );

  test(
    "passe toujours par la version traduite d'un appel refusé par la validation",
    () => {
      const direct = files(SOURCE).filter(
        (path) =>
          !path.endsWith(join("lib", "i18n", "server-words.ts")) &&
          DIRECT_INVALID_CALL.test(readFileSync(path, "utf8")),
      );
      expect(direct).toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );

  test(
    "passe toujours par la version traduite du refus du fournisseur du modèle",
    () => {
      const direct = files(SOURCE).filter(
        (path) =>
          !path.endsWith(join("lib", "i18n", "server-words.ts")) &&
          DIRECT_PROVIDER_REFUSAL.test(readFileSync(path, "utf8")),
      );
      expect(direct).toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );

  test(
    "lit le catalogue des codes d'erreur par sa version traduite",
    () => {
      const direct = files(SOURCE).filter(
        (path) =>
          !path.endsWith(join("lib", "i18n", "person-messages.ts")) &&
          DIRECT_PERSON_MESSAGES.test(readFileSync(path, "utf8")),
      );
      expect(direct).toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );

  test(
    "lit les mots du registre d'audit par leur version traduite",
    () => {
      const direct = files(SOURCE).filter(
        (path) =>
          !path.endsWith(join("lib", "i18n", "audit-words.ts")) &&
          DIRECT_AUDIT_WORDS.test(readFileSync(path, "utf8")),
      );
      expect(direct).toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );

  test("le motif reconnaît bien un import direct", () => {
    // Escouade (#189) : les mots du registre d'audit.
    expect(
      DIRECT_AUDIT_WORDS.test(
        'import {\n  appToolsWords,\n  auditEventWords,\n} from "@openbot/shared/audit-words";',
      ),
    ).toBe(true);
    expect(
      DIRECT_AUDIT_WORDS.test(
        'import { auditEventWords } from "@/lib/i18n/audit-words";',
      ),
    ).toBe(false);
    // Les mots français seuls ne sont pas un import de la version anglaise.
    expect(
      DIRECT_AUDIT_WORDS.test(
        'import { AUDIT_EVENT_WORDS_FR } from "@openbot/shared/audit-words-fr";',
      ),
    ).toBe(false);
    expect(
      DIRECT_PERSON_MESSAGES.test(
        'import { readPersonMessage } from "@openbot/shared/person-messages";',
      ),
    ).toBe(true);
    expect(
      DIRECT_PROVIDER_REFUSAL.test(
        'import { providerRefusalForPerson as refusalIn } from "@openbot/shared/provider-refusal";',
      ),
    ).toBe(true);
    expect(
      DIRECT_PROVIDER_REFUSAL.test(
        'import { providerRefusalForPerson } from "@/lib/i18n/server-words";',
      ),
    ).toBe(false);
    expect(
      DIRECT_INVALID_CALL.test(
        'import {\n  invalidToolCall,\n  invalidToolCallForPerson,\n} from "@openbot/shared/invalid-tool-call";',
      ),
    ).toBe(true);
    expect(
      DIRECT_INVALID_CALL.test(
        'import { invalidToolCallForPerson } from "@/lib/i18n/server-words";',
      ),
    ).toBe(false);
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
    expect(
      DIRECT_TOOL_WORDS.test(
        'import {\n  answersTheModel,\n  readToolName,\n} from "@openbot/shared/tool-name";',
      ),
    ).toBe(true);
    // Escouade (#115) : `appToolName` aussi, qui dit les recherches.
    expect(
      DIRECT_TOOL_WORDS.test(
        'import { appToolName } from "@openbot/shared/tool-name";',
      ),
    ).toBe(true);
    // Escouade (#255) : ce qu'une validation demande, titre d'une carte et ligne de « Vous attendent ».
    expect(
      DIRECT_TOOL_WORDS.test(
        'import { approvalPhrase } from "@openbot/shared/tool-name";',
      ),
    ).toBe(true);
    expect(
      DIRECT_TOOL_WORDS.test(
        'import { approvalDetails, approvalWords } from "@openbot/shared/tool-name";',
      ),
    ).toBe(true);
    // Escouade (#470) : les lignes de détail d'une carte et le titre d'une règle.
    expect(
      DIRECT_TOOL_WORDS.test(
        'import { approvalDetails } from "@openbot/shared/tool-name";',
      ),
    ).toBe(true);
    expect(
      DIRECT_TOOL_WORDS.test(
        'import { connectorName, ruleTitle } from "@openbot/shared/tool-name";',
      ),
    ).toBe(true);
    // Escouade (#493) : un fichier et son dossier, dans la conversation et le registre.
    expect(
      DIRECT_TOOL_WORDS.test(
        'import { connectorName, humanise, inFolder } from "@openbot/shared/tool-name";',
      ),
    ).toBe(true);
    expect(
      DIRECT_TOOL_WORDS.test(
        'import { inFolder, ownToolSubject } from "@openbot/shared/tool-name";',
      ),
    ).toBe(true);
    expect(
      DIRECT_TOOL_WORDS.test(
        'import { connectorName } from "@openbot/shared/tool-name";',
      ),
    ).toBe(false);
    expect(
      DIRECT_TOOL_WORDS.test(
        'import { answersTheModel, humanise } from "@openbot/shared/tool-name";',
      ),
    ).toBe(false);
    expect(
      DIRECT_TOOL_WORDS.test(
        'import { readToolName } from "@/lib/i18n/tool-words";',
      ),
    ).toBe(false);
  });
});

describe("le code du serveur et de shared", () => {
  test(
    "dit toujours dans quelle langue il rend l'issue d'une étape à une personne",
    () => {
      const sansLangue = [
        ...files(join(ROOT, "server", "src")),
        ...files(join(ROOT, "shared")),
      ].filter(
        (path) =>
          // La définition, qui prend la langue en second paramètre.
          !path.endsWith(join("shared", "approval-outcomes.ts")) &&
          WITHOUT_LANGUAGE.test(readFileSync(path, "utf8")),
      );
      expect(sansLangue).toEqual([]);
    },
    SCAN_TIMEOUT_MS,
  );

  test("le motif reconnaît un appel sans langue, et pas un appel qui la donne", () => {
    expect(WITHOUT_LANGUAGE.test("reason: outcomeForPerson(row.reason),")).toBe(
      true,
    );
    expect(WITHOUT_LANGUAGE.test("outcomeForPerson(text.trim())")).toBe(true);
    expect(
      WITHOUT_LANGUAGE.test("outcomeForPerson(row.reason, language),"),
    ).toBe(false);
    expect(WITHOUT_LANGUAGE.test('outcomeForPerson(text.trim(), "fr")')).toBe(
      false,
    );
  });
});

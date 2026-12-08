// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#485, suite de #232) : aucun envoi reconnu ne s'autorise sans que sa carte en montre tous
 * les destinataires et tout le contenu. La carte d'un envoi reconnu montre ses textes en entier
 * (#232, point 2), mais au plus vingt éléments par liste ou champs, et quatre niveaux
 * d'imbrication. Un envoi qu'elle ne montrerait pas tel quel est refusé avant elle (`CUT_ON_CARD`),
 * par application connectée (`tasks-connected-apps.integration.test.ts`) comme par l'ordinateur des
 * collègues IA (`ordinateur-envoi-secret.test.ts`). Ce qui est jugé, c'est ce qui partirait, sans
 * l'argument du compte, que le serveur retire, ni l'étiquette de version, qu'il ajoute
 * (`brokered-multiple-accounts.integration.test.ts`).
 *
 * Les limites sont écrites une fois (`shared/approval-card-limits.ts`) : la carte coupe là, et le
 * refus dit ces nombres-là. Les tests les écrivent en toutes lettres (20, 21, 4, 5) : une limite
 * changée d'un côté seulement, ou changée à la source sans que ces tests suivent, les fait échouer.
 */
import { describe, expect, test } from "bun:test";
import {
  APPROVAL_CARD_DEPTH,
  APPROVAL_CARD_ENTRIES,
} from "@openbot/shared/approval-card-limits";
import { outcomeForPerson } from "@openbot/shared/approval-outcomes";
import { CUT_ON_CARD, notShownWholeRefusal } from "../src/approvals/always-ask";
import {
  approvalPreview,
  shownWholeOnSendCard,
  WHOLE_TEXT_LIMITS,
} from "../src/approvals/types";
import type { AuditEvent } from "../src/audit";
import { recordedOf } from "../src/what-if";

const adresses = (combien: number) =>
  Array.from({ length: combien }, (_, i) => `personne${i + 1}@example.org`);

/** Une valeur sous `niveaux` objets imbriqués : `{ n1: { n2: … "fond" } }`. */
function imbrique(niveaux: number): Record<string, unknown> {
  let valeur: unknown = "fond";
  for (let i = niveaux; i >= 1; i--) valeur = { [`n${i}`]: valeur };
  return valeur as Record<string, unknown>;
}

describe("la carte d'un envoi reconnu montre-t-elle tout ?", () => {
  test("vingt destinataires s'y montrent tous ; le vingt et unième n'y figurerait pas", () => {
    const vingt = { to: adresses(20), subject: "Réunion", body: "Bonjour." };
    expect(shownWholeOnSendCard(vingt)).toBe(true);
    expect(approvalPreview(vingt, 0, WHOLE_TEXT_LIMITS)).toEqual(vingt);

    const vingtEtUn = { ...vingt, to: adresses(21) };
    expect(shownWholeOnSendCard(vingtEtUn)).toBe(false);
    // Ce que la carte en montrerait : les vingt premiers, sans le dernier.
    const montre = approvalPreview(vingtEtUn, 0, WHOLE_TEXT_LIMITS) as {
      to: string[];
    };
    expect(montre.to).toHaveLength(20);
    expect(montre.to).not.toContain("personne21@example.org");
  });

  test("vingt champs s'y montrent tous ; un vingt et unième n'y figurerait pas", () => {
    const champs = (combien: number) =>
      Object.fromEntries(
        Array.from({ length: combien }, (_, i) => [`champ${i + 1}`, "x"]),
      );
    expect(shownWholeOnSendCard(champs(20))).toBe(true);
    expect(shownWholeOnSendCard(champs(21))).toBe(false);
  });

  /*
   * Revue de la PR 748, point 5 : le serveur ajoute l'étiquette de version d'une action Composio
   * (`__version`) après les arguments du modèle. Elle n'arrive à aucun destinataire, et ne compte pas
   * parmi les vingt champs. Là où elle passerait avant un champ du modèle, ce champ manquerait à la
   * carte : l'envoi reste refusé.
   */
  test("l'étiquette de version que le serveur ajoute ne compte pas parmi les champs, sans en cacher aucun", () => {
    const champs = (combien: number) =>
      Object.fromEntries(
        Array.from({ length: combien }, (_, i) => [`champ${i + 1}`, "x"]),
      );
    const version = { __version: "20260903_00" };
    expect(shownWholeOnSendCard({ ...champs(20), ...version })).toBe(false);
    expect(
      shownWholeOnSendCard({ ...champs(20), ...version }, "__version"),
    ).toBe(true);
    expect(
      shownWholeOnSendCard({ ...champs(3), ...version }, "__version"),
    ).toBe(true);
    expect(
      shownWholeOnSendCard({ ...champs(21), ...version }, "__version"),
    ).toBe(false);
    // Placée avant les champs du modèle, elle pousserait le vingtième hors de la carte.
    expect(
      shownWholeOnSendCard({ ...version, ...champs(20) }, "__version"),
    ).toBe(false);
    // Ce nom ne dispense que ce champ-là : un 21e destinataire reste refusé.
    expect(shownWholeOnSendCard({ to: adresses(21) }, "__version")).toBe(false);
  });

  test("quatre niveaux d'imbrication s'y montrent ; un cinquième y deviendrait « … »", () => {
    expect(shownWholeOnSendCard(imbrique(4))).toBe(true);
    expect(shownWholeOnSendCard(imbrique(5))).toBe(false);
    // Une liste compte comme un niveau : une mise en forme riche de Slack ou de Notion.
    const riche = {
      channel: "C1",
      blocks: [{ elements: [{ elements: [{ text: "Bonjour" }] }] }],
    };
    expect(shownWholeOnSendCard(riche)).toBe(false);
    expect(
      shownWholeOnSendCard({
        channel: "C1",
        blocks: [{ text: { type: "mrkdwn", text: "Bonjour" } }],
      }),
    ).toBe(true);
  });

  test("un texte long s'y montre en entier : il n'est pas refusé pour sa longueur", () => {
    const long = {
      text: `${"Les effectifs passent de 40 à 32. ".repeat(200)}Fin.`,
    };
    expect(long.text.length).toBeGreaterThan(2000);
    expect(shownWholeOnSendCard(long)).toBe(true);
  });

  test("les limites sont celles de la source unique, et la carte les applique", () => {
    expect(APPROVAL_CARD_ENTRIES).toBe(20);
    expect(APPROVAL_CARD_DEPTH).toBe(4);
    expect(shownWholeOnSendCard({ to: adresses(APPROVAL_CARD_ENTRIES) })).toBe(
      true,
    );
    expect(
      shownWholeOnSendCard({ to: adresses(APPROVAL_CARD_ENTRIES + 1) }),
    ).toBe(false);
    expect(shownWholeOnSendCard(imbrique(APPROVAL_CARD_DEPTH))).toBe(true);
    expect(shownWholeOnSendCard(imbrique(APPROVAL_CARD_DEPTH + 1))).toBe(false);
  });
});

describe("le refus d'un envoi que la carte ne montrerait pas en entier", () => {
  test("il dit au collègue IA pourquoi, avec les limites de la carte, et quoi faire", () => {
    expect(CUT_ON_CARD).toStartWith("Refused before asking the person");
    expect(CUT_ON_CARD).toContain(
      "The card shows at most 20 entries in a list (such as 20 recipients), at most 20 fields and at most 4 levels of nesting",
    );
    expect(CUT_ON_CARD).toContain("Nothing was sent and no card was shown.");
    expect(CUT_ON_CARD).toContain("Tell the person why.");
    expect(CUT_ON_CARD).toContain("send it themselves");
    expect(CUT_ON_CARD).toContain("smaller parts that each fit on the card");
  });

  test("la personne lit le même refus dans ses mots, avec les mêmes limites", () => {
    expect(outcomeForPerson(CUT_ON_CARD, "fr")).toBe(
      "Refusé sans carte de validation : l'envoi avait trop d'éléments, ou une mise en forme trop riche, pour qu'elle le montre en entier. Elle en montre au plus 20 à la suite, 20 destinataires par exemple. Rien n'a été envoyé. Envoyez-le vous-même, ou demandez au collègue IA de l'envoyer en plusieurs fois.",
    );
    expect(outcomeForPerson(CUT_ON_CARD)).toBe(
      "Refused without an approval card: it had too many items, or too much formatting, for the card to show all of it. The card shows at most 20 in a row, 20 recipients for example. Nothing was sent. Send it yourself, or ask the Bot to send it in several parts.",
    );
  });

  test("le refus d'un appel toujours soumis dit les mêmes limites, lues à la même source", () => {
    const refus = notShownWholeRefusal(
      {
        shownWholeWhen: { create_event: "attendees" },
      } as unknown as Parameters<typeof notShownWholeRefusal>[0],
      "create_event",
      { attendees: adresses(21) },
    );
    expect(refus).toContain(
      "at most 20 fields, at most 20 entries in a list and at most 4 levels of nesting",
    );
  });

  test("« Ce qui se passerait » lit ce refus, pour une application connectée comme pour l'ordinateur", () => {
    for (const eventType of ["mcp.call_rejected", "computer.action_refused"])
      expect(
        recordedOf({
          eventType,
          payload: {
            refusal: "cut_on_card",
            decision: { allowed: true, carriedOut: false },
          },
        } as unknown as AuditEvent),
      ).toEqual({
        outcome: "refused",
        layer: null,
        summary:
          "What it would have sent had more entries or more nesting than its approval card shows.",
      });
  });
});

// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import {
  connectAppRefusal,
  readConnectPrompt,
} from "@openbot/shared/connect-prompt";
import { ApprovalRefusedError } from "../src/approvals/types";
import { ADRESSE_RETIREE, messageDuReseau } from "../src/plugins/markdown-link";
import {
  failureForTheTrail,
  PluginInvariantError,
  PluginRefusedError,
} from "../src/plugins/plugin-store/model";
import {
  CONNEXION_COUPEE,
  CONNEXION_COUPEE_LUE,
  HOTE_DU_FOURNISSEUR,
  HOTE_INTROUVABLE,
  MESSAGE_PIEGE,
  MESSAGE_PIEGE_LU,
  MESSAGES_A_ADRESSE,
  MORCEAUX_D_ADRESSE_RESEAU,
  piegeAvecAdresse,
} from "./support/erreurs-reseau";
import { lectureDe, liensDe, NOEUDS_INTERDITS } from "./support/liens-markdown";

/*
 * Escouade (#460, point 1) : ce que la ligne `mcp.call_failed` garde d'un appel qui a levé
 * (`failure`, `recordCallFailed` de `calls.ts`, par `failureForTheTrail`).
 *
 * Avant : le message brut, borné à 400 caractères et bien formé (`sentenceForTheTrail`), mais sur
 * plusieurs lignes, son Markdown lu, et avec son adresse. Le modèle en lisait la version propre
 * depuis #412 ; le registre, en ajout seul et exporté, restait le seul endroit où l'adresse
 * survivait. Désormais : la règle du détail d'une erreur (PR 377), une ligne, 300 caractères,
 * échappé, et l'adresse retirée avec ce qui la suit, la cause qui la précède gardée.
 */

/** Ce que chacun des messages à adresse devient au registre : sa cause, sans l'adresse. */
const GARDES_AU_REGISTRE = [
  `Unable to connect to ${ADRESSE_RETIREE}`,
  `fetch failed: ${ADRESSE_RETIREE}`,
  `proxy refused ${ADRESSE_RETIREE}`,
  `proxy refused ${ADRESSE_RETIREE}`,
  `redirected to ${ADRESSE_RETIREE}`,
  `see ${ADRESSE_RETIREE}`,
  `Open ${ADRESSE_RETIREE}`,
  `Unable to connect to ${ADRESSE_RETIREE}`,
  `Unable to connect to ${ADRESSE_RETIREE}`,
  // #476 : sans schéma, encodée, en IPv4 avec son port.
  `fetch failed: ${ADRESSE_RETIREE}`,
  `invalid redirect_uri ${ADRESSE_RETIREE}`,
  `Unable to connect to ${ADRESSE_RETIREE}`,
];

/**
 * Ce que Google répond quand l'API Drive n'est pas activée : la cause, puis l'adresse de la console au
 * milieu de la phrase (la forme du guide de Google Drive, étape 1).
 */
const API_NON_ACTIVEE =
  "Google Drive API has not been used in project 123456789 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/drive.googleapis.com/overview?project=123456789 then retry. If you enabled this API recently, wait a few minutes for the action to propagate to our systems and retry.";

const sansAdresse = (texte: string) => {
  for (const morceau of [...MORCEAUX_D_ADRESSE_RESEAU, HOTE_DU_FOURNISSEUR])
    expect(texte).not.toContain(morceau);
};

describe("le registre d'un appel qui lève : la règle du détail d'une erreur, la cause gardée (#460, point 1)", () => {
  test("le piège est armé : chaque message porte une adresse, le message piégé des fins de ligne, du Markdown, et passe 300 unités", () => {
    expect(MESSAGES_A_ADRESSE.length).toBe(GARDES_AU_REGISTRE.length);
    for (const message of MESSAGES_A_ADRESSE)
      expect(
        MORCEAUX_D_ADRESSE_RESEAU.some((morceau) => message.includes(morceau)),
      ).toBe(true);
    expect(MESSAGE_PIEGE).toContain("\r\n");
    expect(MESSAGE_PIEGE.length).toBeGreaterThan(300);
    expect(liensDe(MESSAGE_PIEGE).length).toBeGreaterThan(0);
    // Le modèle, lui, n'en lit rien : la règle de la PR 377 ne change pas pour lui.
    for (const message of MESSAGES_A_ADRESSE)
      expect(messageDuReseau(message)).toBe("");
  });

  test("le message piégé : sur une ligne, borné entre deux caractères, son Markdown échappé", () => {
    const garde = failureForTheTrail(new Error(MESSAGE_PIEGE));
    expect(garde).toBe(MESSAGE_PIEGE_LU);
    expect(garde.isWellFormed()).toBe(true);
    expect(garde).not.toContain("\n");
    expect(liensDe(garde)).toEqual([]);
    expect(
      NOEUDS_INTERDITS.filter((type) => lectureDe(garde).types.has(type)),
    ).toEqual([]);
  });

  test("un message qui porte une adresse : la cause reste, l'adresse et ce qui la suit partent", () => {
    MESSAGES_A_ADRESSE.forEach((message, rang) => {
      const garde = failureForTheTrail(new TypeError(message));
      expect(garde).toBe(GARDES_AU_REGISTRE[rang]);
      sansAdresse(garde);
    });
    // La phrase de Google : la cause, et non plus la phrase entière ni rien du tout.
    expect(failureForTheTrail(new Error(API_NON_ACTIVEE))).toBe(
      `Google Drive API has not been used in project 123456789 before or it is disabled. Enable it by visiting ${ADRESSE_RETIREE}`,
    );
  });

  test("ce qui suit l'adresse part avec elle : une signature passée à la ligne ne reste pas", () => {
    const garde = failureForTheTrail(
      new Error(
        `Upload failed: https://${HOTE_DU_FOURNISSEUR}/bucket/item?X-Amz-Signature=\r\nsignature-de-l-adresse then retry`,
      ),
    );
    expect(garde).toBe(`Upload failed: ${ADRESSE_RETIREE}`);
    sansAdresse(garde);
  });

  test("une adresse après la 300e unité : le début coupé, puis la marque, et rien de l'adresse", () => {
    const garde = failureForTheTrail(
      new Error(
        piegeAvecAdresse(
          `https://${HOTE_DU_FOURNISSEUR}/f?X-Amz-Signature=signature-de-l-adresse`,
        ),
      ),
    );
    expect(garde).toBe(`${MESSAGE_PIEGE_LU} ${ADRESSE_RETIREE}`);
    sansAdresse(garde);
  });

  test("un message sans adresse reste, un nom d'hôte seul compris ; une levée qui n'est pas une Error aussi", () => {
    expect(failureForTheTrail(new TypeError(CONNEXION_COUPEE))).toBe(
      CONNEXION_COUPEE_LUE,
    );
    expect(failureForTheTrail(new TypeError(HOTE_INTROUVABLE))).toBe(
      HOTE_INTROUVABLE,
    );
    expect(failureForTheTrail("refused\r\n[x](y)")).toBe("refused \\[x\\](y)");
    expect(failureForTheTrail(new Error(" \r\n "))).toBe(
      "the tool raised an error with no message",
    );
  });

  test("un refus et une faute du déploiement gardent leur phrase d'Escouade, la marque d'une application à connecter comprise", () => {
    // La carte « Non connecté » d'Admin → Audit se lit dans cette marque : échappée, elle disparaîtrait.
    const aConnecter = connectAppRefusal({
      serverId: "gmail",
      title: "Gmail [perso]",
      message: "Connect Gmail [perso] to use it.",
    });
    const garde = failureForTheTrail(new PluginRefusedError(aConnecter, null));
    expect(garde).toBe(aConnecter);
    expect(readConnectPrompt(garde)).toMatchObject({
      serverId: "gmail",
      title: "Gmail [perso]",
    });
    expect(
      failureForTheTrail(new ApprovalRefusedError("Denied: [x]\r\nnext")),
    ).toBe("Denied: [x]\r\nnext");
    expect(
      failureForTheTrail(new PluginInvariantError("Row [a] and row [b]")),
    ).toBe("Row [a] and row [b]");
  });
});

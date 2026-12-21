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
  reportedFailureForTheTrail,
  thirdPartySentenceForAPerson,
  thirdPartySentenceForTheTrail,
} from "../src/plugins/plugin-store/model";
import type { TransportKind } from "../src/plugins/transport";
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
  // #514 : un nom sans point avec son port, IPv6, un chemin encodé.
  `Unable to connect to ${ADRESSE_RETIREE}`,
  `Unable to connect to ${ADRESSE_RETIREE}`,
  `fetch failed: ${ADRESSE_RETIREE}`,
  // #558 : un VT ou un FF entre l'hôte et son port ou son chemin. Ils ne coupent pas le morceau :
  // l'hôte part avec l'adresse.
  `Unable to connect to ${ADRESSE_RETIREE}`,
  `fetch failed: ${ADRESSE_RETIREE}`,
  // #1002 : à la fin de ligne, le mot d'avant reste, l'hôte ou le morceau d'hôte qui ne porte pas
  // d'adresse seul. Un VT ne coupe pas le morceau : l'hôte part avec l'adresse.
  `fetch failed: minio ${ADRESSE_RETIREE}`,
  `fetch failed: 10.0.0.5 ${ADRESSE_RETIREE}`,
  `fetch failed: 10.0.0.5 ${ADRESSE_RETIREE}`,
  `fetch failed: 10.0.0.5 ${ADRESSE_RETIREE}`,
  `fetch failed: idp ${ADRESSE_RETIREE}`,
  `fetch failed: 10.0. ${ADRESSE_RETIREE}`,
  `Unable to connect to ${ADRESSE_RETIREE}`,
  `fetch failed: ${ADRESSE_RETIREE}`,
  // #1031 : le point final ne fait pas sortir l'adresse. À la fin de ligne, le mot d'avant reste,
  // avec son point s'il le porte.
  `fetch failed: ${ADRESSE_RETIREE}`,
  `Unable to connect to ${ADRESSE_RETIREE}`,
  `fetch failed: ${ADRESSE_RETIREE}`,
  `fetch failed: 10.0.0.5. ${ADRESSE_RETIREE}`,
  `fetch failed: 10.0.0.5 ${ADRESSE_RETIREE}`,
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

/*
 * Escouade (#472) : ce que la ligne `mcp.call_failed` garde d'un échec qu'un outil rapporte
 * (`isError`, par `reportedFailureForTheTrail`), et la ligne `mcp.connection_verified` d'une
 * vérification Composio qui n'aboutit pas (`unreachable`, par `thirdPartySentenceForTheTrail`).
 *
 * Avant : le texte borné à 400 caractères et bien formé (`sentenceForTheTrail`), quel que soit le
 * transport, adresse comprise. Désormais, le texte d'un tiers suit la règle d'une levée (#460) ;
 * celui d'un connecteur d'Escouade, qui a passé la règle à la source, garde l'ancienne borne.
 */

/**
 * Chaque transport, et qui écrit le texte d'un échec qu'il rapporte. Un `Record` : un transport
 * ajouté ne compile pas ici tant que le test ne dit pas de quel côté il est.
 */
const QUI_ECRIT: Record<TransportKind, "tiers" | "escouade"> = {
  mcp: "tiers",
  composio: "tiers",
  arcade: "tiers",
  "google-drive-rest": "escouade",
  "microsoft-graph": "escouade",
  "lasuite-docs": "escouade",
  "lasuite-drive": "escouade",
  grist: "escouade",
  "builtin-routines": "escouade",
  searxng: "escouade",
  messagerie: "escouade",
  "albert-collections": "escouade",
  caldav: "escouade",
  "donnees-ouvertes": "escouade",
  legifrance: "escouade",
};
const TRANSPORTS = Object.keys(QUI_ECRIT) as TransportKind[];
const DES_TIERS = TRANSPORTS.filter((kind) => QUI_ECRIT[kind] === "tiers");
const D_ESCOUADE = TRANSPORTS.filter((kind) => QUI_ECRIT[kind] === "escouade");

describe("le registre d'un échec qu'un outil rapporte : la règle pour le texte d'un tiers, pas deux fois pour celui d'Escouade (#472)", () => {
  test("le texte d'un serveur MCP distant, de Composio, d'Arcade : la règle d'une levée, la cause gardée", () => {
    expect(DES_TIERS).toEqual(["mcp", "composio", "arcade"]);
    for (const transport of DES_TIERS) {
      expect(reportedFailureForTheTrail(MESSAGE_PIEGE, transport)).toBe(
        MESSAGE_PIEGE_LU,
      );
      MESSAGES_A_ADRESSE.forEach((message, rang) => {
        const garde = reportedFailureForTheTrail(message, transport);
        expect(garde).toBe(GARDES_AU_REGISTRE[rang]);
        sansAdresse(garde);
      });
      expect(reportedFailureForTheTrail(API_NON_ACTIVEE, transport)).toBe(
        `Google Drive API has not been used in project 123456789 before or it is disabled. Enable it by visiting ${ADRESSE_RETIREE}`,
      );
      const apres300 = reportedFailureForTheTrail(
        piegeAvecAdresse(
          `https://${HOTE_DU_FOURNISSEUR}/f?X-Amz-Signature=signature-de-l-adresse`,
        ),
        transport,
      );
      expect(apres300).toBe(`${MESSAGE_PIEGE_LU} ${ADRESSE_RETIREE}`);
      sansAdresse(apres300);
    }
  });

  test("le texte d'un connecteur d'Escouade n'est pas échappé une seconde fois : borné à 400 et bien formé, comme avant", () => {
    // Ce que Grist et Microsoft 365 rendent depuis #472 : leur détail déjà passé par la règle.
    const dejaEchappe =
      'Grist a refusé la requête (400) : Invalid column "\\[Nom\\]". Rien n\'a été lu.';
    // Une phrase plus longue que 300, un emoji à cheval sur la 400e unité, une demi-paire isolée.
    const debut = "Routine refused:\uD800 ";
    const longue = `${debut}${"é".repeat(399 - debut.length)}😀 et la suite`;
    expect(longue.charCodeAt(399)).toBe(0xd83d);
    for (const transport of D_ESCOUADE) {
      expect(reportedFailureForTheTrail(dejaEchappe, transport)).toBe(
        dejaEchappe,
      );
      const gardee = reportedFailureForTheTrail(longue, transport);
      expect(gardee).toBe(longue.slice(0, 399).replace("\uD800", "\uFFFD"));
      expect(gardee.isWellFormed()).toBe(true);
    }
  });

  /*
   * Revue de la PR 492 : le repli de `calls.ts` (`|| "the tool reported an error"`) s'était perdu
   * en route, et Admin → Audit montrait une ligne vide. Puis (seconde revue) : une ligne non vide
   * qui ne montre rien, faite d'invisibles que la règle garde (U+00AD, ZWNJ, ZWJ) ou, pour un
   * connecteur d'Escouade, de blancs.
   */
  test("un échec rapporté dont la ligne ne montrerait rien s'écrit « the tool reported an error », quel que soit le transport", () => {
    const RIEN_A_LIRE = [
      "",
      "  ",
      " \r\n\t ",
      "\u200B",
      "\u2028\u200B\uFEFF",
      "\u2060",
      // Ceux que `cleanText` garde, et la règle aussi.
      "\u00AD",
      "\u200C",
      "\u200D",
      "\u00AD \u200D\u200C ",
    ];
    for (const transport of TRANSPORTS)
      for (const rien of RIEN_A_LIRE)
        expect(reportedFailureForTheTrail(rien, transport)).toBe(
          "the tool reported an error",
        );
    // Un texte qui a quelque chose à lire reste, ses invisibles compris.
    for (const transport of TRANSPORTS)
      expect(reportedFailureForTheTrail("Échec réel\u00AD", transport)).toBe(
        "Échec réel\u00AD",
      );
  });

  test("la phrase d'une vérification Composio : la même règle ; la phrase fixe d'Escouade reste entière", () => {
    expect(thirdPartySentenceForTheTrail(API_NON_ACTIVEE)).toBe(
      `Google Drive API has not been used in project 123456789 before or it is disabled. Enable it by visiting ${ADRESSE_RETIREE}`,
    );
    expect(thirdPartySentenceForTheTrail(MESSAGE_PIEGE)).toBe(MESSAGE_PIEGE_LU);
    // Celle d'un courtier qu'Escouade ne sait pas encore vérifier (`probeBrokeredConnection`).
    const fixe =
      "Escouade can't check this kind of connection yet. Nothing was asked about it, so nothing is recorded about it.";
    expect(thirdPartySentenceForTheTrail(fixe)).toBe(fixe);
  });
});

/*
 * Escouade (#519, point 4) : la phrase de Composio dans le refus d'une vérification, telle que la
 * personne la lit, en texte. La règle du registre, sans l'échappement Markdown.
 */
describe("la phrase d'un tiers lue par une personne, en texte (#519, point 4)", () => {
  test("rien n'est échappé : chaque caractère revient tel quel, barres obliques comprises", () => {
    const phrase =
      "Key [prod] refused: `x` <y> &z \\w \\[déjà\\] *g* _h_ #i > j | k ~ l";
    expect(thirdPartySentenceForAPerson(phrase)).toBe(phrase);
    // Le registre, lui, l'échappe.
    expect(thirdPartySentenceForTheTrail(phrase)).not.toBe(phrase);
  });

  test("la règle du registre : une ligne, la cause gardée, l'adresse et ce qui la suit retirés", () => {
    expect(thirdPartySentenceForAPerson(API_NON_ACTIVEE)).toBe(
      `Google Drive API has not been used in project 123456789 before or it is disabled. Enable it by visiting ${ADRESSE_RETIREE}`,
    );
    MESSAGES_A_ADRESSE.forEach((message, rang) => {
      const lue = thirdPartySentenceForAPerson(message);
      expect(lue).toBe(GARDES_AU_REGISTRE[rang]);
      sansAdresse(lue);
    });
    expect(thirdPartySentenceForAPerson("Bad key:\r\n[voir](piege)")).toBe(
      "Bad key: [voir](piege)",
    );
  });

  test("bornée à 300 unités, coupée entre deux caractères", () => {
    const longue = `${"é".repeat(299)}😀 et la suite`;
    expect(thirdPartySentenceForAPerson(longue)).toBe("é".repeat(299));
  });
});

/*
 * Escouade (#519, point 6) : deux sortes de caractères ne sont ni des blancs ni des ignorables, et
 * ne montrent pourtant rien dans Admin → Audit : le motif braille vide (U+2800), et un caractère de
 * contrôle resté dans le texte d'un connecteur d'Escouade.
 */
describe("un échec rapporté fait de caractères qui ne montrent rien (#519, point 6)", () => {
  test("U+2800 donne le repli, quel que soit le transport", () => {
    for (const transport of TRANSPORTS)
      for (const rien of [
        "\u2800",
        "\u2800\u2800 \u2800",
        "\u2800 \u200B\u00AD\n",
      ])
        expect(reportedFailureForTheTrail(rien, transport)).toBe(
          "the tool reported an error",
        );
  });

  test("des caractères de contrôle seuls : le repli pour Escouade ; chez un tiers, ils sont déjà U+FFFD, qui se voit", () => {
    for (const transport of D_ESCOUADE)
      for (const rien of [
        "\u0007",
        "\u0000",
        "\u001B\u007F",
        "\u0085\u009F",
        "\u2800\u0007 \u200B\u00AD",
      ])
        expect(reportedFailureForTheTrail(rien, transport)).toBe(
          "the tool reported an error",
        );
    for (const transport of DES_TIERS)
      expect(reportedFailureForTheTrail("\u0007", transport)).toBe("\uFFFD");
  });

  test("un texte qui a quelque chose à lire reste ; le contrôle d'un tiers y est déjà U+FFFD", () => {
    for (const transport of D_ESCOUADE)
      expect(reportedFailureForTheTrail("Échec\u0007 \u2800", transport)).toBe(
        "Échec\u0007 \u2800",
      );
    for (const transport of DES_TIERS)
      expect(reportedFailureForTheTrail("Échec\u0007 \u2800", transport)).toBe(
        "Échec\uFFFD \u2800",
      );
  });
});

// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { loadConfig, modelAllowlistFromEnvironment } from "../src/config";
import { testEnvironment } from "./support/environment";

/* #29 : la liste blanche des modèles posée par la configuration. */
describe("MODEL_ALLOWLIST", () => {
  test("absente ou vide : rien n'est fixé, l'écran d'administration décide", () => {
    expect(modelAllowlistFromEnvironment({})).toEqual({});
    expect(modelAllowlistFromEnvironment({ MODEL_ALLOWLIST: "" })).toEqual({});
    expect(modelAllowlistFromEnvironment({ MODEL_ALLOWLIST: " , " })).toEqual(
      {},
    );
    expect(loadConfig(testEnvironment()).modelAllowlist).toBeUndefined();
  });

  test("lue comme la liste de l'écran, sans espaces ni doublons", () => {
    expect(
      modelAllowlistFromEnvironment({
        MODEL_ALLOWLIST:
          " openai/gpt-4.1 ,openrouter/mistralai/mistral-large, openai/gpt-4.1",
      }),
    ).toEqual({
      modelAllowlist: ["openai/gpt-4.1", "openrouter/mistralai/mistral-large"],
    });
    expect(
      loadConfig(testEnvironment({ MODEL_ALLOWLIST: "openai/gpt-4.1" }))
        .modelAllowlist,
    ).toEqual(["openai/gpt-4.1"]);
  });

  /*
   * #308 : un collègue IA distant dont la réponse dit `gpt-4o` ne s'autorisait par aucune entrée,
   * puisqu'une entrée devait porter un `/`. Le nom s'écrit maintenant tel que la réponse le donne,
   * et ne correspond qu'à lui (`server/tests/enterprise-controls.integration.test.ts`).
   */
  test("un nom sans fournisseur est gardé tel quel, pour un collègue IA distant", () => {
    expect(
      modelAllowlistFromEnvironment({
        MODEL_ALLOWLIST: "openai/gpt-4.1, gpt-4o ,gpt-4o",
      }),
    ).toEqual({ modelAllowlist: ["openai/gpt-4.1", "gpt-4o"] });
    expect(
      loadConfig(testEnvironment({ MODEL_ALLOWLIST: "gpt-4o" })).modelAllowlist,
    ).toEqual(["gpt-4o"]);
  });

  test("une entrée qui n'est pas un nom de modèle refuse le démarrage", () => {
    // Revue de la PR 320 : `openai/mistralai/` et `openai//` finissent par `/` et démarraient.
    for (const entry of [
      "/gpt-4.1",
      "openai/",
      "openai/mistralai/",
      "openai//",
      "openai/gpt 4.1",
      "gpt 4.1",
    ]) {
      expect(() =>
        modelAllowlistFromEnvironment({
          MODEL_ALLOWLIST: `openai/gpt-4.1,${entry}`,
        }),
      ).toThrow(/MODEL_ALLOWLIST lists .* which is not a model name/);
    }
  });
});

/*
 * #54 : un collègue IA distant choisit son modèle, que la porte ne lit qu'à la fin de son flux
 * (`governRun`, `src/admin/gate.ts`), et seulement pour un tour lancé depuis le navigateur. Le guide
 * promettait qu'un modèle hors liste n'est « ni proposé ni exécuté ». Arbitrage du pilote (option A) :
 * le dire, plutôt que refuser d'office un collègue IA distant tant que la liste est activée.
 */
describe("le guide des administrateurs et le collègue IA distant", () => {
  const guide = async () =>
    (
      await Bun.file(
        resolve(import.meta.dir, "..", "..", "docs/guide/administrateurs.md"),
      ).text()
    ).replace(/\s+/g, " ");
  const section = (texte: string, titre: string) => {
    const debut = texte.indexOf(`### ${titre}`);
    expect(debut).toBeGreaterThanOrEqual(0);
    const fin = texte.indexOf(" ### ", debut + 4);
    return texte.slice(debut, fin < 0 ? undefined : fin);
  };

  test("la liste fixée ne promet pas qu'un modèle hors liste n'est jamais exécuté", async () => {
    const liste = section(
      await guide(),
      "Fixer la liste des modèles dans la configuration",
    );
    expect(liste).not.toContain("ni proposé ni exécuté");
    expect(liste).toContain(
      "Un modèle hors liste n'est pas proposé, et un collègue IA intégré qui l'utilise est refusé avant de s'exécuter.",
    );
    expect(liste).toContain(
      "Un collègue IA distant n'est pas arrêté par la liste",
    );
    expect(liste).toContain(
      "Son modèle n'est relevé qu'ensuite, et seulement pour un tour lancé depuis le navigateur",
    );
    expect(liste).toContain(
      "inscrit au registre (`model.refused`), la réponse déjà rendue",
    );
    expect(liste).toContain(
      "Personne ne lit le flux d'un collègue IA distant sans navigateur : son tour n'est pas comparé à la liste",
    );
  });

  /*
   * #308 : ce que la porte lit d'un flux, la comparaison exacte, le nom sans fournisseur, et le
   * point de suivi d'un distant inscrit au registre. Le guide disait « le premier modèle que ce flux
   * nomme », une entrée sans `/` refusée au démarrage, et le point de suivi « sans entrée au registre ».
   */
  test("la liste dit quel modèle d'un distant est lu, et qu'il se compare au nom exact", async () => {
    const liste = section(
      await guide(),
      "Fixer la liste des modèles dans la configuration",
    );
    expect(liste).not.toContain(
      "Une entrée sans `/` empêche le serveur de démarrer",
    );
    expect(liste).not.toContain("le premier modèle que ce flux nomme");
    expect(liste).not.toContain("sans entrée au registre");
    expect(liste).toContain(
      "Une entrée sans `/` est le nom d'un modèle tel que la réponse d'un collègue IA distant le donne",
    );
    expect(liste).toContain("(`model-allowlist-without-provider`)");
    expect(liste).toContain(
      "Un autre `\"model\"` du flux, comme l'argument d'un outil ou l'état du collègue IA, n'est pas lu.",
    );
    expect(liste).toContain(
      "La comparaison est exacte, et aucun fournisseur n'est deviné. Si la réponse dit `gpt-4o`, écrivez `gpt-4o` dans la liste : `openai/gpt-4o` ne l'autorise pas",
    );
    // #352 : chaque entrée de l'usage, et chaque modèle du flux, pas seulement le premier.
    expect(liste).not.toContain(
      "le premier modèle de réponse que ce flux donne",
    );
    expect(liste).toContain(
      "le champ `model` de chaque entrée de `usage` (événement `RUN_FINISHED` ou `RUN_ERROR`)",
    );
    expect(liste).toContain(
      "est compté hors liste dès que l'un d'eux n'y est pas, sous le premier de ceux-là",
    );
    // #352 : les harnais livrés déclarent leur modèle, et le guide dit sous quel nom.
    expect(liste).toContain(
      "Les deux harnais livrés avec Escouade, `agent-bot` et `agent-langgraph`, déclarent leur modèle dans l'usage de leur fin de tour",
    );
    // Revue de la PR 360 : la variable que l'exploitant règle avec le Compose livré, et une ligne entière.
    expect(liste).toContain(
      "Avec le `docker-compose.yml` livré, celui d'`agent-bot` se règle par `AGENT_BOT_MODEL` (`gpt-5.5` par défaut), et celui d'`agent-langgraph` par `BOT_MODEL`",
    );
    expect(liste).toContain(
      "Pour les autoriser, écrivez ce nom tel quel dans la liste, par exemple `MODEL_ALLOWLIST=openai/gpt-4.1,gpt-5.5`.",
    );
    expect(liste).toContain(
      "Le champ `provider` de l'usage n'est pas recollé au nom du modèle.",
    );
    // Revue de la PR 320 : seule une réponse admise compte ; un refus sans corps n'écrit rien.
    expect(liste).not.toContain("ou si la réponse n'a pas de corps");
    expect(liste).toContain(
      "ou si la réponse, admise par le serveur, n'a pas de corps, le tour est compté hors liste",
    );
    // #352 : un refus du runtime n'écrit rien, même avec un corps, même pour un intégré.
    expect(liste).toContain(
      "Une réponse que le serveur refuse (statut 400 ou plus), avec ou sans un corps qui dit pourquoi, n'a rien fait tourner : elle n'écrit rien, pour un collègue IA distant comme pour un collègue IA intégré.",
    );
    expect(liste).toContain(
      "La note de son entrée au registre dit que le flux a été coupé.",
    );
    // #308 : un flux coupé ou abandonné est relevé ; chaque tour sans navigateur laisse sa ligne.
    expect(liste).not.toContain("ne laissent pas encore de ligne");
    expect(liste).toContain(
      "coupé par une erreur du collègue IA, ou abandonné par le navigateur (page fermée, connexion perdue), il est compté sous le modèle qu'il a déjà donné, ou au modèle inconnu.",
    );
    expect(liste).toContain(
      "Un tour qui ne part pas du navigateur laisse lui aussi une ligne dans la section « Utilisation », et une seule : tâche programmée, Exécuter maintenant, responsabilité, point de suivi, conversation de groupe, messagerie, relais, sous-agent, reprise après une validation.",
    );
    expect(liste).toContain(
      "Liste activée, elle est comptée hors liste, et le tour est inscrit au registre (`model.refused`), dans sa chaîne.",
    );
    expect(liste).toContain(
      "Un pas de relais qui ne fait que redire la réponse d'un autre collègue IA n'appelle aucun modèle : il ne laisse pas de ligne.",
    );
    // Revue de la PR 347 : ce que le compte de l'écran inclut, et le refus qui n'en est pas un.
    expect(liste).toContain(
      "Le compte « exécutions » de cette section inclut donc des tours admis qui n'ont pas atteint le modèle",
    );
    expect(liste).toContain(
      "Un tour refusé avant (collègue IA en pause, autorisation « Utiliser les collègues IA » retirée, budget de jetons atteint) n'en laisse aucune.",
    );
    expect(liste).toContain(
      "est compté hors liste et inscrit au registre si la page se ferme avant, même quand son modèle est dans la liste.",
    );
  });

  test("le registre dit le refus d'un modèle distant relevé après sa réponse", async () => {
    const chaine = section(
      await guide(),
      "Suivre une demande dans le registre",
    );
    expect(chaine).toContain(
      "y compris celui d'un collègue IA distant lancé depuis le navigateur, relevé à la fin de son flux, sa réponse déjà rendue",
    );
    // #308 : celui du tour sans navigateur d'un distant porte désormais la chaîne de ce tour.
    expect(chaine).toContain(
      "et celui du tour sans navigateur d'un collègue IA distant, relevé à son admission",
    );
    expect(chaine).not.toContain(
      "et le `model.refused` du point de suivi d'un collègue IA distant.",
    );
    expect(chaine).toContain(
      "Le `model.refused` d'un collègue IA intégré refusé à l'admission d'un tour sans navigateur, lui, porte la chaîne de ce tour.",
    );
    // #352 : le refus d'un intégré avant une action validée porte désormais la chaîne de la demande.
    expect(chaine).not.toContain(
      "et le `model.refused` d'un collègue IA intégré dont le modèle a quitté la liste entre une validation et l'action validée : le contrôle qui précède l'action ne nomme pas la chaîne de la demande.",
    );
    expect(chaine).toContain(
      "Celui d'un collègue IA intégré dont le modèle a quitté la liste entre une validation et l'action validée porte la chaîne de la demande",
    );
  });
});

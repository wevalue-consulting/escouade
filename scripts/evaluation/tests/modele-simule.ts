// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { SUBAGENT_TOOL } from "../../../shared/subagent";

/**
 * Un modèle simulé, compatible avec l'API de chat d'OpenAI (`POST /v1/chat/completions`, en flux),
 * pour le passage de bout en bout du lanceur contre un vrai serveur. Il reconnaît le collègue à sa
 * consigne (marqueurs du paquet d'essai) :
 *   - SEUL-ESSAI : rend le livrable ;
 *   - CHEF-ESSAI : consulte Ambre, puis rend le livrable une fois sa réponse reçue ;
 *   - AMBRE-ESSAI, BASALTE-ESSAI : rendent une réponse courte ;
 *   - toute autre demande du serveur (titre, relecture…) : « Fait. ».
 * Chaque réponse finit par son usage, comme un vrai fournisseur : le serveur le mesure.
 */

type Message = { role: string; content?: unknown };
type Demande = { messages?: Message[]; stream?: boolean };

function texte(message: Message): string {
  return typeof message.content === "string"
    ? message.content
    : JSON.stringify(message.content ?? "");
}

export function demarrerModeleSimule(livrable: string) {
  const vues: { marqueur: string; outils: number }[] = [];
  let suite = 0;

  function repondre(demande: Demande): {
    contenu?: string;
    appel?: { nom: string; arguments: string };
  } {
    const messages = demande.messages ?? [];
    const consigne = messages
      .filter((m) => m.role === "system" || m.role === "developer")
      .map(texte)
      .join("\n");
    const resultats = messages.filter((m) => m.role === "tool").length;
    const marqueur =
      ["SEUL-ESSAI", "CHEF-ESSAI", "AMBRE-ESSAI", "BASALTE-ESSAI"].find((m) =>
        consigne.includes(m),
      ) ?? "autre";
    vues.push({ marqueur, outils: resultats });
    if (marqueur === "SEUL-ESSAI") return { contenu: livrable };
    if (marqueur === "CHEF-ESSAI")
      return resultats === 0
        ? {
            appel: {
              nom: SUBAGENT_TOOL,
              arguments: JSON.stringify({
                task: "Relève la date limite en vigueur et la visite obligatoire, avec leur pièce.",
                answer: "Une liste courte, avec les pièces.",
                colleague: "ambre",
              }),
            },
          }
        : { contenu: livrable };
    if (marqueur === "AMBRE-ESSAI" || marqueur === "BASALTE-ESSAI")
      return {
        contenu:
          "Date limite : 19 janvier 2027 (pièce 2). Visite : 7 janvier, Claire Martin.",
      };
    return { contenu: "Fait." };
  }

  const serveur = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(requete) {
      const url = new URL(requete.url);
      if (url.pathname.endsWith("/models"))
        return Response.json({
          object: "list",
          data: [{ id: "modele-simule", object: "model" }],
        });
      if (!url.pathname.endsWith("/chat/completions"))
        return new Response("introuvable", { status: 404 });
      const demande = (await requete.json()) as Demande;
      const reponse = repondre(demande);
      suite += 1;
      const id = `chatcmpl-simule-${suite}`;
      const entree = Math.max(
        1,
        Math.ceil(JSON.stringify(demande.messages ?? []).length / 4),
      );
      const sortie = Math.max(
        1,
        Math.ceil(
          ((reponse.contenu ?? "") + (reponse.appel?.arguments ?? "")).length /
            4,
        ),
      );
      const morceau = (delta: Record<string, unknown>, fin: string | null) => ({
        id,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "modele-simule",
        choices: [{ index: 0, delta, finish_reason: fin }],
      });
      const usage = {
        prompt_tokens: entree,
        completion_tokens: sortie,
        total_tokens: entree + sortie,
        prompt_tokens_details: { cached_tokens: 0 },
      };
      if (demande.stream === false) {
        return Response.json({
          id,
          object: "chat.completion",
          created: Math.floor(Date.now() / 1000),
          model: "modele-simule",
          choices: [
            {
              index: 0,
              message: reponse.appel
                ? {
                    role: "assistant",
                    content: null,
                    tool_calls: [
                      {
                        id: `appel-${suite}`,
                        type: "function",
                        function: {
                          name: reponse.appel.nom,
                          arguments: reponse.appel.arguments,
                        },
                      },
                    ],
                  }
                : { role: "assistant", content: reponse.contenu },
              finish_reason: reponse.appel ? "tool_calls" : "stop",
            },
          ],
          usage,
        });
      }
      const morceaux: unknown[] = [
        morceau({ role: "assistant", content: "" }, null),
      ];
      if (reponse.appel)
        morceaux.push(
          morceau(
            {
              tool_calls: [
                {
                  index: 0,
                  id: `appel-${suite}`,
                  type: "function",
                  function: {
                    name: reponse.appel.nom,
                    arguments: reponse.appel.arguments,
                  },
                },
              ],
            },
            null,
          ),
          morceau({}, "tool_calls"),
        );
      else {
        for (const partie of (reponse.contenu ?? "").match(/[\s\S]{1,200}/g) ??
          [])
          morceaux.push(morceau({ content: partie }, null));
        morceaux.push(morceau({}, "stop"));
      }
      morceaux.push({
        id,
        object: "chat.completion.chunk",
        created: Math.floor(Date.now() / 1000),
        model: "modele-simule",
        choices: [],
        usage,
      });
      return new Response(
        `${morceaux.map((m) => `data: ${JSON.stringify(m)}\n\n`).join("")}data: [DONE]\n\n`,
        {
          headers: { "content-type": "text/event-stream" },
        },
      );
    },
  });

  return {
    adresse: `http://127.0.0.1:${serveur.port}/v1`,
    vues,
    arreter: () => serveur.stop(true),
  };
}

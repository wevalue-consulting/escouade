// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterAll, describe, expect, test } from "bun:test";
import {
  corpsDeLaDemande,
  envoyerTour,
  lireFlux,
  nouveauFil,
  usageDe,
} from "../tour";
import { fluxEnregistre } from "./fausse-instance";

function flux(texte: string, morceaux = 7): ReadableStream<Uint8Array> {
  const octets = new TextEncoder().encode(texte);
  const taille = Math.ceil(octets.length / morceaux);
  return new ReadableStream({
    start(controleur) {
      for (let i = 0; i < octets.length; i += taille)
        controleur.enqueue(octets.slice(i, i + taille));
      controleur.close();
    },
  });
}

describe("la lecture du flux", () => {
  test("la fin, l'usage et le texte sont ceux du collègue appelé, pas des événements relayés", async () => {
    const lu = await lireFlux(flux(fluxEnregistre()), 0, () => 0);
    expect(lu.fin).toBe("fini");
    expect(lu.erreur).toBeNull();
    expect(lu.usage).toEqual({
      entree: 1200,
      sortie: 300,
      cache: 800,
      raisonnement: 50,
    });
    expect(lu.texte).toBe("## L'essentiel\n- Date limite : 19 janvier 2027");
    expect(lu.evenements).toBe(19);
  });

  test("les appels à run_subagent, leurs arguments et leurs résultats", async () => {
    const lu = await lireFlux(flux(fluxEnregistre()), 0, () => 0);
    expect(lu.appels.map((a) => a.toolCallId)).toEqual(["appel-1", "appel-2"]);
    expect(JSON.parse(lu.appels[0]?.arguments ?? "{}")).toEqual({
      task: "Relève les dates",
      colleague: "ambre",
    });
    expect(lu.appels[1]?.resultat).toContain("Consultation refusée");
    expect(lu.outils).toContainEqual({
      nom: "recall_personal_memory",
      toolCallId: "lecture",
      relaye: true,
    });
  });

  test("un RUN_ERROR du collègue appelé est une erreur, avec son message et son usage", async () => {
    const lu = await lireFlux(
      flux(fluxEnregistre({ erreur: true })),
      0,
      () => 0,
    );
    expect(lu.fin).toBe("erreur");
    expect(lu.erreur).toContain("is limiting how many requests");
    expect(lu.usage).toEqual({
      entree: 100,
      sortie: 20,
      cache: null,
      raisonnement: null,
    });
  });

  test("un flux qui se ferme sans fin est coupé", async () => {
    const lu = await lireFlux(
      flux('data: {"type":"RUN_STARTED"}\n\n'),
      0,
      () => 0,
    );
    expect(lu.fin).toBe("coupe");
  });

  test("l'usage lit aussi la forme détaillée de l'AI SDK", () => {
    expect(
      usageDe({
        usage: [
          {
            inputTokens: 10,
            outputTokens: 5,
            inputTokenDetails: { cacheReadTokens: 4 },
            outputTokenDetails: { reasoningTokens: 2 },
          },
        ],
      }),
    ).toEqual({ entree: 10, sortie: 5, cache: 4, raisonnement: 2 });
    expect(usageDe({})).toBeNull();
  });
});

describe("la demande", () => {
  const recues: { url: string; origin: string | null; corps: unknown }[] = [];
  let reponse: () => Response = () => new Response("non", { status: 500 });
  const serveur = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(requete) {
      const url = new URL(requete.url);
      if (url.pathname === "/api/threads/mint")
        return Response.json({ threadId: "fil-neuf" });
      recues.push({
        url: url.pathname,
        origin: requete.headers.get("origin"),
        corps: await requete.json(),
      });
      return reponse();
    },
  });
  afterAll(() => serveur.stop(true));
  const base = `http://127.0.0.1:${serveur.port}`;

  test("comme le navigateur, sans Origin ni outil du navigateur", async () => {
    reponse = () =>
      new Response(fluxEnregistre(), {
        headers: { "content-type": "text/event-stream" },
      });
    const tour = await envoyerTour({
      base,
      agent: "chef",
      fil: "fil-1",
      run: "run-1",
      message: "Bonjour",
      delaiMs: 5000,
    });
    expect(tour.fin).toBe("fini");
    expect(tour.statut).toBe(200);
    const recue = recues.at(-1);
    expect(recue?.url).toBe("/api/copilotkit/agent/chef/run");
    expect(recue?.origin).toBeNull();
    expect(recue?.corps).toEqual(
      JSON.parse(
        corpsDeLaDemande({ fil: "fil-1", run: "run-1", message: "Bonjour" }),
      ),
    );
    expect(recue?.corps).toMatchObject({
      threadId: "fil-1",
      runId: "run-1",
      tools: [],
      forwardedProps: { openbotTimeZone: "Europe/Paris" },
    });
  });

  test("une réponse qui n'est pas un flux est un refus, avec son texte", async () => {
    reponse = () =>
      new Response(
        "Vous avez atteint votre plafond de 25 974 025 jetons sur 24 heures glissantes (26 000 000 consommés) : ce tour n'a pas été lancé.",
        { status: 429 },
      );
    const tour = await envoyerTour({
      base,
      agent: "seul",
      fil: "fil-2",
      run: "run-2",
      message: "Bonjour",
      delaiMs: 5000,
    });
    expect(tour.fin).toBe("refuse");
    expect(tour.statut).toBe(429);
    expect(tour.erreur).toContain("plafond");
  });

  test("au bout du délai, le tour est arrêté", async () => {
    reponse = () =>
      new Response(
        new ReadableStream({
          start(controleur) {
            controleur.enqueue(
              new TextEncoder().encode('data: {"type":"RUN_STARTED"}\n\n'),
            );
          },
        }),
        { headers: { "content-type": "text/event-stream" } },
      );
    const tour = await envoyerTour({
      base,
      agent: "seul",
      fil: "fil-3",
      run: "run-3",
      message: "Bonjour",
      delaiMs: 200,
    });
    expect(tour.fin).toBe("delai");
  });

  test("un fil neuf vient de l'instance", async () => {
    expect(await nouveauFil(base)).toBe("fil-neuf");
  });
});

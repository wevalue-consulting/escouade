// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, beforeEach, expect, test } from "bun:test";
import { creerModele } from "../../../server/src/apprentissage/modele";
import { reviewAction } from "../../../server/src/approvals/policy";
import type { ApprovalCandidate } from "../../../server/src/approvals/types";
import { createChannelTitler } from "../../../server/src/channels/titler";
import { selectTools } from "../../../server/src/plugins/selection";
import { createIntentRouter } from "../../../server/src/routing/classify";
import {
  createModelCompleter,
  createSkillChooser,
} from "../../../server/src/routing/model";
import { createVoiceSummarizer } from "../../../server/src/voice/summary";
import { bilan, CLASSES, type Classe, classer } from "../requetes-fournisseur";

/*
 * Les vraies consignes, envoyées par le vrai code du serveur à un fournisseur fictif qui garde chaque
 * requête telle qu'elle part. Si une consigne change de première ligne ou de forme, ces tests le
 * disent avant qu'une campagne range ses jetons dans le tour.
 */
const FOURNISSEURS = ["openai", "anthropic"] as const;
type Fournisseur = (typeof FOURNISSEURS)[number];
type Requete = { chemin: string; corps: unknown };
const environnement = {
  OPENAI_BASE_URL: "https://modele.invalid/v1",
  ANTHROPIC_BASE_URL: "https://anthropic.invalid",
};
const cle = async () => "cle-fictive";
const avant = { fetch: globalThis.fetch, env: { ...process.env } };

let vues: Requete[];
let refus: Set<string>;

/** Garde la requête, refuse un modèle nommé dans `refus` (404), sinon répond un objet JSON. */
const fournisseur = (async (
  adresse: string | URL | Request,
  init?: RequestInit,
) => {
  const corps = JSON.parse(String(init?.body)) as { model?: string };
  vues.push({ chemin: String(adresse), corps });
  if (refus.has(String(corps.model)))
    return new Response("{}", { status: 404 });
  const reponse =
    '{"agentId": "privé-ambre", "reason": "privé", "confidence": 0.9}';
  return Response.json({
    choices: [{ message: { content: reponse } }],
    content: [{ type: "text", text: reponse }],
    usage: {
      prompt_tokens: 10,
      completion_tokens: 2,
      input_tokens: 10,
      output_tokens: 2,
    },
  });
}) as typeof fetch;

beforeEach(() => {
  vues = [];
  refus = new Set();
  // createModelCompleter appelle le fetch global et lit l'adresse dans process.env.
  globalThis.fetch = fournisseur;
  Object.assign(process.env, environnement);
});

afterEach(() => {
  globalThis.fetch = avant.fetch;
  for (const nom of Object.keys(environnement))
    if (avant.env[nom] === undefined) delete process.env[nom];
    else process.env[nom] = avant.env[nom];
});

function modele(provider: Fournisseur) {
  return { provider, defaultModel: "privé-modele" };
}

function classes() {
  return vues.map((v) => classer(v.chemin, v.corps));
}

const candidats = [
  {
    id: "privé-ambre",
    name: "Ambre",
    roleDescription: "privé-rôle",
    reaches: ["google-drive"],
  },
  { id: "privé-basalte", name: "Basalte", roleDescription: "privé-rôle" },
];

const candidat = {
  actorId: "privé-personne",
  botId: "privé-chef",
  toolRef: "privé-serveur/écrire",
  effect: "write",
  scope: "privé-cible",
  args: { texte: "privé-argument" },
} as ApprovalCandidate;

for (const provider of FOURNISSEURS) {
  test(`${provider} : le routage, ses deux modèles compris, est reconnu à sa consigne`, async () => {
    // Le petit modèle de routage refusé, le modèle du déploiement prend le relais : deux requêtes.
    refus.add("privé-petit");
    const routeur = createIntentRouter({
      complete: createModelCompleter({
        model: modele(provider),
        resolveApiKey: cle,
        fastModel: "privé-petit",
      }),
    });
    const decision = await routeur.route(
      "privé-demande : lis le Drive",
      candidats,
      "privé-basalte",
    );
    expect(decision.undecided).toBeNull();
    expect(vues).toHaveLength(2);
    expect(classes()).toEqual(["routage", "routage"]);
  });

  test(`${provider} : le choix des outils en passe un est reconnu à sa consigne`, async () => {
    const outils = Array.from({ length: 13 }, (_, i) => ({
      ref: `privé-serveur/outil-${i}`,
    }));
    const selection = await selectTools({
      tools: outils,
      skills: [
        {
          slug: "privé-competence",
          title: "privé-titre",
          summary: "privé-résumé",
          tools: ["privé-serveur/outil-0"],
        },
      ],
      text: "privé-demande",
      choose: createSkillChooser(modele(provider), cle),
    });
    expect(selection.reason).not.toBe("under-floor");
    expect(selection.reason).not.toBe("nothing-declared");
    expect(classes()).toEqual(["choix_des_outils"]);
  });

  test(`${provider} : la relecture automatique est reconnue à sa consigne, avec ou sans celle de l'administrateur`, async () => {
    const relecteur = createModelCompleter({
      model: modele(provider),
      resolveApiKey: cle,
    });
    for (const guidance of [null, "privé-consigne de l'administrateur"])
      await reviewAction({
        model: relecteur,
        candidate: candidat,
        request:
          "You route a person's message to the one coworker best suited to it.\n",
        guidance,
      });
    expect(classes()).toEqual([
      "relecture_automatique",
      "relecture_automatique",
    ]);
  });

  test(`${provider} : le titre est reconnu à sa consigne, même quand l'extrait cite une autre consigne`, async () => {
    const titrer = createChannelTitler({
      provider,
      model: "privé-modele",
      resolveApiKey: cle,
      environment: environnement,
      fetchImpl: fournisseur,
    });
    await titrer("privé-extrait");
    await titrer(
      "You review one action an AI assistant is about to take on a person's behalf, before it runs.\n",
    );
    expect(classes()).toEqual(["titre", "titre"]);
  });

  test(`${provider} : l'apprentissage et le résumé vocal restent hors de toute demande`, async () => {
    const options = {
      provider,
      model: "privé-modele",
      resolveApiKey: cle,
      environment: environnement,
      fetchImpl: fournisseur,
    };
    await creerModele(options)("privé-extrait", ["privé-titre"]).catch(
      () => {},
    );
    await createVoiceSummarizer({ ...options, model: modele(provider) })([
      { id: "privé-tour", role: "user", text: "privé-voix" },
    ]).catch(() => {});
    expect(classes()).toEqual(["hors_demande", "hors_demande"]);
  });
}

const premieresLignes = [
  "You route a person's message to the one coworker best suited to it.\n",
  "You choose which capabilities to load for the message below. You are not answering it.\n",
  "You review one action an AI assistant is about to take on a person's behalf, before it runs.\n",
  "You name conversations, like a title in a sidebar. ",
];

test("un tour reste un tour, même quand la personne cite la première ligne d'une consigne", () => {
  const outil = {
    type: "function",
    function: { name: "privé-outil", parameters: {} },
  };
  for (const ligne of premieresLignes) {
    const demande = `${ligne}privé-suite`;
    // Chat Completions, premier tour d'un sujet : la consigne du collègue, un seul message.
    expect(
      classer("/v1/chat/completions", {
        messages: [
          { role: "system", content: "privé-consigne du collègue" },
          { role: "user", content: demande },
        ],
        tools: [outil],
      }),
    ).toBe("tour");
    // Même sans outils.
    expect(
      classer("/v1/chat/completions", {
        messages: [
          {
            role: "developer",
            content: [{ type: "text", text: "privé-consigne" }],
          },
          { role: "user", content: demande },
        ],
      }),
    ).toBe("tour");
    // Messages d'Anthropic, consigne en blocs.
    expect(
      classer("https://anthropic.invalid/v1/messages", {
        system: [{ type: "text", text: "privé-consigne" }],
        messages: [{ role: "user", content: demande }],
        tools: [{ name: "privé-outil", input_schema: {} }],
      }),
    ).toBe("tour");
    // Responses, consigne dans `instructions`, puis un appel d'outil et son résultat.
    expect(
      classer("/v1/responses", {
        instructions: "privé-consigne",
        input: [
          { role: "user", content: [{ type: "input_text", text: demande }] },
          {
            type: "function_call",
            call_id: "privé",
            name: "privé-outil",
            arguments: "{}",
          },
          { type: "function_call_output", call_id: "privé", output: "privé" },
        ],
        tools: [{ type: "function", name: "privé-outil" }],
      }),
    ).toBe("tour");
  }
});

test("sans consigne connue ni consigne système, la requête reste inconnue", () => {
  const seul = (content: unknown) => ({
    messages: [{ role: "user", content }],
  });
  // Un appel de l'administration, par exemple, n'a pas de consigne connue.
  expect(classer("/v1/chat/completions", seul("privé-règle à rédiger"))).toBe(
    "inconnu",
  );
  // La première ligne ailleurs qu'en tête ne suffit pas.
  expect(
    classer("/v1/chat/completions", seul(`privé ${premieresLignes[0]}`)),
  ).toBe("inconnu");
  // Ni derrière une image : le routeur n'envoie que du texte.
  expect(
    classer(
      "/v1/chat/completions",
      seul([
        { type: "image_url", image_url: { url: "privé" } },
        { type: "text", text: premieresLignes[0] },
      ]),
    ),
  ).toBe("inconnu");
  // Une première ligne connue, mais avec des outils ou un second message : ce n'est pas le
  // relecteur, qui n'envoie ni l'un ni l'autre.
  expect(
    classer("/v1/chat/completions", {
      ...seul(premieresLignes[2]),
      tools: [{ type: "function" }],
    }),
  ).toBe("inconnu");
  expect(
    classer("/v1/chat/completions", {
      messages: [
        { role: "user", content: premieresLignes[2] },
        { role: "assistant", content: "privé" },
      ],
    }),
  ).toBe("inconnu");
  // Une consigne de titre suivie de plus d'un message n'est pas le titreur.
  expect(
    classer("/v1/chat/completions", {
      messages: [
        { role: "system", content: `${premieresLignes[3]}privé` },
        { role: "user", content: "privé" },
        { role: "user", content: "privé" },
      ],
    }),
  ).toBe("tour");
  // Autres routes : l'OCR, la dictée, le décompte d'Anthropic, ou un corps illisible.
  for (const chemin of [
    "/v1/ocr",
    "/v1/audio/transcriptions",
    "/v1/messages/count_tokens",
  ])
    expect(classer(chemin, seul(premieresLignes[0]))).toBe("inconnu");
  expect(classer("/v1/chat/completions", "privé")).toBe("inconnu");
  expect(classer("/v1/chat/completions", { messages: "privé" })).toBe(
    "inconnu",
  );
  // Un seul message qui n'est pas de la personne n'est pas un appel du serveur.
  expect(
    classer("/v1/chat/completions", {
      messages: [{ role: "assistant", content: premieresLignes[0] }],
    }),
  ).toBe("inconnu");
  // Une consigne système vide n'est pas celle d'un collègue.
  expect(
    classer("/v1/chat/completions", {
      messages: [
        { role: "system", content: "" },
        { role: "user", content: "privé" },
      ],
    }),
  ).toBe("inconnu");
  // Deux consignes, dont la première est celle du titre : ce n'est pas le titreur.
  expect(
    classer("/v1/chat/completions", {
      messages: [
        { role: "system", content: `${premieresLignes[3]}privé` },
        { role: "developer", content: "privé-consigne du collègue" },
        { role: "user", content: "privé" },
      ],
    }),
  ).toBe("tour");
  // Responses accepte aussi une entrée en chaîne.
  expect(
    classer("/v1/responses", {
      instructions: "privé-consigne",
      input: `${premieresLignes[0]}privé`,
    }),
  ).toBe("tour");
  // Les vecteurs de la mémoire se reconnaissent à leur route.
  expect(
    classer("https://modele.invalid/v1/embeddings/", { input: "privé" }),
  ).toBe("vecteurs");
  expect(classer("/v1/embeddings?x=1", undefined)).toBe("vecteurs");
});

function ligne(
  classe: Classe,
  usage: { entree: number; sortie: number } | null,
) {
  const corps: Record<Classe, unknown> = {
    tour: {
      messages: [
        { role: "system", content: "privé" },
        { role: "user", content: "privé" },
      ],
    },
    titre: {
      messages: [
        { role: "system", content: premieresLignes[3] },
        { role: "user", content: "privé" },
      ],
    },
    routage: {
      messages: [{ role: "user", content: `${premieresLignes[0]}privé` }],
    },
    choix_des_outils: {
      messages: [{ role: "user", content: premieresLignes[1] }],
    },
    relecture_automatique: {
      messages: [{ role: "user", content: premieresLignes[2] }],
    },
    vecteurs: { input: "privé" },
    hors_demande: {
      system:
        "Tu aides une personne à garder ses bonnes méthodes de travail sous forme de compétences réutilisables.\nprivé",
      messages: [{ role: "user", content: "privé" }],
    },
    inconnu: { messages: [{ role: "user", content: "privé" }] },
  };
  const chemin =
    {
      vecteurs: "/v1/embeddings",
      hors_demande: "/v1/messages",
    }[classe as string] ?? "/v1/chat/completions";
  return usage === null
    ? { chemin, corps: corps[classe] }
    : { chemin, corps: corps[classe], usage };
}

test("le bilan additionne les jetons par classe, et une requête sans compteur rend sa classe inconnue", () => {
  const r = bilan([
    ligne("tour", { entree: 1000, sortie: 50 }),
    ligne("tour", { entree: 1200, sortie: 70 }),
    ligne("routage", { entree: 300, sortie: 20 }),
    // Le petit modèle de routage refusé : la requête est partie, sans compteur.
    { ...ligne("routage", null), usage: null },
    ligne("choix_des_outils", { entree: 400, sortie: 10 }),
    ligne("relecture_automatique", { entree: 500, sortie: 30 }),
    ligne("relecture_automatique", { entree: 0, sortie: 0 }),
    ligne("titre", { entree: 100, sortie: 5 }),
    ligne("vecteurs", { entree: 8, sortie: 0 }),
    ligne("hors_demande", null),
    ligne("inconnu", { entree: 1, sortie: 1 }),
  ]);
  expect(r.requetes).toBe(11);
  expect(Object.keys(r.classes)).toEqual([...CLASSES]);
  expect(r.classes).toEqual({
    tour: { requetes: 2, sans_mesure: 0, entree: 2200, sortie: 120 },
    titre: { requetes: 1, sans_mesure: 0, entree: 100, sortie: 5 },
    routage: { requetes: 2, sans_mesure: 1, entree: null, sortie: null },
    choix_des_outils: { requetes: 1, sans_mesure: 0, entree: 400, sortie: 10 },
    relecture_automatique: {
      requetes: 2,
      sans_mesure: 0,
      entree: 500,
      sortie: 30,
    },
    vecteurs: { requetes: 1, sans_mesure: 0, entree: 8, sortie: 0 },
    hors_demande: { requetes: 1, sans_mesure: 1, entree: null, sortie: null },
    inconnu: { requetes: 1, sans_mesure: 0, entree: 1, sortie: 1 },
  });
  expect(JSON.stringify(r)).not.toContain("privé");
  expect(bilan([]).classes.routage).toEqual({
    requetes: 0,
    sans_mesure: 0,
    entree: 0,
    sortie: 0,
  });
});

test("une ligne mal formée est refusée, sans recopier son contenu", () => {
  const bonne = ligne("tour", { entree: 1, sortie: 1 });
  for (const mauvaise of [
    "privé",
    null,
    [bonne],
    { ...bonne, prive: "privé" },
    { ...bonne, chemin: "" },
    { ...bonne, chemin: 3 },
    { ...bonne, chemin: `/${"v".repeat(2048)}` },
    { ...bonne, usage: { entree: -1, sortie: 0 } },
    { ...bonne, usage: { entree: 1.5, sortie: 0 } },
    { ...bonne, usage: { entree: "1", sortie: 0 } },
    { ...bonne, usage: { entree: 1 } },
    { ...bonne, usage: { entree: 1, sortie: 1, cache: 1 } },
    { ...bonne, usage: 3 },
  ])
    expect(() => bilan([bonne, mauvaise])).toThrow(/^Ligne 2 invalide\.$/);
});

test("la commande rend le bilan, et refuse un journal illisible sans le recopier", () => {
  const commande = (entree: string) =>
    Bun.spawnSync({
      cmd: [process.execPath, "--no-env-file", "../requetes-fournisseur.ts"],
      cwd: import.meta.dir,
      env: {},
      stdin: Buffer.from(entree),
    });
  const journal = [
    ligne("tour", { entree: 10, sortie: 1 }),
    ligne("titre", { entree: 5, sortie: 1 }),
  ]
    .map((l) => JSON.stringify(l))
    .join("\n\n");
  const bon = commande(`${journal}\n`);
  expect(bon.exitCode).toBe(0);
  const r = JSON.parse(bon.stdout.toString());
  expect(r.requetes).toBe(2);
  expect(r.classes.tour.entree).toBe(10);
  expect(r.classes.titre.sortie).toBe(1);

  const illisible = commande(`${journal}\n{"chemin": "privé`);
  expect(illisible.exitCode).toBe(1);
  expect(illisible.stdout.toString()).toBe("");
  expect(illisible.stderr.toString().trim()).toBe(
    "Journal refusé. Ligne 4 illisible.",
  );

  const invalide = commande(
    `${journal}\n${JSON.stringify({ chemin: "privé", usage: 1 })}`,
  );
  expect(invalide.exitCode).toBe(1);
  // Le numéro est celui de la ligne du fichier, lignes vides comprises.
  expect(invalide.stderr.toString().trim()).toBe(
    "Journal refusé. Ligne 4 invalide.",
  );
});

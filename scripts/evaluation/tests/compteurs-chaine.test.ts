// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { afterEach, beforeEach, expect, test } from "bun:test";
import { SQL } from "bun";
import { CHAINE_PROP } from "../../../shared/chaine";
import { compteurs } from "../compteurs-chaine";
import { ADMINISTRATEUR_UNIQUE } from "../mesures";

const passage = {
  personne: "privé-personne",
  fil: "privé-fil",
  execution: "privé-racine",
  debut: "2026-12-01T10:00:00.000001Z",
  fin: "2026-12-01T10:01:00Z",
};
const { personne, debut, fin } = passage;
const chaine = crypto.randomUUID();
const autre = crypto.randomUUID();
const racine = { fil: passage.fil, id: passage.execution, agent: "privé-chef" };
const a = { fil: "privé-fil-a", id: "privé-a", agent: "privé-ambre" };
const b = { fil: "privé-fil-b", id: "privé-b", agent: "privé-basalte" };
type Execution = typeof racine;
let sql: SQL;

beforeEach(async () => {
  const url = process.env.TEST_DATABASE_URL?.trim();
  if (!url)
    throw new Error("TEST_DATABASE_URL : une PostgreSQL de test migrée.");
  sql = new SQL({ url, max: 1 });
  // Même schéma que le banc, sans données, contraintes ni déclencheurs du registre.
  await sql`CREATE TEMP TABLE local_threads AS TABLE public.local_threads WITH NO DATA`;
  await sql`CREATE TEMP TABLE local_thread_runs AS TABLE public.local_thread_runs WITH NO DATA`;
  await sql`CREATE TEMP TABLE consommation_jetons AS TABLE public.consommation_jetons WITH NO DATA`;
  await sql`CREATE TEMP TABLE audit_events AS TABLE public.audit_events WITH NO DATA`;
  await sql`INSERT INTO pg_temp.local_threads (id, owner_id, messages) VALUES
    (${racine.fil}, ${personne}, '[{"content":"privé-message"}]'),
    (${a.fil}, ${personne}, '[]'), (${b.fil}, ${personne}, '[]'),
    ('privé-tiers', 'tiers', '[]')`;
});

afterEach(async () => {
  await sql?.close();
});

function depart(r: Execution, valeur: string | null = chaine) {
  return {
    type: "RUN_STARTED",
    threadId: r.fil,
    runId: r.id,
    input: {
      forwardedProps: {
        [CHAINE_PROP]: valeur,
        ...(r.fil !== racine.fil
          ? { escouadeSousFil: { parent: racine.fil, appel: r.id } }
          : {}),
      },
      texte: "privé-texte",
    },
  };
}

function finMesuree(...totaux: number[]) {
  return {
    type: "RUN_FINISHED",
    usage: totaux.map((totalTokens) => ({ totalTokens })),
  };
}

async function execution(
  r: Execution,
  evenements: unknown[] = [depart(r)],
  date = debut,
) {
  await sql`INSERT INTO pg_temp.local_thread_runs (thread_id, run_id, agent_id, events, created_at)
    VALUES (${r.fil}, ${r.id}, ${r.agent}, ${JSON.stringify(evenements)}::text::jsonb, ${date})`;
}

async function mesure(
  r: Execution,
  entree: number | null,
  sortie: number | null,
  modele = "privé-modele",
  date = debut,
  auteur = personne,
) {
  await sql`INSERT INTO pg_temp.consommation_jetons
    (thread_id, run_id, agent_id, user_id, mesure, jetons_entree, jetons_sortie, fournisseur, modele, created_at, mesure_partielle)
    VALUES (${r.fil}, ${r.id}, ${r.agent}, ${auteur}, 'mesure', ${entree}, ${sortie}, 'privé-fournisseur', ${modele}, ${date}, false)`;
}

test("deux consultations parallèles et une reprise après accord, sans doubler les événements relayés", async () => {
  const reprise = { ...racine, id: "privé-reprise" };
  await execution(racine, [
    depart(racine),
    { ...depart(racine), subagentRunId: a.id },
    { ...depart(b), subagentRunId: b.id },
    {
      type: "RUN_FINISHED",
      subagentRunId: a.id,
      usage: [{ inputTokens: 999 }],
    },
    finMesuree(11, 22),
  ]);
  await execution(a, [depart(a), finMesuree(33)]);
  await execution(b, [depart(b), finMesuree(44)]);
  await execution(
    reprise,
    [depart(reprise), finMesuree(55)],
    "2026-12-01T10:00:59.999999Z",
  );
  await mesure(racine, 10, 1);
  await mesure(racine, 20, 2, "privé-second");
  await mesure(a, 30, 3);
  await mesure(b, 40, 4);
  await mesure(reprise, 50, 5, "privé-modele", "2026-12-01T10:00:59.999999Z");
  await mesure({ ...racine, id: "titre", agent: "channel.summary" }, 999, 99);
  const charge = JSON.stringify({ chaine, run: racine.id, to: a.agent });
  await sql`INSERT INTO pg_temp.audit_events (actor_user_id, event_type, payload, created_at) VALUES
    (${personne}, 'agent.consulted', ${charge}::text::jsonb, ${debut}::timestamptz),
    (${personne}, 'agent.consultation_failed', ${charge}::text::jsonb, ${debut}::timestamptz)`;
  const r = await compteurs(sql, passage);
  expect(r.executions).toBe(4);
  expect(r.consultations_terminees).toBe(2);
  expect(r.lignes).toBe(5);
  expect(r.modeles).toBe(2);
  expect(r.lignes_titre_a_part).toBe(1);
  expect(r.entree_observee).toBe(150);
  expect(r.sortie_observee).toBe(15);
  expect(r.etat).toBe("a_rapprocher_du_fournisseur");
  expect(JSON.stringify(r)).not.toContain("privé-");
  expect(JSON.stringify(r)).not.toContain(chaine);
});

test("après connexion, seule la reprise identifiée complète la demande sans doubler une validation ni le titre", async () => {
  const retour = { ...racine, id: "privé-connexion" };
  const accord = { ...racine, id: "privé-accord" };
  await execution(racine, [depart(racine), finMesuree(11)]);
  await execution(retour, [depart(retour, autre), finMesuree(22)]);
  await execution(accord, [depart(accord, autre), finMesuree(33)]);
  await mesure(racine, 10, 1);
  await mesure(retour, 20, 2);
  await mesure({ ...racine, id: "titre", agent: "channel.summary" }, 100, 5);

  const premier = await compteurs(sql, passage);
  expect(premier.entree_observee).toBe(10);
  expect(premier.ecarts.executions_hors_chaine).toBe(2);
  expect(premier.etat).toBe("incomplet");
  expect(await compteurs(sql, { ...passage, reprises: [] })).toEqual(premier);

  const demande = { ...passage, reprises: [retour.id] };
  const partiel = await compteurs(sql, demande);
  expect(partiel.entree_observee).toBe(30);
  expect(partiel.ecarts.executions_sans_compteur).toBe(1);
  expect(partiel.etat).toBe("incomplet");

  await mesure(accord, 30, 3);
  const complet = await compteurs(sql, demande);
  expect(complet.executions).toBe(3);
  expect(complet.lignes).toBe(3);
  expect(complet.entree_observee).toBe(60);
  expect(complet.sortie_observee).toBe(6);
  expect(complet.lignes_titre_a_part).toBe(1);
  expect(complet.entree_titre_a_part).toBe(100);
  expect(complet.sortie_titre_a_part).toBe(5);
  expect(complet.etat).toBe("a_rapprocher_du_fournisseur");
  expect(JSON.stringify(complet)).not.toContain("privé-");
  expect(JSON.stringify(complet)).not.toContain(autre);
  expect(
    await compteurs(sql, { ...passage, reprises: [retour.id, accord.id] }),
  ).toEqual(complet);

  const voisin = { ...racine, id: "demande-indépendante" };
  await execution(voisin, [
    depart(voisin, crypto.randomUUID()),
    finMesuree(99),
  ]);
  await mesure(voisin, 90, 9);
  const sansVoisin = await compteurs(sql, demande);
  expect(sansVoisin.entree_observee).toBe(60);
  expect(sansVoisin.ecarts.executions_hors_chaine).toBe(1);
  expect(sansVoisin.etat).toBe("incomplet");
});

test("la reprise doit identifier une exécution du fil, de la personne et de la période", async () => {
  const hors = { ...racine, id: "hors" };
  const tiers = { ...racine, id: "tiers", fil: "privé-tiers" };
  const ambigu = { ...racine, id: "ambigu" };
  await execution(racine);
  await execution(a, [depart(a, autre)]);
  await execution(tiers, [depart(tiers, autre)]);
  await execution(hors, [depart(hors, autre)], fin);
  await execution(ambigu, [depart(ambigu), depart(ambigu, autre)]);
  for (const id of ["absent", a.id, tiers.id, hors.id, ambigu.id]) {
    await expect(
      compteurs(sql, { ...passage, reprises: [id] }),
    ).rejects.toThrow("Chaîne absente ou ambiguë.");
  }
  for (const reprises of [racine.id, [racine.id], [a.id, a.id], [" "]]) {
    await expect(compteurs(sql, { ...passage, reprises })).rejects.toThrow(
      "Passage invalide.",
    );
  }
});

test("une consultation de la reprise ne peut pas emprunter le sous-fil du premier tour", async () => {
  const retour = { ...racine, id: "retour" };
  await execution(racine, [depart(racine), finMesuree(11)]);
  await execution(retour, [depart(retour, autre), finMesuree(11)]);
  await execution(a, [depart(a), finMesuree(11)]);
  for (const r of [racine, retour, a]) await mesure(r, 10, 1);
  const charge = JSON.stringify({ chaine: autre, run: retour.id, to: a.agent });
  await sql`INSERT INTO pg_temp.audit_events (actor_user_id,event_type,payload,created_at)
    VALUES (${personne},'agent.consulted',${charge}::text::jsonb,${debut})`;
  const demande = { ...passage, reprises: [retour.id] };
  const partiel = await compteurs(sql, demande);
  expect(partiel.consultations_terminees).toBe(1);
  expect(partiel.ecarts.consultations_sans_sous_fil).toBe(1);
  expect(partiel.etat).toBe("incomplet");

  const suite = { ...b, agent: a.agent };
  await execution(suite, [depart(suite, autre), finMesuree(11)]);
  await mesure(suite, 10, 1);
  const complet = await compteurs(sql, demande);
  expect(complet.entree_observee).toBe(40);
  expect(complet.ecarts.consultations_sans_sous_fil).toBe(0);
  expect(complet.etat).toBe("a_rapprocher_du_fournisseur");
});

test("un titre différé dans un autre fil ne compte pas pour ce sujet", async () => {
  await execution(racine, [depart(racine), finMesuree(110)]);
  await mesure(racine, 100, 10);
  const titre = { ...racine, id: "titre", agent: "channel.summary" };
  await mesure({ ...titre, fil: b.fil }, 100, 5);
  await mesure(titre, 100, 5, "modèle", fin);
  await mesure(titre, 100, 5, "modèle", debut, "tiers");
  const sansTitre = await compteurs(sql, passage);
  expect(sansTitre.lignes_titre_a_part).toBe(0);
  expect(sansTitre.entree_titre_a_part).toBe(0);
  expect(sansTitre.sortie_titre_a_part).toBe(0);

  await mesure(titre, 100, 5);
  const avecTitre = await compteurs(sql, passage);
  expect(avecTitre.lignes_titre_a_part).toBe(1);
  expect(avecTitre.entree_titre_a_part).toBe(100);
  expect(avecTitre.sortie_titre_a_part).toBe(5);
  expect(avecTitre.entree_observee).toBe(100);
  expect(avecTitre.sortie_observee).toBe(10);
  expect(avecTitre.etat).toBe("a_rapprocher_du_fournisseur");
});

test("une tentative de titre incomplète masque les deux sommes de titre seulement", async () => {
  await execution(racine, [depart(racine), finMesuree(110)]);
  await mesure(racine, 100, 10);
  const titre = { ...racine, id: "titre", agent: "channel.summary" };
  await mesure(titre, 100, 5);
  await mesure({ ...titre, id: "relance" }, 80, 2);
  const complet = await compteurs(sql, passage);
  expect(complet.lignes_titre_a_part).toBe(2);
  expect(complet.entree_titre_a_part).toBe(180);
  expect(complet.sortie_titre_a_part).toBe(7);

  await sql`UPDATE pg_temp.consommation_jetons SET mesure_partielle=true WHERE run_id='titre'`;
  const partiel = await compteurs(sql, passage);
  expect(partiel.lignes_titre_a_part).toBe(2);
  expect(partiel.entree_titre_a_part).toBeNull();
  expect(partiel.sortie_titre_a_part).toBeNull();
  expect(partiel.entree_observee).toBe(100);
  expect(partiel.sortie_observee).toBe(10);
  expect(partiel.etat).toBe("a_rapprocher_du_fournisseur");

  await sql`UPDATE pg_temp.consommation_jetons SET mesure_partielle=false, jetons_sortie=NULL WHERE run_id='titre'`;
  const sansSortie = await compteurs(sql, passage);
  expect(sansSortie.entree_titre_a_part).toBeNull();
  expect(sansSortie.sortie_titre_a_part).toBeNull();
});

test("zéro mesuré, sans les compteurs et audits d’un tiers ni les audits étrangers à la consultation", async () => {
  const tiers = { ...a, fil: "privé-tiers" };
  await execution(racine, [depart(racine), finMesuree(0)]);
  await execution(tiers);
  await mesure(tiers, 900, 90, "x", debut, "tiers");
  await mesure(racine, 900, 90, "x", debut, "tiers");
  await mesure(racine, 0, 0);
  const charge = JSON.stringify({ chaine });
  await sql`INSERT INTO pg_temp.audit_events (actor_user_id, event_type, payload, created_at) VALUES
    ('tiers', 'agent.consulted', ${charge}::text::jsonb, ${debut}::timestamptz),
    (${personne}, 'autre', ${charge}::text::jsonb, ${debut}::timestamptz),
    (${personne}, 'agent.consulted', ${JSON.stringify({ chaine: autre })}::text::jsonb, ${debut}::timestamptz)`;
  const r = await compteurs(sql, passage);
  expect(r.executions).toBe(1);
  expect(r.consultations_terminees).toBe(0);
  expect(r.lignes).toBe(1);
  expect(r.entree_observee).toBe(0);
  expect(r.sortie_observee).toBe(0);
  expect(r.etat).toBe("a_rapprocher_du_fournisseur");
});

test("une chaîne débordant la fenêtre reste incomplète, sans ajouter les jetons ni les audits hors période", async () => {
  const avant = "2026-12-01T10:00:00Z";
  const charge = JSON.stringify({ chaine });
  await execution(racine);
  await mesure(racine, 7, 1);
  for (const date of [avant, fin]) {
    const hors = { ...a, id: date };
    await execution(hors, [depart(hors, autre)], date);
    await mesure(racine, 900, 90, "x", date);
    await sql`INSERT INTO pg_temp.audit_events (actor_user_id, event_type, payload, created_at)
      VALUES (${personne}, 'agent.consulted', ${charge}::text::jsonb, ${date})`;
  }
  const r = await compteurs(sql, passage);
  expect(r.executions).toBe(1);
  expect(r.ecarts.executions_hors_chaine).toBe(0);
  expect(r.consultations_terminees).toBe(0);
  expect(r.lignes).toBe(1);
  expect(r.entree_observee).toBe(7);
  expect(r.sortie_observee).toBe(1);
  expect(r.etat).toBe("incomplet");
});

test("une autre chaîne du même fil, une chaîne absente et un mauvais agent restent à part", async () => {
  const voisin = { ...racine, id: "voisin" };
  await execution(racine);
  await execution(voisin, [depart(voisin, autre)]);
  await execution(a, [depart(a, null)]);
  await mesure(racine, 8, 1);
  await mesure(voisin, 100, 10);
  await mesure(a, 200, 20);
  await mesure({ ...racine, agent: b.agent }, 400, 40);
  const r = await compteurs(sql, passage);
  expect(r.entree_observee).toBe(8);
  expect(r.sortie_observee).toBe(1);
  expect(r.ecarts.executions_hors_chaine).toBe(1);
  expect(r.ecarts.executions_sans_chaine).toBe(1);
  expect(r.ecarts.lignes_non_attribuees).toBe(2);
  expect(r.etat).toBe("incomplet");
});

test("une exécution sans compteur et une mesure inconnue ne valent pas zéro", async () => {
  await execution(racine);
  await execution(a);
  await sql`INSERT INTO pg_temp.consommation_jetons (thread_id, run_id, agent_id, user_id, mesure, created_at)
    VALUES (${a.fil}, ${a.id}, ${a.agent}, ${personne}, 'inconnu', ${debut})`;
  const r = await compteurs(sql, passage);
  expect(r.ecarts.executions_sans_compteur).toBe(1);
  expect(r.ecarts.lignes_incompletes).toBe(1);
  expect(r.modeles).toBe(0);
  expect(r.entree_observee).toBeNull();
  expect(r.sortie_observee).toBeNull();
  expect(r.etat).toBe("incomplet");
});

test("une mesure partielle ne complète pas la sortie manquante", async () => {
  await execution(racine);
  await mesure(racine, 6, null);
  const r = await compteurs(sql, passage);
  expect(r.entree_observee).toBe(6);
  expect(r.sortie_observee).toBeNull();
  expect(r.ecarts.lignes_incompletes).toBe(1);
  expect(r.etat).toBe("incomplet");
});

test("aucune racine par défaut, même si le fil porte une autre exécution valide", async () => {
  await execution({ ...racine, id: "autre" });
  await expect(compteurs(sql, passage)).rejects.toThrow(
    "Chaîne absente ou ambiguë.",
  );
  await execution(racine, [depart(racine), depart(racine, autre)]);
  await expect(compteurs(sql, passage)).rejects.toThrow(
    "Chaîne absente ou ambiguë.",
  );
});

test("une chaîne fournie ou une période vide invalide le passage", async () => {
  await expect(compteurs(sql, { ...passage, chaine })).rejects.toThrow(
    "Passage invalide.",
  );
  await expect(compteurs(sql, { ...passage, fin: debut })).rejects.toThrow(
    "Passage invalide.",
  );
});

test("la commande ne divulgue ni le passage ni l'adresse invalide", () => {
  const resultat = Bun.spawnSync({
    cmd: [process.execPath, "../compteurs-chaine.ts"],
    cwd: import.meta.dir,
    env: {
      TEST_DATABASE_URL: "postgres://test:secret-test@localhost:invalide/test",
    },
    stdin: Buffer.from(JSON.stringify(passage)),
  });
  expect(resultat.exitCode).toBe(1);
  expect(resultat.stdout.toString()).toBe("");
  const message = resultat.stderr.toString();
  expect(message).toContain("Relevé impossible");
  expect(message).not.toContain("privé-");
  expect(message).not.toContain("secret-test");
  expect(message).not.toContain("localhost");
});

test("une mesure répétée pour un même modèle ne double pas les jetons", async () => {
  await execution(racine);
  await mesure(racine, 2, 1);
  await mesure(racine, 2, 1);
  const r = await compteurs(sql, passage);
  expect(r.ecarts.lignes_ambigues).toBe(2);
  expect(r.entree_observee).toBeNull();
  expect(r.sortie_observee).toBeNull();
  expect(r.etat).toBe("incomplet");
});

test("une mesure sans modèle connu conserve les jetons mais pas de tarif implicite", async () => {
  await execution(racine);
  await mesure(racine, 2, 1, " ");
  const r = await compteurs(sql, passage);
  expect(r.ecarts.lignes_incompletes).toBe(1);
  expect(r.modeles).toBe(0);
  expect(r.entree_observee).toBe(2);
  expect(r.etat).toBe("incomplet");
});

test("la reprise hors des bornes du passage est signalée même sans consommation", async () => {
  await execution(racine);
  await execution(a, [depart(a)], fin);
  await mesure(racine, 3, 0);
  const r = await compteurs(sql, passage);
  expect(r.ecarts.traces_hors_periode).toBe(1);
  expect(r.executions).toBe(1);
  expect(r.etat).toBe("incomplet");
});

test("les bornes UTC rejettent les dates inexistantes et conservent les microsecondes", async () => {
  for (const debut of ["2026-02-29T10:00:00Z", "2026-11-30T24:00:00Z"]) {
    await expect(compteurs(sql, { ...passage, debut })).rejects.toThrow(
      "Passage invalide.",
    );
  }
  await execution(racine);
  await mesure(racine, 1, 0);
  const r = await compteurs(sql, {
    ...passage,
    fin: "2026-12-01T10:00:00.000002Z",
  });
  expect(r.entree_observee).toBe(1);
});

test("un relevé de secours reste incomplet même si une fin annonce le même sous-total", async () => {
  await execution(racine, [depart(racine), finMesuree(110)]);
  await mesure(racine, 100, 10);
  await sql`UPDATE pg_temp.consommation_jetons SET mesure_partielle=true,
    jetons_cache_lu=20, jetons_cache_ecrit=3, jetons_raisonnement=4`;
  const r = await compteurs(sql, passage);
  expect(r.ecarts.lignes_incompletes).toBe(1);
  expect(r.entree_observee).toBe(100);
  expect(r.sortie_observee).toBe(10);
  expect(r.etat).toBe("incomplet");
});

test("la somme des pas connus reste partielle si le total manque ou diffère", async () => {
  await execution(racine, [
    depart(racine),
    { type: "RUN_FINISHED", usage: [{ inputTokens: 100, outputTokens: 10 }] },
  ]);
  await execution(a, [depart(a), finMesuree(300)]);
  await mesure(racine, 100, 10);
  await mesure(a, 200, 20);
  const r = await compteurs(sql, passage);
  expect(r.ecarts.executions_sans_total_concordant).toBe(2);
  expect(r.ecarts.lignes_incompletes).toBe(0);
  expect(r.entree_observee).toBe(300);
  expect(r.sortie_observee).toBe(30);
  expect(r.etat).toBe("incomplet");
});

test("un autre spécialiste ou une reprise ne remplacent pas une consultation absente", async () => {
  await execution(racine, [depart(racine), finMesuree(11)]);
  const reprise = { ...racine, id: "suite" };
  await execution(reprise, [depart(reprise), finMesuree(11)]);
  await execution(b, [depart(b), finMesuree(11)]);
  for (const r of [racine, reprise, b]) await mesure(r, 10, 1);
  for (const to of [a.agent, b.agent, b.agent]) {
    await sql`INSERT INTO pg_temp.audit_events (actor_user_id,event_type,payload,created_at)
      VALUES (${personne},'agent.consulted',${JSON.stringify({ chaine, run: racine.id, to })}::text::jsonb,${debut})`;
  }
  const r = await compteurs(sql, passage);
  expect(r.ecarts.consultations_sans_sous_fil).toBe(2);
  expect(r.etat).toBe("incomplet");
});

for (const [cause, fin] of [
  ["erreur", { ...finMesuree(11), type: "RUN_ERROR" }],
  [
    "attente de validation",
    {
      ...finMesuree(11),
      outcome: {
        type: "interrupt",
        interrupts: [
          {
            id: "accord",
            reason: "approval",
            metadata: { openbotWaiting: { kind: "approval" } },
          },
        ],
      },
    },
  ],
  ["annulation", { ...finMesuree(11), outcome: { type: "cancelled" } }],
  ["issue inconnue", { ...finMesuree(11), outcome: {} }],
] as const)
  test(`le sous-fil ne justifie pas une réussite du même spécialiste après ${cause}`, async () => {
    await execution(racine, [depart(racine), finMesuree(11)]);
    await execution(a, [depart(a), fin]);
    await mesure(racine, 10, 1);
    await mesure(a, 10, 1);
    const charge = JSON.stringify({ chaine, run: racine.id, to: a.agent });
    await sql`INSERT INTO pg_temp.audit_events (actor_user_id,event_type,payload,created_at) VALUES
    (${personne},'agent.consulted',${charge}::text::jsonb,${debut}::timestamptz),
    (${personne},'agent.consultation_failed',${charge}::text::jsonb,${debut}::timestamptz)`;
    const partiel = await compteurs(sql, passage);
    expect(partiel.ecarts.consultations_sans_sous_fil).toBe(1);
    expect(partiel.etat).toBe("incomplet");
    expect(partiel.entree_observee).toBe(20);
    expect(partiel.sortie_observee).toBe(2);

    const autreFil = { ...b, agent: a.agent };
    await execution(autreFil, [
      depart(autreFil),
      { ...finMesuree(33), outcome: { type: "success" } },
    ]);
    await mesure(autreFil, 30, 3);
    const complet = await compteurs(sql, passage);
    expect(complet.ecarts.consultations_sans_sous_fil).toBe(0);
    expect(complet.etat).toBe("a_rapprocher_du_fournisseur");
    expect(complet.entree_observee).toBe(50);
    expect(complet.sortie_observee).toBe(5);
  });

async function registre(
  evenement: string,
  charge: unknown,
  date = debut,
  qui: string | null = personne,
) {
  await sql`INSERT INTO pg_temp.audit_events (actor_user_id, event_type, payload, created_at)
    VALUES (${qui}, ${evenement}, ${JSON.stringify(charge)}::text::jsonb, ${date}::timestamptz)`;
}

function routage(
  undecided: string | null,
  via: { mention?: boolean; nom?: boolean } = {},
) {
  return {
    chosen: "privé-collègue",
    reason: "privé-raison",
    fallback: undecided !== null,
    viaMention: via.mention === true,
    viaNameMatch: via.nom === true,
    candidates: ["privé-collègue", "privé-autre"],
    undecided,
  };
}

function decision(review?: Record<string, unknown>) {
  return {
    decidedBy: "policy",
    bot: "privé-chef",
    tool: "privé-outil",
    outcome: {
      behaviour: "ask",
      source: review ? "auto_review" : "default",
      reason: "privé-motif",
      ...(review
        ? {
            review: {
              verdict: "needs_approval",
              preApproved: false,
              reason: "privé-motif",
              ...review,
            },
          }
        : {}),
    },
    call: { runId: racine.id, toolCallId: "privé-appel" },
  };
}

test("les appels annexes sans jetons se comptent à part, sûrs ou incertains, sans changer la demande", async () => {
  await execution(racine, [depart(racine), finMesuree(110)]);
  await mesure(racine, 100, 10);
  // Routage : le modèle a répondu (sûr), aucune requête (mention, nom, un seul collègue),
  // ou l'appel a levé sans dire s'il était parti (incertain).
  for (const undecided of [null, "unparsed", "off-roster", "unconfident"])
    await registre("channel.routed", routage(undecided));
  await registre("channel.routed", routage(null, { mention: true }));
  await registre("channel.routed", routage(null, { nom: true }));
  await registre("channel.routed", routage("one-candidate"));
  await registre("channel.routed", routage("unreachable"));
  await registre("channel.routed", { chosen: "privé-collègue" });
  // Une ligne sans viaMention ni viaNameMatch ne prouve pas qu'aucun collègue n'était nommé.
  await registre("channel.routed", {
    chosen: "privé-collègue",
    undecided: null,
  });
  // Choix des outils, passe un.
  for (const reason of [
    "selected",
    "nothing-chosen",
    "under-floor",
    "nothing-declared",
    "unavailable",
  ])
    await registre("mcp.tools_discovered", {
      bot: "privé-chef",
      reason,
      granted: 20,
      offered: 20,
      skills: [],
    });
  // Relecture automatique : lue, lue mais fermée sur un échec, ou aucune relecture.
  await registre("approval.evaluated", decision({}));
  await registre("approval.evaluated", decision({ failedClosed: true }));
  await registre("approval.evaluated", decision());
  await registre("approval.evaluated", { decidedBy: "policy" });
  // Une relecture qui n'est pas un objet ne dit pas si le modèle a répondu.
  await registre("approval.evaluated", {
    ...decision(),
    outcome: { ...decision().outcome, review: "privé-relecture" },
  });
  // Ni un tiers, ni avant ou après la période, ni un autre événement.
  await registre("channel.routed", routage(null), debut, "tiers");
  await registre(
    "mcp.tools_discovered",
    { reason: "selected" },
    "2026-12-01T10:00:00Z",
  );
  await registre("approval.evaluated", decision({}), fin);
  await registre("agent.handoff_offered", { reason: "selected" });

  const r = await compteurs(sql, passage);
  expect(r.appels_annexes_sans_jetons).toEqual({
    routage: { surs: 4, incertains: 3 },
    choix_des_outils: { surs: 2, incertains: 1 },
    relecture_automatique: { surs: 1, incertains: 3 },
  });
  expect(r.executions).toBe(1);
  expect(r.lignes).toBe(1);
  expect(r.entree_observee).toBe(100);
  expect(r.sortie_observee).toBe(10);
  expect(r.ecarts.traces_hors_periode).toBe(0);
  expect(r.etat).toBe("a_rapprocher_du_fournisseur");
  expect(JSON.stringify(r)).not.toContain("privé-");
});

test("sans trace au registre, aucun appel annexe n'est compté, et le titre reste à part", async () => {
  await execution(racine, [depart(racine), finMesuree(110)]);
  await mesure(racine, 100, 10);
  await mesure({ ...racine, id: "titre", agent: "channel.summary" }, 100, 5);
  const r = await compteurs(sql, passage);
  expect(r.appels_annexes_sans_jetons).toEqual({
    routage: { surs: 0, incertains: 0 },
    choix_des_outils: { surs: 0, incertains: 0 },
    relecture_automatique: { surs: 0, incertains: 0 },
  });
  expect(r.lignes_titre_a_part).toBe(1);
  expect(r.entree_observee).toBe(100);
});

test("sur une instance à administrateur unique, le routage inscrit sans personne lui revient, à lui seul", async () => {
  const admin = {
    ...passage,
    personne: ADMINISTRATEUR_UNIQUE,
    fil: "privé-fil-admin",
  };
  const premier = { fil: admin.fil, id: admin.execution, agent: "privé-chef" };
  await sql`INSERT INTO pg_temp.local_threads (id, owner_id, messages)
    VALUES (${admin.fil}, ${ADMINISTRATEUR_UNIQUE}, '[]')`;
  await execution(premier, [depart(premier, autre), finMesuree(110)]);
  await mesure(premier, 100, 10, "privé-modele", debut, ADMINISTRATEUR_UNIQUE);
  await execution(racine, [depart(racine), finMesuree(110)]);
  await mesure(racine, 100, 10);
  // Ce que routing/service.ts écrit pour l'administrateur unique : aucune personne.
  await registre("channel.routed", routage(null), debut, null);
  await registre("channel.routed", routage("unreachable"), debut, null);
  await registre("channel.routed", routage(null), fin, null);
  // Le routage d'une autre personne nommée, dans la période, n'est pas le sien.
  await registre("channel.routed", routage(null), debut, "tiers");
  // Les autres appels annexes portent toujours la personne : une ligne sans elle n'est à personne.
  await registre("mcp.tools_discovered", { reason: "selected" }, debut, null);
  await registre("approval.evaluated", decision({}), debut, null);

  const r = await compteurs(sql, admin);
  expect(r.appels_annexes_sans_jetons).toEqual({
    routage: { surs: 1, incertains: 1 },
    choix_des_outils: { surs: 0, incertains: 0 },
    relecture_automatique: { surs: 0, incertains: 0 },
  });
  expect(r.entree_observee).toBe(100);
  expect(r.etat).toBe("a_rapprocher_du_fournisseur");
  const autrePersonne = await compteurs(sql, passage);
  expect(autrePersonne.appels_annexes_sans_jetons.routage).toEqual({
    surs: 0,
    incertains: 0,
  });
});

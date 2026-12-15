// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { SQL } from "bun";
import { ADMINISTRATEUR_UNIQUE } from "./mesures";

// Sur un banc réservé à une demande. Les bornes sont prises avant l'envoi
// et après le dernier compteur enregistré, titre compris. Ne pas prendre
// le dernier fil d'une personne pour sa demande, ni rapprocher par heure.
type Passage = Record<
  "personne" | "fil" | "execution" | "debut" | "fin",
  string
> & { reprises?: string[] };
// Les bornes de clock_timestamp() ont jusqu'à six décimales. Date.parse
// perdrait les microsecondes et accepterait le 31 février par normalisation.
function instant(utc: string) {
  const match = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,6}))?Z$/.exec(utc);
  const seconde = match?.[1];
  if (
    !seconde ||
    seconde.startsWith("0000-") ||
    !Number.isFinite(Date.parse(utc)) ||
    new Date(utc).toISOString().slice(0, 19) !== seconde
  )
    throw new Error("Passage invalide.");
  return seconde + (match?.[2] ?? "").padEnd(6, "0");
}

function identifiant(valeur: unknown) {
  return (
    typeof valeur === "string" && valeur.trim() !== "" && valeur.length <= 512
  );
}

function lirePassage(x: unknown) {
  const cles = ["personne", "fil", "execution", "debut", "fin"] as const;
  const p = x as Passage;
  if (!p || typeof p !== "object") throw new Error("Passage invalide.");
  const avecReprises = Object.hasOwn(p, "reprises");
  const reprises = avecReprises ? p.reprises : [];
  if (
    Object.keys(p).length !== cles.length + Number(avecReprises) ||
    !cles.every((k) => Object.hasOwn(p, k) && identifiant(p[k])) ||
    !Array.isArray(reprises) ||
    !reprises.every(identifiant) ||
    instant(p.debut) >= instant(p.fin)
  )
    throw new Error("Passage invalide.");
  const departs = [p.execution, ...reprises];
  if (new Set(departs).size !== departs.length)
    throw new Error("Passage invalide.");
  return { ...p, departs };
}

function nombre(n: unknown) {
  const x = Number(n);
  if (!Number.isSafeInteger(x) || x < 0 || n == null)
    throw new Error("Compteur illisible.");
  return x;
}

/**
 * #1045. Une seule lecture, sur le même instantané PostgreSQL. Ni les messages,
 * ni les événements, ni les identifiants ne sortent de la requête.
 * Une exécution admet plusieurs lignes de consommation et une seule chaîne.
 * Les événements relayés n'ajoutent ni exécution ni jetons.
 */
export async function compteurs(sql: SQL, entree: unknown) {
  const p = lirePassage(entree);
  const [r] = await sql`
    WITH historique AS (
      SELECT t.id AS fil, r.run_id, r.agent_id,
        max(e #>> '{input,forwardedProps,escouadeSousFil,parent}') AS parent,
        r.created_at >= ${p.debut}::timestamptz AND r.created_at < ${p.fin}::timestamptz AS dans_periode,
        CASE WHEN count(*) FILTER (WHERE e IS NOT NULL) = 1
              AND max(e #>> '{input,forwardedProps,escouadeChaine}')
                  ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
             THEN max(e #>> '{input,forwardedProps,escouadeChaine}') END AS chaine
      FROM local_threads t
      JOIN local_thread_runs r ON r.thread_id = t.id
      LEFT JOIN LATERAL jsonb_array_elements(r.events) e
        ON e->>'type' = 'RUN_STARTED' AND e->>'threadId' = t.id
        AND e->>'runId' = r.run_id AND coalesce(e->>'subagentRunId','') = ''
      WHERE t.owner_id = ${p.personne}
      GROUP BY t.id, r.run_id, r.agent_id, r.created_at
    ), executions AS (
      SELECT * FROM historique WHERE dans_periode
    ), departs AS (
      -- Le banc désigne chaque reprise après connexion par son exécution.
      -- Plusieurs départs peuvent partager leur chaîne. IN ne la compte qu'une fois.
      SELECT min(chaine) AS chaine FROM executions
      WHERE fil = ${p.fil} AND run_id IN ${sql(p.departs)}
      GROUP BY run_id HAVING count(*) = 1 AND count(chaine) = 1
    ), lignes AS (
      SELECT c.*, e.chaine, e.dans_periode AS execution_dans_periode,
        c.created_at >= ${p.debut}::timestamptz AND c.created_at < ${p.fin}::timestamptz AS dans_periode
      FROM consommation_jetons c
      LEFT JOIN historique e ON e.fil = c.thread_id AND e.run_id = c.run_id AND e.agent_id = c.agent_id
      WHERE c.user_id = ${p.personne}
    ), titres AS (
      -- Chaque tentative a sa propre exécution. Le titre concerne le fil, sans
      -- preuve du tour qui l'a déclenché. Il reste hors des sommes de la chaîne.
      SELECT * FROM lignes WHERE dans_periode AND thread_id = ${p.fil}
        AND agent_id = 'channel.summary'
    ), retenues AS (
      SELECT *, count(*) OVER (PARTITION BY thread_id, run_id, agent_id, fournisseur, modele) AS repetitions
      FROM lignes WHERE dans_periode AND execution_dans_periode
        AND chaine IN (SELECT chaine FROM departs) AND agent_id <> 'channel.summary'
    ), fins AS (
      -- Si un pas manque, le toolkit garde les jetons connus sans total.
      -- Vérifier la fin de chaque exécution, sans additionner ses jetons à ceux de la table.
      SELECT x.fil, x.run_id, count(f) AS nb,
        -- AG-UI permet aussi une fin sans outcome. Dès qu'il est présent,
        -- seule la réussite explicite convient, pas l'attente de validation.
        bool_and(f->>'type' = 'RUN_FINISHED' AND
          (NOT (f ? 'outcome') OR f #>> '{outcome,type}' = 'success')) AS reussite,
        jsonb_agg(f->'usage')->0 AS usage
      FROM executions x JOIN local_thread_runs r ON r.thread_id=x.fil AND r.run_id=x.run_id
      LEFT JOIN LATERAL jsonb_array_elements(r.events) f
        ON f->>'type' IN ('RUN_FINISHED', 'RUN_ERROR') AND coalesce(f->>'subagentRunId','') = ''
        AND coalesce(f->>'runId', x.run_id) = x.run_id AND coalesce(f->>'threadId', x.fil) = x.fil
      WHERE x.chaine IN (SELECT chaine FROM departs)
      GROUP BY x.fil, x.run_id
    ), totaux AS (
      SELECT fil, run_id, count(*) AS nb,
        sum(CASE WHEN jsonb_typeof(u->'totalTokens') = 'number'
          THEN (u->>'totalTokens')::numeric END) AS total
      FROM fins CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN nb = 1 AND jsonb_typeof(usage) = 'array' THEN usage ELSE '[]' END) u
      GROUP BY fil, run_id
      HAVING bool_and(coalesce(jsonb_typeof(u->'totalTokens') = 'number', false))
    ), consultations AS (
      SELECT payload->>'chaine' AS chaine, payload->>'run' AS depart, payload->>'to' AS specialiste, event_type,
        created_at >= ${p.debut}::timestamptz AND created_at < ${p.fin}::timestamptz AS dans_periode
      FROM audit_events WHERE actor_user_id = ${p.personne}
        AND payload->>'chaine' IN (SELECT chaine FROM departs)
        AND event_type IN ('agent.consulted', 'agent.consultation_failed')
    ), attendues AS (
      -- Un refus peut précéder tout appel. Une consultation réussie doit en
      -- revanche avoir laissé un sous-fil distinct pour le bon spécialiste.
      SELECT c.chaine, p.fil, c.specialiste, count(*) AS nb
      FROM consultations c LEFT JOIN executions p ON p.run_id=c.depart
        AND p.chaine = c.chaine
      WHERE c.dans_periode AND c.event_type='agent.consulted'
      GROUP BY c.chaine, p.fil, c.specialiste
    ), trouvees AS (
      SELECT chaine, parent, agent_id, count(DISTINCT fil) AS nb
      FROM executions JOIN fins USING (fil,run_id)
      WHERE fins.nb = 1 AND fins.reussite AND chaine IN (SELECT chaine FROM departs)
        AND parent <> fil AND fil <> ${p.fil}
      GROUP BY chaine, parent, agent_id
    ), annexes AS (
      -- Les appels au modèle hors du tour que le produit ne compte pas en jetons. Seul le registre
      -- en garde une ligne, sans fil ni chaîne pour le routage et le choix des outils : la personne
      -- et la période suffisent sur un banc réservé. Une ligne prouve un appel (« sur »), aucun, ou
      -- ne permet pas de le dire (« incertain ») : une erreur avant l'envoi ressemble à un refus.
      SELECT event_type, CASE
        WHEN event_type = 'channel.routed' THEN CASE
          WHEN payload->'viaMention' = 'true' OR payload->'viaNameMatch' = 'true'
            OR payload->>'undecided' = 'one-candidate' THEN 'aucun'
          WHEN payload->'viaMention' = 'false' AND payload->'viaNameMatch' = 'false'
            AND (jsonb_typeof(payload->'undecided') = 'null'
              OR payload->>'undecided' IN ('unparsed', 'off-roster', 'unconfident')) THEN 'sur'
          ELSE 'incertain' END
        WHEN event_type = 'mcp.tools_discovered' THEN CASE
          WHEN payload->>'reason' IN ('selected', 'nothing-chosen') THEN 'sur'
          WHEN payload->>'reason' IN ('under-floor', 'nothing-declared') THEN 'aucun'
          ELSE 'incertain' END
        ELSE CASE
          WHEN jsonb_typeof(payload->'outcome') IS DISTINCT FROM 'object' THEN 'incertain'
          WHEN payload #> '{outcome,review}' IS NULL THEN 'aucun'
          WHEN jsonb_typeof(payload #> '{outcome,review}') <> 'object'
            OR payload #> '{outcome,review,failedClosed}' = 'true' THEN 'incertain'
          ELSE 'sur' END
      END AS appel
      FROM audit_events WHERE (actor_user_id = ${p.personne}
          -- Le routage n'inscrit pas l'administrateur unique (DEV_ACTOR_EMAIL, routing/service.ts) :
          -- sa ligne n'a pas de personne. Elle n'est à lui que sur une instance à administrateur unique.
          OR (${p.personne === ADMINISTRATEUR_UNIQUE}::boolean AND actor_user_id IS NULL
            AND event_type = 'channel.routed'))
        AND created_at >= ${p.debut}::timestamptz AND created_at < ${p.fin}::timestamptz
        AND event_type IN ('channel.routed', 'mcp.tools_discovered', 'approval.evaluated')
    )
    SELECT
      (SELECT count(*) FROM departs) AS racines,
      (SELECT count(*) FROM executions WHERE chaine IN (SELECT chaine FROM departs)) AS executions,
      (SELECT count(*) FROM executions WHERE chaine IS NULL) AS sans_chaine,
      (SELECT count(*) FROM executions WHERE chaine NOT IN (SELECT chaine FROM departs)) AS hors_chaine,
      (SELECT count(*) FROM executions e WHERE e.chaine IN (SELECT chaine FROM departs)
         AND NOT EXISTS (SELECT 1 FROM retenues c WHERE c.thread_id = e.fil
            AND c.run_id = e.run_id AND c.agent_id = e.agent_id)) AS sans_compteur,
      (SELECT count(*) FROM (
          SELECT thread_id, run_id, count(*) AS nb, sum(jetons_entree::bigint + jetons_sortie) AS total
          FROM retenues GROUP BY thread_id, run_id
        ) c LEFT JOIN totaux t ON t.fil = c.thread_id AND t.run_id = c.run_id
        WHERE t.nb IS DISTINCT FROM c.nb OR t.total IS DISTINCT FROM c.total) AS sans_total,
      (SELECT count(*) FROM lignes WHERE dans_periode AND (chaine IS NULL OR NOT execution_dans_periode)
        AND agent_id <> 'channel.summary') AS non_attribuees,
      (SELECT count(*) FROM titres) AS lignes_titre,
      (SELECT count(*) = count(DISTINCT run_id) AND count(*) FILTER (
          WHERE mesure <> 'mesure' OR mesure_partielle IS NOT FALSE
             OR jetons_entree IS NULL OR jetons_sortie IS NULL
        ) = 0 FROM titres) AS titres_complets,
      (SELECT coalesce(sum(jetons_entree), 0) FROM titres) AS entree_titre,
      (SELECT coalesce(sum(jetons_sortie), 0) FROM titres) AS sortie_titre,
      (SELECT count(*) FROM consultations WHERE dans_periode) AS consultations,
      (SELECT count(*) FROM annexes WHERE event_type = 'channel.routed' AND appel = 'sur') AS routage_surs,
      (SELECT count(*) FROM annexes WHERE event_type = 'channel.routed' AND appel = 'incertain') AS routage_incertains,
      (SELECT count(*) FROM annexes WHERE event_type = 'mcp.tools_discovered' AND appel = 'sur') AS choix_surs,
      (SELECT count(*) FROM annexes WHERE event_type = 'mcp.tools_discovered' AND appel = 'incertain') AS choix_incertains,
      (SELECT count(*) FROM annexes WHERE event_type = 'approval.evaluated' AND appel = 'sur') AS relecture_surs,
      (SELECT count(*) FROM annexes WHERE event_type = 'approval.evaluated' AND appel = 'incertain') AS relecture_incertains,
      (SELECT coalesce(sum(greatest(a.nb - coalesce(t.nb, 0), 0)), 0)
         FROM attendues a LEFT JOIN trouvees t ON t.chaine = a.chaine AND t.parent = a.fil
            AND t.agent_id = a.specialiste) AS manquantes,
      (SELECT count(*) FROM historique WHERE NOT dans_periode AND chaine IN (SELECT chaine FROM departs))
        + (SELECT count(*) FROM lignes WHERE NOT dans_periode AND chaine IN (SELECT chaine FROM departs))
        + (SELECT count(*) FROM consultations WHERE NOT dans_periode) AS hors_periode,
      count(*) AS lignes,
      count(DISTINCT (fournisseur,modele)) FILTER (WHERE mesure='mesure'
        AND btrim(fournisseur) <> '' AND btrim(modele) <> '') AS modeles,
      count(*) FILTER (WHERE mesure <> 'mesure' OR mesure_partielle IS TRUE OR jetons_entree IS NULL OR jetons_sortie IS NULL
        OR coalesce(btrim(fournisseur),'') = '' OR coalesce(btrim(modele),'') = '') AS incompletes,
      count(*) FILTER (WHERE repetitions > 1) AS ambigues,
      sum(jetons_entree) FILTER (WHERE mesure='mesure') AS entree,
      sum(jetons_sortie) FILTER (WHERE mesure='mesure') AS sortie
    FROM retenues`;
  if (!r || nombre(r.racines) !== p.departs.length)
    throw new Error("Chaîne absente ou ambiguë.");
  const ecarts = {
    executions_sans_chaine: nombre(r.sans_chaine),
    executions_hors_chaine: nombre(r.hors_chaine),
    executions_sans_compteur: nombre(r.sans_compteur),
    consultations_sans_sous_fil: nombre(r.manquantes),
    lignes_non_attribuees: nombre(r.non_attribuees),
    executions_sans_total_concordant: nombre(r.sans_total),
    lignes_incompletes: nombre(r.incompletes),
    lignes_ambigues: nombre(r.ambigues),
    traces_hors_periode: nombre(r.hors_periode),
  };
  return {
    executions: nombre(r.executions),
    consultations_terminees: nombre(r.consultations),
    lignes: nombre(r.lignes),
    modeles: nombre(r.modeles),
    lignes_titre_a_part: nombre(r.lignes_titre),
    entree_titre_a_part: r.titres_complets ? nombre(r.entree_titre) : null,
    sortie_titre_a_part: r.titres_complets ? nombre(r.sortie_titre) : null,
    // Hors des sommes et de l'état, comme le titre. Leurs jetons ne sont relevés nulle part ici.
    // Un routage sûr peut cacher une seconde requête : le modèle du déploiement après une erreur
    // HTTP de ROUTER_MODEL. Le choix des outils et la relecture n'en font qu'une.
    appels_annexes_sans_jetons: {
      routage: {
        surs: nombre(r.routage_surs),
        incertains: nombre(r.routage_incertains),
      },
      choix_des_outils: {
        surs: nombre(r.choix_surs),
        incertains: nombre(r.choix_incertains),
      },
      relecture_automatique: {
        surs: nombre(r.relecture_surs),
        incertains: nombre(r.relecture_incertains),
      },
    },
    entree_observee:
      ecarts.lignes_ambigues || r.entree === null ? null : nombre(r.entree),
    sortie_observee:
      ecarts.lignes_ambigues || r.sortie === null ? null : nombre(r.sortie),
    ecarts,
    // Les lignes mesurées elles-mêmes peuvent ne couvrir qu'une partie des pas.
    etat: Object.values(ecarts).some(Boolean)
      ? "incomplet"
      : "a_rapprocher_du_fournisseur",
  };
}

if (import.meta.main) {
  let sql: SQL | undefined;
  try {
    const url = process.env.TEST_DATABASE_URL;
    if (!url || !/^postgres(ql)?:$/.test(new URL(url).protocol))
      throw new Error();
    sql = new SQL({ url, max: 1 });
    const resultat = await compteurs(sql, await Bun.stdin.json());
    console.log(JSON.stringify(resultat, null, 2));
  } catch {
    // Ne jamais recopier l'erreur brute de connexion ni les arguments.
    console.error(
      "Relevé impossible. Vérifiez la base de test, la période et les exécutions indiquées.",
    );
    process.exitCode = 1;
  } finally {
    await sql?.close({ timeout: 5 }).catch(() => {});
  }
}

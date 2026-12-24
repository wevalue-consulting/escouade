// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de l'apprentissage (`docs/souverainete/apprentissage.md`, section 12). Chacun retire un
 * contrôle d'une des quatre garanties : jamais de proposition à partir des conversations d'autrui,
 * jamais de partage sans la validation d'un admin, le refus est respecté, aucun appel sortant autre
 * que le modèle configuré. Depuis le câblage (#61), une cinquième : une compétence apprise ne sert
 * que dans les runs de sa personne, et la boucle tient ses coûts (section 5 : livraison, menu,
 * montage, passe et coûts).
 *
 *   cd server && TEST_DATABASE_URL=... bun scripts/mutants-apprentissage.ts
 *   cd server && bun scripts/mutants-apprentissage.ts --ancres   # les ancres seules, sans test
 *
 * Un mutant modifie un ou plusieurs passages, lance les suites de l'apprentissage, puis remet les
 * fichiers tels qu'ils étaient, octet pour octet. Il est tué quand une suite échoue. Le script sort en
 * erreur si une ancre n'apparaît pas exactement une fois, si les suites échouent sans mutant, ou si
 * un mutant survit. Il exige `TEST_DATABASE_URL` : presque tout se mesure sur la suite d'intégration.
 * Les suites tournent avec le bun qui lance le script (`process.execPath`), un seul processus à la
 * fois, avec la borne du banc commun (#364 : dix minutes, ou dix fois la durée de la suite sans
 * mutant) : une suite qui ne finit pas est arrêtée avec son groupe de processus et compte comme un
 * échec, donc le mutant comme tué, et la passe de référence comme ratée.
 *
 * Le test de sortie réseau (`egress-apprentissage.integration.test.ts`) n'en fait pas partie : il
 * démarre le serveur complet, trop long pour être rejoué à chaque mutant.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  avecLesFichiersMutes,
  bilanDesMutants,
  type Jugement,
  jugerLeLancement,
  jugerLesSuites,
  lancerSuite,
  ligneDuJugement,
  mutantsDemandes,
  sansEchec,
  type Verdict,
  verifierLesTextes,
} from "./support/mutants";

const SERVER = join(import.meta.dir, "..");
/** Chaque suite, lancée de son dossier : `server/` et `app/` ont chacun leur `bunfig.toml`. */
const SUITES: { dossier: string; fichiers: string[] }[] = [
  {
    dossier: SERVER,
    fichiers: [
      "tests/apprentissage.integration.test.ts",
      "tests/apprentissage-unitaire.test.ts",
      "tests/apprentissage-cablage.integration.test.ts",
      "tests/apprentissage-cablage.test.ts",
      "tests/apprentissage-livraison.test.ts",
      "tests/apprentissage-balayage.integration.test.ts",
    ],
  },
  {
    dossier: join(SERVER, "..", "app"),
    fichiers: ["tests/apprentissage-menu.test.tsx"],
  },
];

type Modification = { file: string; from: string; to: string };
type Mutant = { name: string; edits: Modification[] };

const STORE = "src/apprentissage/store.ts";
const ANALYSE = "src/apprentissage/analyse.ts";
const ROUTES = "src/apprentissage/routes.ts";
const MODELE = "src/apprentissage/modele.ts";
const CONFIG = "src/apprentissage/config.ts";
const SKILLS = "src/plugins/plugin-store/skills.ts";
const GRANT_ROUTES = "src/plugins/route-groups/grants.ts";
const GRANT_STORE = "src/plugins/plugin-store/grants.ts";
const LIVRAISON = "src/apprentissage/livraison.ts";
const CABLAGE = "src/apprentissage/cablage.ts";
const RESOLVEUR = "src/agents/agent-resolver.ts";
const COPILOT = "src/copilot.ts";
const APP = "src/app.ts";
const MENU_APP = "../app/src/lib/plugins/skill-commands.ts";
const ROUTAGE = "src/routing/service.ts";
const INDEX = "src/index.ts";

const MUTANTS: Mutant[] = [
  {
    name: "1. Prise sans contrôle du propriétaire (filtre owner_id retiré)",
    edits: [
      {
        file: STORE,
        from: `\${filtre.userId ? sql\`AND t.owner_id = \${filtre.userId}\` : sql\`\`}`,
        to: "",
      },
    ],
  },
  {
    name: "1. Canaux à plusieurs membres acceptés",
    edits: [
      {
        file: STORE,
        from: "AND (SELECT count(*) FROM channel_memberships cm WHERE cm.channel_id = c.id) = 1",
        to: "",
      },
    ],
  },
  {
    name: "1. Membre unique sans vérifier que c'est le propriétaire",
    edits: [
      {
        file: STORE,
        from: `AND EXISTS (
            SELECT 1 FROM channel_memberships cm
            WHERE cm.channel_id = c.id AND cm.user_id = t.owner_id
          )`,
        to: "AND true",
      },
    ],
  },
  {
    name: "1. Correspondance sans vérifier qu'elle est celle du propriétaire",
    edits: [
      {
        file: STORE,
        from: `ON \${CT.threadId} = t.id AND \${CT.userId} = t.owner_id`,
        to: `ON \${CT.threadId} = t.id`,
      },
    ],
  },
  {
    name: "1. Analyse notée au nom de l'offre, sans relire la personne",
    edits: [
      {
        file: ANALYSE,
        from: "if (!conversation || conversation.userId !== userId) {",
        to: "if (!conversation) {",
      },
      {
        file: STORE,
        from: `\${filtre.userId ? sql\`AND t.owner_id = \${filtre.userId}\` : sql\`\`}`,
        to: "",
      },
    ],
  },
  {
    name: "1. IDOR : accepter sans contrôle d'appartenance",
    edits: [
      {
        file: STORE,
        from: `            and(
              eq(apprentissagePropositions.id, id),
              eq(apprentissagePropositions.userId, actor.id),
            ),`,
        to: "eq(apprentissagePropositions.id, id),",
      },
    ],
  },
  {
    name: "1. IDOR : lire les demandes de partage de tout le monde",
    edits: [
      {
        file: STORE,
        from: ".where(eq(apprentissagePartages.demandeurId, userId))",
        to: ".where(undefined)",
      },
    ],
  },
  {
    name: "1. IDOR : retirer la demande de partage d'autrui",
    edits: [
      {
        file: STORE,
        from: `            eq(apprentissagePartages.demandeurId, userId),
            eq(apprentissagePartages.statut, "demandee"),`,
        to: '            eq(apprentissagePartages.statut, "demandee"),',
      },
    ],
  },
  {
    name: "1. IDOR : refuser sans contrôle d'appartenance",
    edits: [
      {
        file: STORE,
        from: `            eq(apprentissagePropositions.id, id),
            eq(apprentissagePropositions.userId, userId),
            eq(apprentissagePropositions.statut, "en_attente"),`,
        to: `            eq(apprentissagePropositions.id, id),
            eq(apprentissagePropositions.statut, "en_attente"),`,
      },
    ],
  },
  {
    name: "1. IDOR : lire les propositions de tout le monde",
    edits: [
      {
        file: STORE,
        from: `            eq(apprentissagePropositions.userId, userId),
            or(
              eq(apprentissagePropositions.statut, "en_attente"),`,
        to: `            or(
              eq(apprentissagePropositions.statut, "en_attente"),`,
      },
    ],
  },
  {
    name: "1. Livraison : compétences apprises d'autrui servies",
    edits: [
      {
        file: STORE,
        from: `            eq(skills.ownerUserId, userId),
            eq(skills.origin, "apprentissage"),`,
        to: '            eq(skills.origin, "apprentissage"),',
      },
    ],
  },
  {
    name: "2. Ligne d'instance écrite dès la demande",
    edits: [
      {
        file: STORE,
        from: '      await auditer(actor, "apprentissage_partage_demande", slug, {',
        to: `      await database.update(skills).set({ ownerUserId: null }).where(eq(skills.slug, slug));
      await auditer(actor, "apprentissage_partage_demande", slug, {`,
      },
    ],
  },
  {
    name: "2. Demande d'une compétence d'autrui acceptée",
    edits: [
      {
        file: STORE,
        from: "if (!skill || skill.ownerUserId !== actor.id)",
        to: "if (!skill)",
      },
    ],
  },
  {
    name: "2. requireAdmin retiré de la validation",
    edits: [
      {
        file: ROUTES,
        from: `  app.post("/admin/partages/:id/valider", async (context) => {
    const refus = requireAdmin(context) ?? sansPartage(context);`,
        to: `  app.post("/admin/partages/:id/valider", async (context) => {
    const refus = sansPartage(context);`,
      },
    ],
  },
  {
    name: "2. requireAdmin retiré de la liste des demandes",
    edits: [
      {
        file: ROUTES,
        from: `  app.get("/admin/partages", async (context) => {
    const refus = requireAdmin(context) ?? sansPartage(context);`,
        to: `  app.get("/admin/partages", async (context) => {
    const refus = sansPartage(context);`,
      },
    ],
  },
  {
    name: "2. Texte relu dans skills au lieu de la demande",
    edits: [
      {
        file: STORE,
        from: `                ownerUserId: null,
                title: texte.titre,
                summary: texte.resume,
                instructions: texte.consignes,`,
        to: "                ownerUserId: null,",
      },
    ],
  },
  {
    name: "2. Propriétaire gardé à la validation",
    edits: [
      {
        file: STORE,
        from: `                ownerUserId: null,
                title: texte.titre,`,
        to: "                title: texte.titre,",
      },
    ],
  },
  {
    name: "2. Provenance exposée à l'admin",
    edits: [
      {
        file: STORE,
        from: `          nom: users.name,
          email: users.email,
        })
        .from(apprentissagePartages)`,
        to: `          nom: users.name,
          email: users.email,
          fil: sql<string | null>\`(SELECT p.thread_id FROM apprentissage_propositions p WHERE p.skill_slug = \${apprentissagePartages.skillSlug} LIMIT 1)\`,
        })
        .from(apprentissagePartages)`,
      },
      {
        file: STORE,
        from: `return rows.map(({ demande, nom, email }) => ({
        ...vueDemande(demande),`,
        to: `return rows.map(({ demande, nom, email, fil }) => ({
        ...vueDemande(demande),
        fil,`,
      },
    ],
  },
  {
    name: "2. Filtre de visibilité admin retiré (listSkills)",
    edits: [
      {
        file: SKILLS,
        from: `              eq(skills.ownerUserId, actor.id),
              ne(skills.origin, "apprentissage"),`,
        to: `              eq(skills.ownerUserId, actor.id),
              ne(skills.origin, "jamais"),`,
      },
    ],
  },
  {
    name: "2. Une correction repasse la compétence apprise en « yours »",
    edits: [
      {
        file: SKILLS,
        from: `origin: sql\`CASE WHEN \${skills.origin} = 'apprentissage' THEN 'apprentissage' ELSE \${input.origin ?? "yours"} END\`,`,
        to: 'origin: input.origin ?? "yours",',
      },
    ],
  },
  {
    name: "2. Un admin pose une compétence apprise non partagée sur un Bot",
    edits: [
      {
        file: GRANT_ROUTES,
        from: `      const refusApprise = await apprise();
      if (refusApprise) return refusApprise;
`,
        to: "",
      },
    ],
  },
  {
    name: "2. La propriétaire pose sa compétence apprise sur son propre Bot (lue ensuite par GET /for)",
    edits: [
      {
        file: GRANT_ROUTES,
        from: `    const refusApprise = await apprise();
    if (refusApprise) return refusApprise;

    const botOwner`,
        to: "    const botOwner",
      },
    ],
  },
  {
    name: "2. Oracle : un autre que la propriétaire apprend que la commande est apprise",
    edits: [
      {
        file: GRANT_ROUTES,
        from: `    const owner = await store.skillOwner(ref);
    if (owner === undefined)`,
        to: `    const avant = await apprise();
    if (avant) return avant;
    const owner = await store.skillOwner(ref);
    if (owner === undefined)`,
      },
    ],
  },
  {
    name: "2. GET /for lit une compétence apprise non partagée (accord posé hors des routes)",
    edits: [
      {
        file: GRANT_STORE,
        from: 'ne(skills.origin, "apprentissage"),',
        to: 'ne(skills.origin, "jamais"),',
      },
    ],
  },
  {
    name: "2. Accord resté sur une commande, hérité à l'acceptation",
    edits: [
      {
        file: STORE,
        from: `        await transaction
          .delete(pluginGrants)
          .where(
            and(eq(pluginGrants.kind, "skill"), eq(pluginGrants.ref, pris)),
          );
`,
        to: "",
      },
    ],
  },
  {
    name: "2. Course : la correction n'est pas relue à l'écriture",
    edits: [
      {
        file: SKILLS,
        from: `          ...(input.editableBy
            ? { setWhere: modifiablePar(input.editableBy) }
            : {}),
`,
        to: "",
      },
    ],
  },
  {
    name: "2. Course : la suppression n'est pas relue à l'écriture",
    edits: [
      {
        file: SKILLS,
        from: "editableBy ? modifiablePar(editableBy) : undefined,",
        to: "undefined,",
      },
    ],
  },
  {
    name: "2. Un admin récrit ou supprime la compétence apprise d'autrui",
    edits: [
      {
        file: SKILLS,
        from: `    ? or(
        ne(skills.origin, "apprentissage"),
        isNull(skills.ownerUserId),
        eq(skills.ownerUserId, editeur.id),
      )
    : eq(skills.ownerUserId, editeur.id);`,
        to: `    ? undefined
    : eq(skills.ownerUserId, editeur.id);`,
      },
    ],
  },
  {
    name: "2. Outils déclarés par la personne gardés à la validation",
    edits: [
      {
        file: STORE,
        from: `        await transaction
          .delete(skillTools)
          .where(eq(skillTools.skillId, passee.id));
`,
        to: "",
      },
    ],
  },
  {
    name: "2. Demande retirée montrée à l'admin (magasin)",
    edits: [
      {
        file: STORE,
        from: 'ne(apprentissagePartages.statut, "retiree"),',
        to: 'ne(apprentissagePartages.statut, "jamais"),',
      },
    ],
  },
  {
    name: "2. Demande retirée montrée à l'admin (filtre de la route)",
    edits: [
      {
        file: ROUTES,
        from: 'const STATUTS: readonly StatutPartage[] = ["demandee", "validee", "refusee"];',
        to: 'const STATUTS: readonly StatutPartage[] = ["demandee", "validee", "refusee", "retiree"];',
      },
    ],
  },
  {
    name: "2. Commande non relue à la demande",
    edits: [
      {
        file: STORE,
        from: "const alertes = await relireTexte(texte, slug);",
        to: "const alertes = await relireTexte(texte);",
      },
    ],
  },
  {
    name: "2. Commande non relue par la route de relecture",
    edits: [
      {
        file: ROUTES,
        from: "magasin.relire(aRelire, commande)",
        to: "magasin.relire(aRelire)",
      },
    ],
  },
  {
    name: "2. Commande inscrite au registre d'audit à l'acceptation",
    edits: [
      {
        file: STORE,
        from: `        "apprentissage_proposition_acceptee",
        id,
        { proposition: id },
        "apprentissage_proposition",`,
        to: `        "skill_installed",
        slug,
        { skill: slug },`,
      },
    ],
  },
  {
    name: "2. Identifiant hors forme envoyé à Postgres (500)",
    edits: [
      {
        file: ROUTES,
        from: "if (!UUID.test(id))",
        to: "if (false)",
      },
    ],
  },
  {
    name: "2. Refus de l'admin traité comme validation",
    edits: [
      {
        file: STORE,
        from: '      await auditer(admin, "apprentissage_partage_refuse", refusee.skillSlug, {',
        to: `      await database.update(skills).set({ ownerUserId: null }).where(eq(skills.slug, refusee.skillSlug));
      await auditer(admin, "apprentissage_partage_refuse", refusee.skillSlug, {`,
      },
    ],
  },
  {
    name: "2. La validation prend la compétence d'une autre personne sous la même commande",
    edits: [
      {
        file: STORE,
        from: `                  eq(skills.ownerUserId, demande.demandeurId),
`,
        to: "",
      },
    ],
  },
  {
    name: "2. La suppression d'une compétence laisse sa demande ouverte",
    edits: [
      {
        file: SKILLS,
        from: `        if (proprietaire)
`,
        to: `        if (false)
`,
      },
    ],
  },
  {
    name: "2. requireAdmin retiré du refus",
    edits: [
      {
        file: ROUTES,
        from: `  app.post("/admin/partages/:id/refuser", async (context) => {
    const refus = requireAdmin(context) ?? sansPartage(context);`,
        to: `  app.post("/admin/partages/:id/refuser", async (context) => {
    const refus = sansPartage(context);`,
      },
    ],
  },
  {
    name: "2. requireAdmin retiré de la consommation",
    edits: [
      {
        file: ROUTES,
        from: `  app.get("/admin/consommation", async (context) => {
    const refus = requireAdmin(context);`,
        to: `  app.get("/admin/consommation", async (context) => {
    const refus = undefined;`,
      },
    ],
  },
  {
    name: "3. Filtre serveur des refus retiré",
    edits: [
      {
        file: ANALYSE,
        from: "} else if (await magasin.dejaConnue(userId, proposee)) {",
        to: "} else if (false) {",
      },
    ],
  },
  {
    name: "3. Empreinte ignorée, commande seule comparée",
    edits: [
      {
        file: STORE,
        from: "eq(apprentissagePropositions.empreinte, cible),",
        to: "sql`false`,",
      },
    ],
  },
  {
    name: "3. Interrupteur non relu à la prise",
    edits: [
      {
        file: STORE,
        from: `        JOIN apprentissage_reglages r
          ON r.user_id = t.owner_id AND r.actif AND r.actif_depuis IS NOT NULL`,
        to: `        \${filtre.avecMessages ? sql\`LEFT JOIN apprentissage_reglages r ON false\` : sql\`JOIN apprentissage_reglages r ON r.user_id = t.owner_id AND r.actif AND r.actif_depuis IS NOT NULL\`}`,
      },
      {
        file: STORE,
        from: "AND t.updated_at > r.actif_depuis",
        to: `AND (\${filtre.avecMessages ? sql\`true\` : sql\`t.updated_at > r.actif_depuis\`})`,
      },
    ],
  },
  {
    name: "3. Activer sans reposer actif_depuis",
    edits: [
      {
        file: STORE,
        from: `? sql\`CASE WHEN \${apprentissageReglages.actif} THEN \${apprentissageReglages.actifDepuis} ELSE now() END\``,
        to: `? sql\`coalesce(\${apprentissageReglages.actifDepuis}, now() - interval '30 days')\``,
      },
      {
        file: STORE,
        from: "actifDepuis: actif ? sql`now()` : null,",
        to: "actifDepuis: actif ? sql`now() - interval '30 days'` : null,",
      },
    ],
  },
  {
    name: "3. Clé d'idempotence retirée (analyse déjà faite)",
    edits: [
      {
        file: STORE,
        from: `        AND NOT EXISTS (
          SELECT 1 FROM apprentissage_analyses a
          WHERE a.thread_id = k.thread_id
            AND a.messages_personne > k.nb - \${NOUVEAUX_MESSAGES_MIN}
        )`,
        to: "",
      },
    ],
  },
  {
    name: "3. Entretien : la commande gardée après 30 jours",
    edits: [
      {
        file: STORE,
        from: `          commande: null,
          skillSlug: null,
`,
        to: "",
      },
    ],
  },
  {
    name: "4. Titres connus envoyés hors de l'enveloppe",
    edits: [
      {
        file: MODELE,
        from: `      ? markUntrusted(
          titresConnus.map((titre) => \`- \${titre}\`).join("\\n"),
          "titres déjà connus",
        )`,
        to: `      ? titresConnus.map((titre) => \`- \${titre}\`).join("\\n")`,
      },
    ],
  },
  {
    name: "4. Appel vers une autre adresse",
    edits: [
      {
        file: MODELE,
        from: ": chatCompletionsUrl(environment),",
        to: ': "https://api.openai.com/v1/chat/completions",',
      },
    ],
  },
  {
    name: "4. Plafond de la personne ignoré",
    edits: [
      {
        file: STORE,
        from: `) < \${config.analysesParPersonne}`,
        to: ") < 1000000",
      },
    ],
  },
  {
    name: "4. Plafond de l'instance ignoré à l'offre",
    edits: [
      {
        file: ANALYSE,
        from: `  if ((await magasin.analysesDuJourInstance()) >= config.analysesParInstance)
    return 0;`,
        to: "",
      },
    ],
  },
  {
    name: "4. Plafond de l'instance ignoré à la prise",
    edits: [
      {
        file: ANALYSE,
        from: `      if (
        (await magasin.analysesDuJourInstance()) >= config.analysesParInstance
      ) {`,
        to: "      if (false) {",
      },
    ],
  },
  {
    name: "4. Échec final non noté (réanalysé et repayé après la purge)",
    edits: [
      {
        file: ANALYSE,
        from: "if (item.attempts >= TENTATIVES || coupe) {",
        to: "if (coupe) {",
      },
    ],
  },
  {
    name: "4. Instance coupée ignorée",
    edits: [
      {
        file: ANALYSE,
        from: "if (!config.actif || !options.modele) return 0;",
        to: "if (!options.modele) return 0;",
      },
      {
        file: ANALYSE,
        from: "if (!threadId || !userId || !config.actif || !modele) {",
        to: "if (!threadId || !userId || !modele) {",
      },
    ],
  },
  // --- 5. Le câblage (#61) : la livraison par personne, le menu, la passe et ses coûts ----------
  {
    name: "5. Livraison : un sous-agent traité en run de la personne",
    edits: [
      {
        file: LIVRAISON,
        from: "  if (contexte?.subagent) return false;\n",
        to: "",
      },
    ],
  },
  {
    name: "5. Livraison : un relais traité en run de la personne",
    edits: [
      {
        file: LIVRAISON,
        from: 'return !initiator || initiator.kind === "person";',
        to: 'return !initiator || initiator.kind === "person" || initiator.kind === "handoff";',
      },
    ],
  },
  {
    name: "5. Livraison : une tâche programmée ou un point de suivi traités en run de la personne",
    edits: [
      {
        file: LIVRAISON,
        from: 'return !initiator || initiator.kind === "person";',
        to: 'return !initiator || initiator.kind === "person" || initiator.kind === "routine";',
      },
    ],
  },
  {
    name: "5. Livraison : un objectif, la mémoire ou un run du serveur traités en run de la personne",
    edits: [
      {
        file: LIVRAISON,
        from: 'return !initiator || initiator.kind === "person";',
        to: 'return !initiator || initiator.kind !== "routine" && initiator.kind !== "handoff";',
      },
    ],
  },
  {
    name: "5. Livraison : le résolveur ne demande pas si c'est un run de la personne",
    edits: [
      {
        file: RESOLVEUR,
        from: `      estUnRunDeLaPersonne(context)
        ? deps.loadPersonalSkillsForActor?.(actor.id)
        : undefined,`,
        to: "      deps.loadPersonalSkillsForActor?.(actor.id),",
      },
    ],
  },
  {
    name: "5. Livraison : un collègue IA sur un agent externe reçoit les compétences apprises",
    edits: [
      {
        file: COPILOT,
        from: 'agent.type === "built_in" ? apprises : [],',
        to: "apprises,",
      },
    ],
  },
  {
    name: "5. Livraison : les compétences apprises dans la sélection des outils (consigne au modèle, registre)",
    edits: [
      {
        file: COPILOT,
        from: "skills = await selection.loadSkills(agent.id);",
        to: "skills = fusionnerCompetences(await selection.loadSkills(agent.id), apprises);",
      },
    ],
  },
  {
    name: "5. Livraison : la compétence apprise passe avant celle du collègue IA",
    edits: [
      {
        file: COPILOT,
        from: "const choisissables = fusionnerCompetences(skills, apprises);",
        to: "const choisissables = fusionnerCompetences(apprises, skills);",
      },
    ],
  },
  {
    name: "5. Livraison : une compétence apprise jamais choisie",
    edits: [
      {
        file: COPILOT,
        from: "pickedSkillGuidance(input, choisissables);",
        to: "pickedSkillGuidance(input, skills);",
      },
    ],
  },
  {
    name: "5. Menu : un collègue IA sur un agent externe propose les compétences apprises",
    edits: [
      {
        file: LIVRAISON,
        from: '    if (collegue?.type !== "built_in") return [];\n',
        to: "",
      },
    ],
  },
  {
    name: "5. Menu : les compétences apprises mêlées à ce que le collègue IA tient",
    edits: [
      {
        file: GRANT_ROUTES,
        from: "return context.json(apprises.length > 0 ? { ...held, apprises } : held);",
        to: "return context.json(apprises.length > 0 ? { ...held, skills: [...held.skills, ...apprises] } : held);",
      },
    ],
  },
  {
    name: "5. Menu : les consignes envoyées au navigateur",
    edits: [
      {
        file: LIVRAISON,
        from: `.map(({ slug, title, summary }) => ({
      slug,
      title,
      summary,
    }));`,
        to: ".map((competence) => competence);",
      },
    ],
  },
  {
    name: "5. Menu (app) : la compétence apprise s'ajoute à celle du collègue de même commande",
    edits: [
      {
        file: MENU_APP,
        from: "...(data?.apprises ?? []).filter((skill) => !taken.has(skill.slug)),",
        to: "...(data?.apprises ?? []),",
      },
    ],
  },
  {
    name: "4. Interrupteur de la personne : coupé, ses compétences apprises servent encore",
    edits: [
      {
        file: LIVRAISON,
        from: "    if (!(await magasin.reglage(personneId)).actif) return [];\n",
        to: "",
      },
    ],
  },
  {
    name: "4. APPRENTISSAGE=coupe : les compétences apprises servent encore",
    edits: [
      {
        file: LIVRAISON,
        from: "    if (!config.actif) return [];\n",
        to: "",
      },
    ],
  },
  {
    name: "5. Accueil : le routage ignore les compétences apprises (une commande choisie ne trouve personne)",
    edits: [
      {
        file: APP,
        from: "),\n              coworker?.apprentissage?.menu,",
        to: "),",
      },
    ],
  },
  {
    name: "5. Accueil : le routage ne lit que ce que le collègue IA tient",
    edits: [
      {
        file: LIVRAISON,
        from: "? (await menu(personneId, agentId).catch(() => [])).map(",
        to: "? ([] as CompetenceDuMenu[]).map(",
      },
    ],
  },
  {
    name: "5. Accueil : le routage lit les compétences apprises du propriétaire du collègue IA, pas de qui écrit",
    edits: [
      {
        file: ROUTAGE,
        from: "options.skillsFor?.(profile.id, input.actor.id)",
        to: "options.skillsFor?.(profile.id, profile.ownerUserId)",
      },
    ],
  },
  {
    name: "5. Montage : le partage ouvert dans l'édition personnelle",
    edits: [
      {
        file: APP,
        from: 'partage: config.edition !== "personal",',
        to: "partage: true,",
      },
    ],
  },
  {
    name: "5. Montage : les routes jamais montées",
    edits: [
      {
        file: APP,
        from: `  if (coworker?.apprentissage)
    app.route(`,
        to: `  if (false)
    app.route(`,
      },
    ],
  },
  {
    name: "5. Passe : l'entretien suspendu quand l'instance est coupée",
    edits: [
      {
        file: CABLAGE,
        from: '    await etape("entretenir", () => magasin.entretenir());',
        to: '    if (config.actif) await etape("entretenir", () => magasin.entretenir());',
      },
    ],
  },
  {
    name: "5. Passe : la file jamais oubliée",
    edits: [
      {
        file: CABLAGE,
        from: "rapport.oubliees = await oublierAnalysesFinies(queue);",
        to: "rapport.oubliees = 0;",
      },
    ],
  },
  {
    name: "5. Passe : un forfait analysé quand même",
    edits: [
      {
        file: CABLAGE,
        from: "const modele = options.modele.plan",
        to: "const modele = false",
      },
    ],
  },
  {
    name: "5. Coût : le bail non renouvelé avant l'appel (payé deux fois)",
    edits: [
      {
        file: ANALYSE,
        from: `      if (
        !(await queue.renew({
          kind: APPRENTISSAGE_KIND,
          key: item.key,
          owner,
          leaseMs: BAIL_MS,
        }))
      )
        continue;`,
        to: "",
      },
    ],
  },
  {
    name: "5. Coût : l'échec final relu par charger (sans trace, repayé après la purge)",
    edits: [
      {
        file: ANALYSE,
        from: "const messagesPersonne = lus ?? messagesDeLaCle(item.key);",
        to: "const messagesPersonne = (await magasin.charger(threadId, userId).catch(() => null))?.messagesPersonne ?? null;",
      },
    ],
  },
  {
    name: "5. Coût : un appel coupé par son délai retenté",
    edits: [
      {
        file: ANALYSE,
        from: "const coupe = delaiDepasse(error);",
        to: "const coupe = false;",
      },
    ],
  },
  // --- Suites de la revue de #44 : les gardes que `docs/guide/rssi.md` disait mutées ----------
  {
    name: "2. Suppression : une demande déjà refusée passe à « retirée »",
    edits: [
      {
        file: SKILLS,
        from: `                eq(apprentissagePartages.demandeurId, proprietaire),
                eq(apprentissagePartages.statut, "demandee"),`,
        to: "                eq(apprentissagePartages.demandeurId, proprietaire),",
      },
    ],
  },
  ...(
    [
      ["relecture", 'app.post("/partages/relecture", async (context) => {'],
      ["liste de la personne", 'app.get("/partages", async (context) => {'],
      ["demande", 'app.post("/partages", async (context) => {'],
      ["retrait", 'app.delete("/partages/:id", async (context) => {'],
    ] as const
  ).map(([route, ouverture]) => ({
    name: `2. Édition personnelle : le partage ouvert sur la route de ${route}`,
    edits: [
      {
        file: ROUTES,
        from: `${ouverture}
    const refus = sansPartage(context);
    if (refus) return refus;`,
        to: ouverture,
      },
    ],
  })),
  ...(
    [
      ["liste de l'admin", 'app.get("/admin/partages", async (context) => {'],
      [
        "validation",
        'app.post("/admin/partages/:id/valider", async (context) => {',
      ],
      ["refus", 'app.post("/admin/partages/:id/refuser", async (context) => {'],
    ] as const
  ).map(([route, ouverture]) => ({
    name: `2. Édition personnelle : le partage ouvert sur la route de ${route}`,
    edits: [
      {
        file: ROUTES,
        from: `${ouverture}
    const refus = requireAdmin(context) ?? sansPartage(context);`,
        to: `${ouverture}
    const refus = requireAdmin(context);`,
      },
    ],
  })),
  // --- 6. Le balayage borné (#143) : la fenêtre, le curseur et le pré-filtre.
  {
    name: "6. Balayage : la fenêtre lit toute la base",
    edits: [
      {
        file: STORE,
        from: `      LIMIT \${taille}`,
        to: "      LIMIT 1000000",
      },
    ],
  },
  {
    name: "6. Balayage : le curseur n'avance jamais",
    edits: [
      {
        file: STORE,
        from: "    else curseur = lues.length < taille ? null : (lues.at(-1) ?? null);",
        to: "    else curseur = null;",
      },
    ],
  },
  {
    name: "6. Balayage : la limite de la passe fait sauter les suivantes",
    edits: [
      {
        file: STORE,
        from: "    if (derniere && rows.length >= limit)",
        to: "    if (false)",
      },
    ],
  },
  {
    name: "6. Balayage : toute conversation déjà analysée est sautée",
    edits: [
      {
        file: STORE,
        from: `AND deja.created_at > f.updated_at + make_interval(secs => \${inactiviteS}))`,
        to: ")",
      },
    ],
  },
  {
    name: "6. Balayage : aucune conversation analysée n'est sautée",
    edits: [
      {
        file: STORE,
        from: `AND deja.created_at > f.updated_at + make_interval(secs => \${inactiviteS}))`,
        to: "AND false)",
      },
    ],
  },
  {
    name: "6. Balayage : le pré-filtre au signe inversé saute une conversation reprise moins d'un délai après son analyse",
    edits: [
      {
        file: STORE,
        from: `AND deja.created_at > f.updated_at + make_interval(secs => \${inactiviteS}))`,
        to: `AND deja.created_at > f.updated_at - make_interval(secs => \${inactiviteS}))`,
      },
    ],
  },
  {
    name: "6. Balayage : le pré-filtre sans sa borne saute une conversation reprise pendant l'appel au modèle",
    edits: [
      {
        file: STORE,
        from: `AND deja.created_at > f.updated_at + make_interval(secs => \${inactiviteS}))`,
        to: "AND deja.created_at > f.updated_at)",
      },
    ],
  },
  {
    name: "6. Balayage : le délai d'inactivité descend sous la durée d'un appel au modèle",
    edits: [
      {
        file: CONFIG,
        from: "  if (inactiviteMinutes < INACTIVITE_MIN_MINUTES) {",
        to: "  if (false) {",
      },
    ],
  },
  {
    name: "6. Balayage : la règle lit toute la base, pas la fenêtre",
    edits: [
      {
        file: STORE,
        from: `FROM \${filtre.parmi ? sql\`fenetre t\` : sql\`local_threads t\`}`,
        to: "FROM local_threads t",
      },
    ],
  },
  // --- 7. Les suites de #61 (#143) : le branchement de `index.ts`, la route du menu, le journal.
  {
    name: "7. Runs : index.ts lit le magasin, sans les interrupteurs",
    edits: [
      {
        file: INDEX,
        from: "  loadPersonalSkillsForActor: apprentissage.pourLesRuns,",
        to: `  loadPersonalSkillsForActor: (actorId) => () =>
    apprentissage.magasin.competencesApprisesDe(actorId),`,
      },
    ],
  },
  {
    name: "7. Menu : index.ts lit le magasin, sans les interrupteurs",
    edits: [
      {
        file: INDEX,
        from: "      menu: apprentissage.menu,",
        to: "      menu: menuDesCompetencesApprises(database, (id) => apprentissage.magasin.competencesApprisesDe(id)),",
      },
    ],
  },
  {
    name: "7. Runs : le câblage lit le magasin, sans les interrupteurs",
    edits: [
      {
        file: CABLAGE,
        from: "  const pourLesRuns = (personneId: string) => () => livrables(personneId);",
        to: "  const pourLesRuns = (personneId: string) => () =>\n    magasin.competencesApprisesDe(personneId);",
      },
    ],
  },
  {
    name: "7. Menu : le câblage lit le magasin, sans les interrupteurs",
    edits: [
      {
        file: CABLAGE,
        from: "  const menu = menuDesCompetencesApprises(options.database, livrables);",
        to: "  const menu = menuDesCompetencesApprises(options.database, (id) =>\n    magasin.competencesApprisesDe(id),\n  );",
      },
    ],
  },
  {
    name: "7. Journal : une étape de la passe qui casse écrit le message de l'erreur",
    edits: [
      {
        file: CABLAGE,
        from: "            erreur: error instanceof Error ? error.name : typeof error,",
        to: "            erreur: error instanceof Error ? error.message : typeof error,",
      },
    ],
  },
  {
    name: "7. Menu : une lecture des compétences apprises qui casse fait répondre 500",
    edits: [
      {
        file: GRANT_ROUTES,
        from: `    } catch (error) {
      console.warn(
        JSON.stringify({
          type: "apprentissage-menu-illisible",`,
        to: `    } catch (error) {
      throw error;
      console.warn(
        JSON.stringify({
          type: "apprentissage-menu-illisible",`,
      },
    ],
  },
  {
    name: "7. Menu : le journal de la route écrit le message de l'erreur",
    edits: [
      {
        file: GRANT_ROUTES,
        from: `          type: "apprentissage-menu-illisible",
          erreur: error instanceof Error ? error.name : typeof error,`,
        to: `          type: "apprentissage-menu-illisible",
          erreur: error instanceof Error ? error.message : typeof error,`,
      },
    ],
  },
];

const lire = (file: string) => readFileSync(join(SERVER, file), "utf8");

/** Les fichiers d'un mutant une fois mutés, ou ce qui manque à une de ses ancres. */
function muter(mutant: Mutant): Map<string, string> | string {
  const contenus = new Map<string, string>();
  for (const { file, from, to } of mutant.edits) {
    const avant = contenus.get(file) ?? lire(file);
    const fois = avant.split(from).length - 1;
    if (fois !== 1)
      return `${mutant.name} : le texte à muter apparaît ${fois} fois dans ${file}.`;
    contenus.set(
      file,
      avant.replace(from, () => to),
    );
  }
  return contenus;
}

/*
 * Toutes les ancres d'abord : un mutant mal ancré arrête tout avant le premier test. Escouade (#364) :
 * par le contrôle commun, un texte par fichier muté, dans l'ordre du mutant (`BANC_A_SEC=1` s'arrête
 * là). Puis la règle propre à ce banc, que `muter` applique : chaque ancre une fois dans le texte que
 * les précédentes ont laissé.
 */
verifierLesTextes(
  MUTANTS.flatMap((mutant) =>
    [...new Set(mutant.edits.map((edit) => edit.file))].map((file) => ({
      nom: `${mutant.name} (${file})`,
      chemin: join(SERVER, file),
      edits: mutant.edits
        .filter((edit) => edit.file === file)
        .map((edit) => [edit.from, edit.to] as const),
    })),
  ),
);
const ancres = MUTANTS.map(muter).filter(
  (resultat): resultat is string => typeof resultat === "string",
);
for (const erreur of ancres) console.error(erreur);
if (ancres.length > 0) process.exit(1);
if (process.argv.includes("--ancres")) {
  console.log(`${MUTANTS.length} mutants, chaque ancre trouvée une fois.`);
  process.exit(0);
}

// Escouade (#542) : les seuls numéros donnés en arguments, tous sinon.
const CHOISIS = mutantsDemandes(MUTANTS);

if (!process.env.TEST_DATABASE_URL?.trim()) {
  console.error(
    "TEST_DATABASE_URL est requis : la suite d'intégration de l'apprentissage tourne sur une base migrée.",
  );
  process.exit(1);
}

/**
 * Toutes les suites, SAUF le test des ancres (`apprentissage-cablage.test.ts`, `--ancres`). Un
 * mutant efface sa propre ancre : ce test échouerait pour chacun, et le banc compterait tout mutant
 * « tué », même un mutant qu'aucun test de comportement ne voit (revue de la PR 291). Il tourne à
 * chaque passage de la CI ; ici, il ne mesure rien.
 */
const SANS_LE_TEST_DES_ANCRES = "^(?!.*--ancres)";

/**
 * Escouade (#364) : par le lanceur commun (`support/mutants.ts`), avec sa borne. Une suite qui la
 * dépasse est arrêtée avec son groupe de processus, et n'a pas passé : le mutant compte comme tué.
 * L'ancien `spawnSync` avec `timeout` comptait déjà ainsi, mais laissait les petits-enfants de la
 * suite tourner.
 *
 * Escouade (#517) : jugé par le juge commun (`jugerLeLancement`) : un fichier qui ne se charge plus
 * rend le mutant INVALIDE, ni tué ni survivant. Escouade (#542) : toutes les suites tournent
 * (`jugerLesSuites`), pour qu'il l'emporte sur un échec dans une autre.
 */
function juger(): Promise<Jugement> {
  return jugerLesSuites(
    SUITES.map(({ dossier, fichiers }) => async () => {
      const run = await lancerSuite(
        ["test", "-t", SANS_LE_TEST_DES_ANCRES, ...fichiers],
        { cwd: dossier },
      );
      return jugerLeLancement(run);
    }),
  );
}

if (!sansEchec(await juger())) {
  console.error("Les suites échouent sans mutant : rien à mesurer.");
  process.exit(1);
}

const verdicts: Verdict[] = [];
for (const mutant of CHOISIS) {
  const mute = muter(mutant) as Map<string, string>;
  // Tous les fichiers du mutant, rendus ensemble, même sur un signal.
  const jugement = await avecLesFichiersMutes(
    [...mute].map(([file, contenu]) => ({
      chemin: join(SERVER, file),
      original: lire(file),
      mute: contenu,
    })),
    () => juger(),
  );
  verdicts.push(jugement.verdict);
  console.log(ligneDuJugement(jugement, `${mutant.n}. ${mutant.name}`));
}
process.exit(bilanDesMutants(verdicts));

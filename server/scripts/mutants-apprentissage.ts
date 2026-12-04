// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants de l'apprentissage (`docs/souverainete/apprentissage.md`, section 12). Chacun retire un
 * contrôle d'une des quatre garanties : jamais de proposition à partir des conversations d'autrui,
 * jamais de partage sans la validation d'un admin, le refus est respecté, aucun appel sortant autre
 * que le modèle configuré.
 *
 *   cd server && TEST_DATABASE_URL=... bun scripts/mutants-apprentissage.ts
 *   cd server && bun scripts/mutants-apprentissage.ts --ancres   # les ancres seules, sans test
 *
 * Un mutant modifie un ou plusieurs passages, lance les deux suites de l'apprentissage, puis remet les
 * fichiers tels qu'ils étaient, octet pour octet. Il est tué quand une suite échoue. Le script sort en
 * erreur si une ancre n'apparaît pas exactement une fois, si les suites échouent sans mutant, ou si
 * un mutant survit. Il exige `TEST_DATABASE_URL` : presque tout se mesure sur la suite d'intégration.
 * Les suites tournent avec le bun qui lance le script (`process.execPath`), un seul processus à la
 * fois.
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const SERVER = join(import.meta.dir, "..");
const SUITES = [
  "tests/apprentissage.integration.test.ts",
  "tests/apprentissage-unitaire.test.ts",
];

type Modification = { file: string; from: string; to: string };
type Mutant = { name: string; edits: Modification[] };

const STORE = "src/apprentissage/store.ts";
const ANALYSE = "src/apprentissage/analyse.ts";
const ROUTES = "src/apprentissage/routes.ts";
const MODELE = "src/apprentissage/modele.ts";
const SKILLS = "src/plugins/plugin-store/skills.ts";
const GRANT_ROUTES = "src/plugins/route-groups/grants.ts";
const GRANT_STORE = "src/plugins/plugin-store/grants.ts";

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
        from: "ON icm.thread_id = t.id AND icm.user_id = t.owner_id",
        to: "ON icm.thread_id = t.id",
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
      {
        file: STORE,
        from: `            actifDepuis: actif
              ? sql`,
        to: `            actifDepuis: actif
              ? sql`,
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
        from: "if (item.attempts >= TENTATIVES) {",
        to: "if (false) {",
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

// Toutes les ancres d'abord : un mutant mal ancré arrête tout avant le premier test.
const ancres = MUTANTS.map(muter).filter(
  (resultat): resultat is string => typeof resultat === "string",
);
for (const erreur of ancres) console.error(erreur);
if (ancres.length > 0) process.exit(1);
if (process.argv.includes("--ancres")) {
  console.log(`${MUTANTS.length} mutants, chaque ancre trouvée une fois.`);
  process.exit(0);
}

if (!process.env.TEST_DATABASE_URL?.trim()) {
  console.error(
    "TEST_DATABASE_URL est requis : la suite d'intégration de l'apprentissage tourne sur une base migrée.",
  );
  process.exit(1);
}

function suitesPassent(): boolean {
  const run = spawnSync(process.execPath, ["test", ...SUITES], {
    cwd: SERVER,
    encoding: "utf8",
    env: process.env,
  });
  return run.status === 0;
}

if (!suitesPassent()) {
  console.error("Les suites échouent sans mutant : rien à mesurer.");
  process.exit(1);
}

let survivants = 0;
for (const mutant of MUTANTS) {
  const mute = muter(mutant) as Map<string, string>;
  const originaux = new Map([...mute.keys()].map((file) => [file, lire(file)]));
  const restaurer = () => {
    for (const [file, contenu] of originaux)
      writeFileSync(join(SERVER, file), contenu);
  };
  const interrompre = () => {
    restaurer();
    process.exit(130);
  };
  process.once("SIGINT", interrompre);
  let tue = false;
  try {
    for (const [file, contenu] of mute)
      writeFileSync(join(SERVER, file), contenu);
    tue = !suitesPassent();
  } finally {
    restaurer();
    process.removeListener("SIGINT", interrompre);
  }
  if (!tue) survivants += 1;
  console.log(`${tue ? "tué    " : "SURVIT "} ${mutant.name}`);
}
console.log(`\n${MUTANTS.length - survivants}/${MUTANTS.length} mutants tués.`);
process.exit(survivants === 0 ? 0 : 1);

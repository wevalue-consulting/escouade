// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Mutants des fiches du catalogue de collègues IA (#96, spec 02 §1) : la règle qui refuse un
 * élargissement (`approvals/regles-de-fiche.ts`, zone sensible), qui n'admet que `ask` et
 * `hand_off`, telles qu'elles sont écrites, et refuse tout autre champ ; la fiche qui la porte,
 * écartée en entier, avec la raison que montre l'écran ; un champ que le format n'a pas, qui écarte
 * la fiche, jusque dans une compétence ou une proposition ; une application d'un fournisseur hors de
 * l'Union européenne, qui écarte la fiche ; une proposition qui ne fait pas que lire, ou qui demande
 * un outil hors de portée de son collègue, écartée seule ; le chargement, qui ne lève jamais, et le
 * serveur qui lit le catalogue au démarrage.
 *
 * Et l'installation (#97, spec 02 §2) : les fiches de Grist que l'écran tait tant que leurs cas
 * d'évaluation (#93) manquent ; la règle qui n'écrit jamais d'élargissement ; un administrateur
 * seulement ; la confirmation, qui couvre chaque droit accordé ; la marque du catalogue sur les
 * droits ; une application absente, dont rien n'est accordé ; un identifiant neuf ; l'édition
 * personnelle, où l'installation est refusée ; la suppression, qui retire l'origine et révoque les
 * règles. Puis ce que la revue de la PR 893 a demandé de tenir : les règles écrites dans la
 * transaction de l'installation (`approvals/store.ts`, zone sensible), la confirmation de chaque
 * genre de droit, le retrait dans la transaction de la suppression, la provenance d'une application
 * branchée, et une fiche qui élargirait, écartée seule de l'écran.
 *
 * Et la mise à jour (#98, spec 02 §4) : jamais une version égale ni une fiche que l'écran tait ;
 * chaque droit nouveau ou plus large confirmé ; un réglage changé à la main, vu comme un conflit et
 * gardé faute de choix ; un droit accordé à la main, jamais retiré sans conflit ; une compétence au
 * nom pris, jamais donnée à sa place ; la correction d'une compétence déjà écrite, montrée et jamais
 * écrite sans choix (#901) ; le collègue que la fiche ajoute, créé seulement sur un choix et chaque
 * droit confirmé (#900) ; l'empreinte du différentiel vu ; les consignes ajoutées,
 * gardées ; un spécialiste retiré, sans équipe ; tout ou rien, dans une transaction ; et les deux
 * couches des consignes : ce qu'il fait ne touche pas la fiche, la couche ajoutée arrive au modèle et
 * à la copie, la fiche n'est montrée qu'à qui gère le collègue.
 *
 *   bun server/scripts/mutants-catalogue.ts         # depuis la racine
 *   bun server/scripts/mutants-catalogue.ts 1 4     # seulement ces numéros
 *   TEST_DATABASE_URL=... bun server/scripts/mutants-catalogue.ts   # avec la suite d'intégration
 *
 * Chaque mutant modifie un passage d'un fichier, lance la suite qui doit le tenir, puis remet le
 * fichier octet pour octet. Un mutant est tué quand au moins un test de la suite échoue. Sans
 * `TEST_DATABASE_URL`, ceux qui n'ont que la suite d'intégration sont annoncés non mesurés.
 */
import { jouerLesMutants, type Mutant } from "./support/mutants";

// Les suites.
const REGLES_TESTS = "server/tests/regles-de-fiche.test.ts";
const FICHES_TESTS = "server/tests/catalogue-fiches.test.ts";
const INSTALLATION_TESTS = "server/tests/catalogue-installation.test.ts";
const INSTALLATION_BASE =
  "server/tests/catalogue-installation.integration.test.ts";
const MISE_A_JOUR_TESTS = "server/tests/catalogue-mise-a-jour.test.ts";
const MISE_A_JOUR_BASE =
  "server/tests/catalogue-mise-a-jour.integration.test.ts";
const COPILOT_TESTS = "server/tests/copilot.test.ts";
const ROUTES_DES_COLLEGUES_TESTS = "server/tests/agent-routes.test.ts";
const COPIE_TESTS = "server/tests/duplicate-run.test.ts";

// Les fichiers mutés.
const REGLES = "server/src/approvals/regles-de-fiche.ts";
const FICHES = "server/src/catalogue/fiches.ts";
const INDEX = "server/src/index.ts";
const INSTALLATION = "server/src/catalogue/installation.ts";
const ROUTES = "server/src/catalogue/routes.ts";
const RETRAIT = "server/src/catalogue/retrait.ts";
const PROFILS = "server/src/agents/profile-store.ts";
const VALIDATIONS = "server/src/approvals/store.ts";
const MISE_A_JOUR = "server/src/catalogue/mise-a-jour.ts";
const COPILOT = "server/src/copilot.ts";
const ROUTES_DES_COLLEGUES = "server/src/agents/routes.ts";

const ADMIS = '  if (behaviour === "ask" || behaviour === "hand_off")\n';

const MUTANTS: Mutant[] = [
  {
    name: "élargir : une règle allow est admise",
    group: "élargir",
    file: REGLES,
    from: ADMIS,
    to: '  if (behaviour === "ask" || behaviour === "hand_off" || behaviour === "allow")\n',
    suites: [REGLES_TESTS, FICHES_TESTS],
  },
  {
    name: "élargir : une règle pre_approved est admise",
    group: "élargir",
    file: REGLES,
    from: ADMIS,
    to: '  if (behaviour === "ask" || behaviour === "hand_off" || behaviour === "pre_approved")\n',
    suites: [REGLES_TESTS, FICHES_TESTS],
  },
  {
    name: "élargir : un comportement à peu près juste (« ASK », « ask ») est lu au plus près",
    group: "élargir",
    file: REGLES,
    from: "  const behaviour = regle.behaviour;\n",
    to: '  const behaviour = typeof regle.behaviour === "string" ? regle.behaviour.trim().toLowerCase() : regle.behaviour;\n',
    suites: [REGLES_TESTS],
  },
  {
    name: "élargir : une règle de fiche peut porter bot_id ou account",
    group: "élargir",
    file: REGLES,
    from: "  const autre = Object.keys(regle).find(",
    to: "  const autre = Object.keys({}).find(",
    suites: [REGLES_TESTS],
  },
  {
    name: "fiche : ses règles d'action ne sont pas lues, et une règle allow passe",
    group: "fiche",
    file: FICHES,
    from: "      actionRules: reglesDeFiche(\n        value.action_rules,",
    to: "      actionRules: reglesDeFiche(\n        [],",
    suites: [FICHES_TESTS],
  },
  {
    name: "fiche : la raison d'une règle qui élargit n'est plus celle que montre l'écran",
    group: "fiche",
    file: FICHES,
    from: "    if (error instanceof RegleDeFicheRefusee || error instanceof Faute)",
    to: "    if (error instanceof Faute)",
    suites: [FICHES_TESTS],
  },
  {
    name: "fiche : un champ de collègue que le format n'a pas (team_lead, réglage de vigilance) est ignoré",
    group: "fiche",
    file: FICHES,
    from: "    const champ = champEnTrop(value, CHAMPS_DE_COLLEGUE);",
    to: "    const champ = champEnTrop(value, Object.keys(value));",
    suites: [FICHES_TESTS],
  },
  {
    name: "fiche : un champ de fiche que le format n'a pas (approval_team_settings) est ignoré",
    group: "fiche",
    file: FICHES,
    from: "  const autre = champEnTrop(document, CHAMPS_DE_FICHE);",
    to: "  const autre = champEnTrop(document, Object.keys(document));",
    suites: [FICHES_TESTS],
  },
  {
    name: "fiche : un collègue externe, avec son adresse, entre dans une fiche",
    group: "fiche",
    file: FICHES,
    from: '    if (value.type !== "built-in")',
    to: "    if (value.type === undefined)",
    suites: [FICHES_TESTS],
  },
  {
    name: "fiche : un champ de compétence que le format n'a pas (une règle allow glissée dans skills) est ignoré",
    group: "fiche",
    file: FICHES,
    from: "  champEnTropDansLaListe(\n    document.skills,\n",
    to: "  champEnTropDansLaListe(\n    undefined,\n",
    suites: [FICHES_TESTS],
  },
  {
    name: "fiche : un champ de proposition que le format n'a pas est ignoré",
    group: "fiche",
    file: FICHES,
    from: "    champEnTropDansLaListe(\n      value.starter_suggestions,\n",
    to: "    champEnTropDansLaListe(\n      undefined,\n",
    suites: [FICHES_TESTS],
  },
  {
    name: "souveraineté : une fiche demande Parallel, Exa ou Firecrawl, hors de l'Union européenne",
    group: "souveraineté",
    file: FICHES,
    from: "    const refus = fournisseurRefuse(type, entree);\n",
    to: "    const refus = null;\n",
    suites: [FICHES_TESTS],
  },
  {
    name: "souveraineté : la décision du serveur (WEB_RESEARCH_VENDORS) n'est plus lue",
    group: "souveraineté",
    file: FICHES,
    from: "  if (WEB_RESEARCH_VENDORS.includes(entree.vendor.toLowerCase()))\n",
    to: "  if (false)\n",
    suites: [FICHES_TESTS],
  },
  {
    name: "souveraineté : Google Drive, Notion ou Microsoft 365 entrent dans une fiche",
    group: "souveraineté",
    file: FICHES,
    from: "  if (!APPLICATIONS_DE_FICHE.includes(type))\n",
    to: "  if (false)\n",
    suites: [FICHES_TESTS],
  },
  {
    name: "forme : la raison d'un comportement écrit en liste ([ask]) dit « ask »",
    group: "forme",
    file: REGLES,
    from: 'typeof behaviour === "string" ? behaviour : JSON.stringify(behaviour)',
    to: "String(behaviour)",
    suites: [REGLES_TESTS],
  },
  {
    name: "propositions : l'outil du collègue consulté n'est plus à portée, la coordination perd sa proposition",
    group: "propositions",
    file: FICHES,
    from: "[agent.key, ...agent.canAsk]",
    to: "[agent.key]",
    suites: [FICHES_TESTS],
  },
  {
    name: "propositions : l'outil d'un collègue qu'il ne peut pas solliciter est à portée",
    group: "propositions",
    file: FICHES,
    from: "[agent.key, ...agent.canAsk]",
    to: "[...outilsDe.keys()]",
    suites: [FICHES_TESTS],
  },
  {
    name: "propositions : une proposition qui ne fait pas que lire reste",
    group: "propositions",
    file: FICHES,
    from: "    const { retenues, ecartees } = trierPropositions(agent.starterSuggestions);",
    to: "    const { retenues, ecartees } = { retenues: agent.starterSuggestions, ecartees: [] };",
    suites: [FICHES_TESTS],
  },
  {
    name: "démarrage : une fiche fautive fait échouer le chargement, et le serveur avec lui",
    group: "démarrage",
    file: FICHES,
    from: "    } catch (error) {\n      ecartees.push(",
    to: "    } catch (error) {\n      throw error;\n      ecartees.push(",
    suites: [FICHES_TESTS],
  },
  {
    name: "démarrage : le serveur ne lit plus le catalogue",
    group: "démarrage",
    file: INDEX,
    from: "const catalogueLivre = await chargerCatalogue(CATALOGUE_LIVRE);\n",
    to: "const catalogueLivre: Awaited<ReturnType<typeof chargerCatalogue>> = { fiches: [], ecartees: [] };\n",
    suites: [FICHES_TESTS],
  },
  {
    name: "installation : une règle qui autorise serait écrite",
    group: "installation",
    file: INSTALLATION,
    from: "      !(COMPORTEMENTS_DE_FICHE as readonly string[]).includes(regle.behaviour)\n",
    to: "      false\n",
    suites: [INSTALLATION_TESTS],
  },
  {
    name: "installation : les fiches de Grist sont montrées avant leurs cas d'évaluation",
    group: "installation",
    file: INSTALLATION,
    from: '    "equipe-subventions": "#93",\n    "suivi-subventions": "#93",\n',
    to: "",
    suites: [
      INSTALLATION_TESTS,
      INSTALLATION_BASE,
      MISE_A_JOUR_TESTS,
      MISE_A_JOUR_BASE,
    ],
  },
  {
    name: "installation : une fiche que l'écran tait s'installe quand même",
    group: "installation",
    file: INSTALLATION,
    from: "      const fiche = proposees().find((candidate) => candidate.id === id);\n",
    to: "      const fiche = catalogue.fiches.find((candidate) => candidate.id === id);\n",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "installation : une personne qui n'administre pas installe",
    group: "installation",
    file: ROUTES,
    from: "    const denied = requireAdmin(context);\n    if (denied) return denied;\n",
    to: "",
    // Escouade (#98) : la même garde tient les routes de la mise à jour.
    suites: [
      INSTALLATION_TESTS,
      INSTALLATION_BASE,
      MISE_A_JOUR_TESTS,
      MISE_A_JOUR_BASE,
    ],
  },
  {
    name: "installation : un droit que l'administrateur n'a pas vu est accordé",
    group: "installation",
    file: INSTALLATION,
    from: "    if (plan.droits.some((d) => !vus.has(d)))\n",
    to: "    if (false)\n",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "installation : les droits ne portent plus la marque du catalogue",
    group: "installation",
    file: INSTALLATION,
    from: "          grantedBy: CATALOGUE_GRANT,\n",
    to: "          grantedBy: par.email,\n",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "installation : une application absente donne ses outils",
    group: "installation",
    file: INSTALLATION,
    from: "      const branchee = branchees.has(type);\n",
    to: "      const branchee = true;\n",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "installation : le collègue prend l'identifiant de la fiche",
    group: "installation",
    file: INSTALLATION,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "      fiche.agents.map((membre) => [membre.key, `agent_${randomUUID()}`]),\n",
    to: "      fiche.agents.map((membre) => [membre.key, membre.key]),\n",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "installation : l'édition personnelle installe des règles qu'elle ne lit pas",
    group: "installation",
    file: INSTALLATION,
    from: '      if (currentEdition() === "personal")\n        throw new CatalogueRefus("catalogue.team_edition_only", 409);\n',
    to: "",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "suppression : le collègue supprimé garde son origine et ses règles",
    group: "suppression",
    file: PROFILS,
    from: "          await retirerInstallation(transaction, id, actor.id);\n",
    to: "",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "suppression : l'origine part, les règles restent en vigueur",
    group: "suppression",
    file: RETRAIT,
    from: "    transaction,\n    by,\n    ligne.ruleIds,\n",
    to: "    transaction,\n    by,\n    [],\n",
    suites: [INSTALLATION_BASE],
  },
  // Revue de la PR 893 : ce que la confirmation et la transaction garantissent.
  {
    name: "tout ou rien : l'installation ne passe plus sa transaction aux règles (H1)",
    group: "tout ou rien",
    file: INSTALLATION,
    from: "            undefined,\n            transaction,\n",
    to: "            undefined,\n            undefined,\n",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "tout ou rien : le magasin des validations ignore la transaction qu'on lui passe (H2)",
    group: "tout ou rien",
    file: VALIDATIONS,
    from: "      if (within) return writeTeamRules(within, by, inputs, authoring, context);\n",
    to: "      if (within) return database.transaction((tx) => writeTeamRules(tx, by, inputs, authoring, context));\n",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "installation : la confirmation ne compte que les outils, pas les collègues ni les compétences (H3)",
    group: "installation",
    file: INSTALLATION,
    from: "    if (plan.droits.some((d) => !vus.has(d)))\n",
    to: '    if (plan.droits.some((d) => d.includes(" mcp ") && !vus.has(d)))\n',
    suites: [INSTALLATION_BASE],
  },
  {
    name: "suppression : le retrait se fait à côté de la transaction de la suppression (H5)",
    group: "suppression",
    file: PROFILS,
    from: "          await retirerInstallation(transaction, id, actor.id);\n",
    to: "          await retirerInstallation(database, id, actor.id);\n",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "installation : une application d'une autre provenance passe pour branchée (H6)",
    group: "installation",
    file: INSTALLATION,
    from: '      .filter(({ provenance }) => provenance === "first-party")\n',
    to: "",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "écran : une fiche dont une règle élargirait fait échouer tout l'écran",
    group: "écran",
    file: INSTALLATION,
    from: "      (fiche) => ficheProposee(fiche.id) && raisonDEcarter(fiche) === null,\n",
    to: "      (fiche) => ficheProposee(fiche.id),\n",
    suites: [INSTALLATION_BASE],
  },
  {
    name: "mise à jour : une version égale est proposée",
    group: "mise à jour",
    file: INSTALLATION,
    from: "  if (!fiche || fiche.version <= version) return null;\n",
    to: "  if (!fiche || fiche.version < version) return null;\n",
    suites: [MISE_A_JOUR_TESTS, MISE_A_JOUR_BASE],
  },
  {
    name: "mise à jour : une fiche que l'écran tait (Grist, #93) est proposée",
    group: "mise à jour",
    file: MISE_A_JOUR,
    from: "  return { ...service, ...createMiseAJour(deps, service.proposees) };\n",
    to: "  return { ...service, ...createMiseAJour(deps, () => deps.catalogue.fiches) };\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "mise à jour : un droit nouveau ou plus large passe sans être confirmé",
    group: "mise à jour",
    file: MISE_A_JOUR,
    from: "              (partie.droit === null || !confirmes.has(partie.droit)),\n",
    to: "              partie.droit === null,\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "mise à jour : faute de choix, la fiche l'emporte sur un réglage de l'administrateur",
    group: "mise à jour",
    file: MISE_A_JOUR,
    from: '          (partie.etat === "conflit" && choisies.has(partie.id));\n',
    to: '          partie.etat === "conflit";\n',
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "mise à jour : un réglage changé à la main n'est pas vu, il est écrasé",
    group: "mise à jour",
    file: MISE_A_JOUR,
    from: '        etat: lo === av ? "reportee" : lo === ap ? "deja" : "conflit",\n',
    to: '        etat: "reportee",\n',
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "mise à jour : un droit accordé à la main est retiré sans conflit",
    group: "mise à jour",
    file: MISE_A_JOUR,
    from: '          local === "catalogue"\n',
    to: "          local !== null\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "mise à jour : une compétence au nom pris est donnée à la place de celle de la fiche",
    group: "mise à jour",
    file: MISE_A_JOUR,
    from: "    competencesAEcrire.has(slug) ||\n",
    to: "    true ||\n",
    suites: [MISE_A_JOUR_BASE],
  },
  // Escouade (#900) : le collègue que la nouvelle version ajoute à l'équipe.
  {
    name: "ajout : le collègue d'une nouvelle version est créé sans choix explicite (#900)",
    group: "ajout",
    file: MISE_A_JOUR,
    from: "            partie.avec.every((id) => choisies.has(id))) ||\n",
    to: "            partie.avec.length > 0) ||\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "ajout : ses droits s'accordent sans être confirmés (#900)",
    group: "ajout",
    file: MISE_A_JOUR,
    from: "        ? { elargit: true, droit: chaine, avec }\n",
    to: "        ? { elargit: false, droit: chaine, avec }\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "ajout : solliciter un collègue absent ne dépend plus de son ajout (#900)",
    group: "ajout",
    file: MISE_A_JOUR,
    from: "            : [choixDe(membre.key), choixDe(place)],\n",
    to: "            : [choixDe(membre.key)],\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "ajout : le collègue est créé à côté de la transaction de la mise à jour (#900)",
    group: "ajout",
    file: MISE_A_JOUR,
    from: "      await creerCollegueDeFiche(transaction, fiche, membreDeFiche, agentId);\n",
    to: "      await creerCollegueDeFiche(database as never, fiche, membreDeFiche, agentId);\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "ajout : un collègue supprimé puis rajouté perd la compétence qu'il était seul à tenir (#900)",
    group: "ajout",
    file: MISE_A_JOUR,
    from: "    desSupprimes.has(slug) ||\n",
    to: "",
    suites: [MISE_A_JOUR_BASE],
  },
  // Escouade (#901) : la correction d'une compétence déjà écrite.
  {
    name: "compétence : la correction de la fiche s'écrit sans choix explicite (#901)",
    group: "compétence",
    file: MISE_A_JOUR,
    from: '            etat: lo === ap ? "deja" : "conflit",\n',
    to: '            etat: lo === ap ? "deja" : lo === av ? "reportee" : "conflit",\n',
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "compétence : un champ choisi emporte ceux que l'administrateur garde (#901)",
    group: "compétence",
    file: MISE_A_JOUR,
    from: "        prises.some((partie) => partie.genre === genre);\n",
    to: "        prises.length > 0 || genre === undefined;\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "compétence : une compétence donnée à la main, au même nom, passe pour celle de la fiche (#901)",
    group: "compétence",
    file: MISE_A_JOUR,
    from: "          droit.ref === slug &&\n          droit.grantedBy === CATALOGUE_GRANT,\n",
    to: "          droit.ref === slug,\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "compétence : sans verrou, une correction faite à côté est écrasée sans être montrée (#901)",
    group: "compétence",
    file: MISE_A_JOUR,
    from: "          if (tenues.length > 0)\n",
    to: "          if (tenues.length < 0)\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "compétence : l'installation ne garde plus le contenu livré (#901)",
    group: "compétence",
    file: INSTALLATION,
    from: "        .filter(({ slug }) => membre.skills.includes(slug))\n",
    to: "        .filter(() => false)\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "mise à jour : l'empreinte du différentiel vu n'est pas vérifiée",
    group: "mise à jour",
    file: MISE_A_JOUR,
    from: "          confirmation.version !== differentiel.vers ||\n          confirmation.empreinte !== differentiel.empreinte\n",
    to: "          confirmation.version !== differentiel.vers\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "mise à jour : les consignes ajoutées par l'administration sont écrasées",
    group: "mise à jour",
    file: MISE_A_JOUR,
    from: "              ...installe.configuration,\n",
    to: "",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "mise à jour : un spécialiste retiré de l'équipe garde son installation",
    group: "mise à jour",
    file: MISE_A_JOUR,
    from: "        .set({ installId: randomUUID(), updatedAt: now })\n",
    to: "        .set({ updatedAt: now })\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "tout ou rien : la mise à jour ne passe plus sa transaction aux nouvelles règles",
    group: "tout ou rien",
    file: MISE_A_JOUR,
    from: "            undefined,\n            transaction,\n            contexte,\n",
    to: "            undefined,\n            undefined,\n            contexte,\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "tout ou rien : la mise à jour révoque les anciennes règles à côté de sa transaction",
    group: "tout ou rien",
    file: MISE_A_JOUR,
    from: "    const revoquees = await revokeTeamRulesWithin(\n      transaction,\n",
    to: "    const revoquees = await revokeTeamRulesWithin(\n      database,\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "consignes : changer ce que fait un collègue du catalogue écrase les consignes de la fiche",
    group: "consignes",
    file: PROFILS,
    from: "            !fromCatalogue &&\n",
    to: "",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "consignes : les consignes ajoutées n'arrivent pas au modèle",
    group: "consignes",
    file: COPILOT,
    from: "    ...(addedInstructions ? [consignesAjoutees(addedInstructions)] : []),\n",
    to: "",
    suites: [COPILOT_TESTS],
  },
  {
    name: "consignes : la copie d'un collègue du catalogue perd les consignes ajoutées",
    group: "consignes",
    file: PROFILS,
    // biome-ignore lint/suspicious/noTemplateCurlyInString: le texte du code à muter, pas un gabarit.
    from: "        systemPrompt: added\n          ? `${systemPrompt}\\n\\n${consignesAjoutees(added)}`\n          : systemPrompt,\n",
    to: "        systemPrompt,\n",
    suites: [COPIE_TESTS],
  },
  {
    name: "consignes : la fiche et ses consignes sont montrées à qui ne gère pas le collègue",
    group: "consignes",
    file: ROUTES_DES_COLLEGUES,
    from: "    ...(agent.catalogue && canManageAgent(actor, agent)\n",
    to: "    ...(agent.catalogue\n",
    suites: [ROUTES_DES_COLLEGUES_TESTS],
  },
  // Revue de la PR 897 : trois garanties que rien ne gardait (R6, R7 et son pendant, R8).
  {
    name: "consignes : la propriétaire d'un collègue créé à la main écrit des « consignes ajoutées par l'administration » (R7)",
    group: "consignes",
    file: PROFILS,
    from: "            ...(fromCatalogue && input.addedInstructions !== undefined\n",
    to: "            ...(input.addedInstructions !== undefined\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "consignes : la propriétaire d'un collègue créé à la main réécrit ses consignes par la couche de la fiche",
    group: "consignes",
    file: PROFILS,
    from: "            ...(fromCatalogue && input.ficheInstructions !== undefined\n",
    to: "            ...(input.ficheInstructions !== undefined\n",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "mise à jour : l'édition personnelle met à jour des règles qu'elle ne lit pas (R6)",
    group: "mise à jour",
    file: MISE_A_JOUR,
    from: '      if (currentEdition() === "personal")\n        throw new CatalogueRefus("catalogue.team_edition_only", 409);\n',
    to: "",
    suites: [MISE_A_JOUR_BASE],
  },
  {
    name: "mise à jour : plus aucun verrou, deux mises à jour concurrentes passent toutes les deux (R8)",
    group: "mise à jour",
    file: MISE_A_JOUR,
    from: "        if (ids.length > 0) {\n",
    to: "        if (ids.length < 0) {\n",
    suites: [MISE_A_JOUR_BASE],
  },
];

/**
 * Le passage entier par le banc commun (`support/mutants.ts`). `BANC_A_SEC=1` ne fait que le
 * contrôle des textes (`server/tests/bancs-mutants-a-sec.test.ts`).
 */
await jouerLesMutants(MUTANTS, {
  needsDatabase: new Set([INSTALLATION_BASE, MISE_A_JOUR_BASE]),
});

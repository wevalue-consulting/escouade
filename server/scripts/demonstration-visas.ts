// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1786) : rejouer, avec un vrai modèle, la vérification des visas d'un projet fictif par
 * Veille, sans compte PISTE (`server/tests/support/visas-fictifs.ts` dit ce qui est vrai et simulé).
 *
 *   cd server
 *   OPENAI_BASE_URL=… OPENAI_API_KEY=… bun scripts/demonstration-visas.ts <modèle>
 *
 * Le modèle reçoit le prompt du collègue et le projet fictif ; un passage coûte quelques appels. La
 * clé n'est lue que dans l'environnement et n'est jamais écrite.
 *
 * Une option au plus, avant le modèle : `--sans-competence` colle le projet sans `/cite-a-legal-text` ;
 * `--proposition` joue la proposition de départ de Veille, puis le projet au message suivant ;
 * `--documentation` s'adresse à Documentation ; `--plusieurs-articles` colle, avec la compétence, le
 * projet à deux visas de plus qui nomment plusieurs articles (#1800, `../tests/support/visas-plages.ts`).
 */
import "../src/sovereign-defaults";
import type { Message } from "@ag-ui/client";
import {
  collegueDuPaquet,
  jouerUnTour,
  ouvrirPisteFictif,
  PROJET,
} from "../tests/support/visas-fictifs";
import {
  articlesDuCgct,
  PROJET_A_PLUSIEURS_ARTICLES,
} from "../tests/support/visas-plages";

const OPTIONS = [
  "--sans-competence",
  "--proposition",
  "--documentation",
  "--plusieurs-articles",
];
const [option, ...reste] = process.argv.slice(2, -1);
const modele = process.argv.length > 2 ? process.argv.at(-1) : undefined;
const cle = process.env.OPENAI_API_KEY;
if (
  !modele ||
  modele.startsWith("--") ||
  !cle ||
  reste.length > 0 ||
  (option !== undefined && !OPTIONS.includes(option))
) {
  console.error(
    "usage : OPENAI_BASE_URL=… OPENAI_API_KEY=… bun scripts/demonstration-visas.ts [--sans-competence | --proposition | --documentation | --plusieurs-articles] <modèle>",
  );
  process.exit(2);
}

const collegue = await collegueDuPaquet(
  option === "--documentation" ? "knowledge" : "veille",
);
const proposition = collegue.propositions.find(({ tools }) =>
  tools.includes("legifrance/check_references"),
);
const demandes =
  option === "--proposition" && proposition
    ? [proposition.message, PROJET]
    : option === "--sans-competence"
      ? [`Vérifiez les visas de ce projet.\n\n${PROJET}`]
      : option === "--plusieurs-articles"
        ? [`/cite-a-legal-text ${PROJET_A_PLUSIEURS_ARTICLES}`]
        : [`/cite-a-legal-text ${PROJET}`];

const { fermer } = ouvrirPisteFictif(
  option === "--plusieurs-articles" ? articlesDuCgct : undefined,
);
try {
  let messages: Message[] = [];
  for (const [rang, content] of demandes.entries()) {
    const tour = await jouerUnTour({
      collegue,
      modele: { provider: "openai", defaultModel: modele },
      cle,
      messages: [...messages, { id: `demande-${rang}`, role: "user", content }],
    });
    messages = tour.messages;
    console.log(`\n### Demande ${rang + 1}\n\n${content}\n`);
    for (const { nom, args } of tour.appels)
      console.log(`- ${nom} ${JSON.stringify(args)}`);
    console.log(`\n### Réponse ${rang + 1}\n\n${tour.reponse}\n`);
  }
} finally {
  fermer();
}
process.exit(0);

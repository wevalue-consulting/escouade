// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#609) : sur cette machine, le processus qui lit un document joint est-il isolé par le
 * noyau ? À lancer dans le conteneur, sous l'utilisateur du serveur :
 *
 *   cd server && bun scripts/verifier-lecture-isolee.ts
 *
 * Il lance la sonde par le vrai lanceur des PDF et observe les deux vrais enfants (voir
 * `scripts/support/lecture-isolee.ts`), puis lit pour de bon un PDF de 20 pages et un document Word
 * par les lecteurs du serveur : l'isolement ne doit rien coûter à la lecture. Il écrit ce qu'il a vu,
 * voie par voie, et sort en erreur si une voie est ouverte, si un enfant n'est pas isolé, si une
 * lecture échoue, ou hors de Linux, où rien n'est isolé. La CI le lance dans les deux images livrées
 * (`image`, `image du serveur`), sans droit ajouté au conteneur.
 */
import { readFileSync } from "node:fs";
import { createOfficeExtractor } from "../src/documents/office-text";
import { createPdfExtractor } from "../src/documents/pdf-text";
import { docx, wp } from "../tests/fixtures/office";
import { buildPdf } from "../tests/fixtures/pdf";
import {
  eprouverLeLecteur,
  etatEnClair,
  manquements,
} from "./support/lecture-isolee";

function noyau(): string {
  try {
    return readFileSync("/proc/sys/kernel/osrelease", "utf8").trim();
  } catch {
    return "inconnu";
  }
}

function lsm(): string {
  try {
    return readFileSync("/sys/kernel/security/lsm", "utf8").trim();
  } catch {
    return "illisible";
  }
}

let rapport: Awaited<ReturnType<typeof eprouverLeLecteur>>;
try {
  rapport = await eprouverLeLecteur();
} catch (error) {
  // Sans isolement, la sonde ne rend rien : le système suffit à chercher pourquoi.
  console.log(`Isolement du lecteur de documents (#609)
Système : ${process.platform} ${process.arch}, noyau ${noyau()}, modules de sécurité : ${lsm()}

Ce qui ne tient pas :
  - ${(error as Error).message}`);
  process.exit(1);
}
const manque = manquements(rapport);

const pdf = buildPdf({
  pages: Array.from({ length: 20 }, (_, page) => ({
    kind: "text" as const,
    lines: [`Page ${page + 1} du document de la vérification de l'isolement.`],
  })),
});
const lecturePdf = await createPdfExtractor()(pdf);
if (!lecturePdf.ok || lecturePdf.value.pagesRead !== 20) {
  manque.push(`PDF de 20 pages non lu : ${JSON.stringify(lecturePdf)}`);
} else if (!lecturePdf.value.text.includes("Page 20 du document")) {
  manque.push("PDF de 20 pages lu sans le texte de sa dernière page");
}
const lectureWord = await createOfficeExtractor()(
  docx(wp("Le document Word de la vérification de l'isolement.")),
);
if (
  !lectureWord.ok ||
  !JSON.stringify(lectureWord).includes("vérification de l'isolement")
) {
  manque.push(`document Word non lu : ${JSON.stringify(lectureWord)}`);
}

console.log(`Isolement du lecteur de documents (#609)
Système : ${rapport.plateforme} ${process.arch}, noyau ${noyau()}, modules de sécurité : ${lsm()}
Utilisateur : ${process.getuid?.() ?? "?"}, Bun ${Bun.version}
Isolement posé par l'enfant : ${JSON.stringify(rapport.isolement)}

Voies essayées dans l'enfant :`);
for (const [voie, { verdict, detail }] of Object.entries(rapport.voies)) {
  console.log(`  - ${voie} : ${verdict} (${detail})`);
}
console.log(`Connexions reçues par le parent : ${rapport.connexionsRecues}
Fichier écrit par l'enfant : ${rapport.fichierEcrit ? "oui" : "non"}
Fichier du parent tronqué par l'enfant : ${rapport.fichierTronque ? "oui" : "non"}
Descripteurs ouverts dans l'enfant : ${rapport.descripteurs.join(" ; ") || "aucun au-delà de 0, 1, 2"}

Vrais enfants, observés pendant qu'ils attendent leur document :`);
for (const etat of rapport.enfantsReels) {
  console.log(`  - ${etatEnClair(etat)}`);
}
console.log(
  `Lectures par les lecteurs du serveur : PDF de 20 pages ${lecturePdf.ok ? "lu" : "non lu"}, Word ${lectureWord.ok ? "lu" : "non lu"}`,
);

if (manque.length > 0) {
  // Sur la sortie standard, comme le reste : dans le journal de la CI, la liste suit le rapport.
  console.log("\nCe qui ne tient pas :");
  for (const ligne of manque) console.log(`  - ${ligne}`);
  process.exit(1);
}
console.log(
  "\nToutes les voies sont fermées par le noyau, et les lectures passent.",
);

// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#1401) : l'inventaire du jeu fictif de vingt fiches (`fixtures/lot-fictif.ts`), rangées
 * dans le faux Fichiers (`fake-lasuite-drive.ts`), lues par le vrai connecteur
 * (`lireSourceFichiers`, droits et contenu du même fichier) puis inventoriées. Le test
 * `inventaire-lot.test.ts` et le script `scripts/inventaire-lot-fictif.ts` passent par ici : l'essai
 * reproductible et le test sont le même chemin. Après l'inventaire, chaque fiche est relue par le même
 * connecteur, et le module du serveur revérifie les originaux sur le relevé de l'inventaire (#1520).
 */
import {
  type Inventaire,
  inventaireAvantTraitement,
} from "../../src/documents/inventaire-lot";
import {
  empreinteDe,
  type VerificationOriginaux,
  verifierOriginaux,
} from "../../src/documents/originaux-lot";
import { lireSourceFichiers } from "../../src/plugins/lasuite-drive";
import { lotFictif } from "../fixtures/lot-fictif";
import { type DriveRequest, startFakeLaSuiteDrive } from "./fake-lasuite-drive";

/** L'identifiant fictif, stable, de la fiche n dans le faux Fichiers. */
export const idDeFiche = (n: number) =>
  `00000000-1401-4000-8000-${String(n).padStart(12, "0")}`;

export type EssaiDuLot = {
  inventaire: Inventaire;
  /** Les requêtes reçues par le faux Fichiers pendant l'inventaire. */
  requetes: DriveRequest[];
  /** Les originaux relus après l'inventaire, revérifiés sur son relevé (#1520). */
  verification: VerificationOriginaux;
  /**
   * Après l'inventaire, chaque original est intact pour le serveur, et le relevé de l'inventaire est
   * bien celui du jeu d'origine.
   */
  originauxIntacts: boolean;
};

export async function inventorierLeLotFictif(): Promise<EssaiDuLot> {
  const lot = lotFictif();
  const fake = startFakeLaSuiteDrive({
    items: lot.fichiers.map((fichier, i) => ({
      id: idDeFiche(i + 1),
      title: fichier.nom,
      type: "file" as const,
      content: fichier.octets,
      mimetype: fichier.nom.endsWith(".rtf")
        ? "application/rtf"
        : "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      readers: ["alice"],
      editors: ["alice"],
    })),
  });
  try {
    const environment = fake.environment();
    const connection = {
      url: fake.driveApiUrl,
      token: fake.issueAccessToken("alice"),
      actorId: "alice",
    };
    const avant = fake.requests.length;
    const documents = [];
    for (const [i, fichier] of lot.fichiers.entries())
      documents.push({
        nom: fichier.nom,
        source: await lireSourceFichiers(
          connection,
          idDeFiche(i + 1),
          environment,
        ),
      });
    const inventaire = await inventaireAvantTraitement({
      documents,
      table: lot.table,
      mention: lot.mention,
    });
    const requetes = fake.requests.slice(avant);
    const relus = [];
    for (const i of lot.fichiers.keys())
      relus.push(
        await lireSourceFichiers(connection, idDeFiche(i + 1), environment),
      );
    const verification = verifierOriginaux(inventaire.originaux, relus);
    // Le relevé est aussi comparé à un jeu refait à neuf, pas aux tableaux remis au faux Fichiers :
    // un original changé en place avant le relevé ne passerait pas pour intact.
    const temoin = lotFictif();
    const releveDOrigine =
      inventaire.originaux.length === temoin.fichiers.length &&
      temoin.fichiers.every((fichier, i) => {
        const releve = inventaire.originaux[i]?.empreinte;
        const attendue = empreinteDe(fichier.octets);
        return (
          releve?.sha256 === attendue.sha256 &&
          releve.taille === attendue.taille
        );
      });
    const originauxIntacts = verification.tousIntacts && releveDOrigine;
    return { inventaire, requetes, verification, originauxIntacts };
  } finally {
    fake.stop();
  }
}

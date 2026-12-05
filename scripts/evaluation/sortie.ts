// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

/**
 * Tout ce que le lanceur écrit, dans un fichier ou à l'écran, passe par ici, masqué.
 *
 * Le lanceur n'a besoin d'aucune clé : celle du modèle n'est que dans le conteneur de l'instance. Mais
 * son environnement porte l'adresse de la base, avec son mot de passe, et un message d'erreur, un
 * livrable ou un résultat d'outil peut recopier ce qu'il a lu. Avant toute écriture, chaque valeur
 * secrète de l'environnement est remplacée, et les formes connues d'une clé aussi.
 */

const NOMS_SECRETS = /KEY|TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|AUTH|COOKIE/i;
const ADRESSES_DE_BASE = /^(?:TEST_)?DATABASE_URL$|_DATABASE_URL$/;
const MASQUE = "[masqué]";

/** Les valeurs à ne jamais écrire, lues dans l'environnement. */
export function secretsDeLEnvironnement(
  environnement: Record<string, string | undefined> = process.env,
): string[] {
  const secrets = new Set<string>();
  for (const [nom, valeur] of Object.entries(environnement)) {
    if (!valeur || valeur.length < 6) continue;
    if (ADRESSES_DE_BASE.test(nom)) {
      secrets.add(valeur);
      try {
        const adresse = new URL(valeur);
        const motDePasse = decodeURIComponent(adresse.password);
        if (motDePasse.length >= 4) secrets.add(motDePasse);
      } catch {
        // Une adresse illisible reste masquée entière.
      }
      continue;
    }
    if (NOMS_SECRETS.test(nom)) secrets.add(valeur);
  }
  return [...secrets].sort((a, b) => b.length - a.length);
}

/** Les formes d'une clé qu'on masque même sans les connaître. */
const FORMES = [
  /\bsk-[A-Za-z0-9_-]{8,}/g,
  /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/g,
  /\bpostgres(?:ql)?:\/\/[^\s"'@/]+:[^\s"'@/]+@/g,
];

export type Masque = (texte: string) => string;

export function creerMasque(secrets: readonly string[]): Masque {
  return (texte) => {
    let sortie = texte;
    for (const secret of secrets) sortie = sortie.split(secret).join(MASQUE);
    for (const forme of FORMES) sortie = sortie.replace(forme, MASQUE);
    return sortie;
  };
}

/** Un objet dont chaque texte est masqué, à toute profondeur. */
export function masquerObjet<T>(valeur: T, masque: Masque): T {
  if (typeof valeur === "string") return masque(valeur) as T;
  if (Array.isArray(valeur))
    return valeur.map((element) => masquerObjet(element, masque)) as T;
  if (valeur && typeof valeur === "object" && !(valeur instanceof Date))
    return Object.fromEntries(
      Object.entries(valeur).map(([cle, v]) => [cle, masquerObjet(v, masque)]),
    ) as T;
  return valeur;
}

/** L'écriture des résultats d'une série, dans un dossier, toujours masquée. */
export class Sortie {
  constructor(
    readonly dossier: string,
    private readonly masque: Masque,
  ) {}

  private chemin(nom: string): string {
    const chemin = join(this.dossier, nom);
    mkdirSync(dirname(chemin), { recursive: true });
    return chemin;
  }

  texte(nom: string, texte: string) {
    writeFileSync(this.chemin(nom), this.masque(texte), "utf8");
  }

  json(nom: string, objet: unknown) {
    this.texte(
      nom,
      `${JSON.stringify(masquerObjet(objet, this.masque), null, 2)}\n`,
    );
  }

  ligne(nom: string, objet: unknown) {
    appendFileSync(
      this.chemin(nom),
      `${this.masque(JSON.stringify(masquerObjet(objet, this.masque)))}\n`,
      "utf8",
    );
  }
}

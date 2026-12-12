// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import type { Database } from "../db/client";
import { type ReglesConsommation, SANS_REGLE } from "./regles";
import { estMesure, jetonsDepuis } from "./store";

/**
 * Le budget de jetons par personne, et la règle de l'usage inconnu (#69).
 *
 * UNE SEULE FONCTION, DEUX PORTES. {@link refusDeConsommation} est appelée là où un tour est admis :
 * la porte HTTP (`admin/gate.ts`) pour un tour lancé depuis le navigateur, et `serverTurnAdmission`
 * (`agents/turn-admission.ts`), juste après `headlessTurnRefusal`, pour un tour sans navigateur :
 * tâches programmées, points de suivi, passages de relais, groupes, messageries. Aucune des deux ne
 * voit les tours de l'autre.
 *
 * Le titre automatique est une demande distincte (#1070). Il consulte ce même budget avant
 * chaque tentative, y compris si la réponse qui précède a franchi le plafond.
 *
 * LE TOUR SUIVANT, PAS LE TOUR EN COURS. Décision de Yacine, mainteneur, le 4 décembre 2026 : rien
 * n'est contrôlé à chaque pas en v1. Un tour admis va au bout, même s'il franchit le plafond ; c'est
 * le tour suivant qui est refusé. Ce qui poursuit un tour déjà admis passe donc sans contrôle : la
 * reprise après une validation, le tour d'un sous-agent, une exécution du navigateur qui rapporte le
 * résultat d'un outil ({@link poursuitUnTour}).
 *
 * 24 HEURES GLISSANTES, comme le plafond des points de suivi (`proactiveDailyRuns`) : pas de minuit
 * à fixer, donc pas de fuseau à régler.
 *
 * L'USAGE INCONNU. Une exécution dont les jetons ne sont pas mesurés est enregistrée comme inconnue
 * et compte zéro dans le budget. Le réglage `refuser` (`BOT_UNMETERED_TURNS=refuse`) refuse d'avance
 * un tour sur un collègue IA qu'Escouade ne mesure pas ({@link estMesure}) : c'est ce que voudra le
 * bac à sable (#89), où un quota qu'on ne peut pas tenir ne vaut rien. Il n'est pas actif par défaut.
 *
 * Sans budget ni refus de l'inconnu, aucune requête n'est faite et tout tour passe. Un budget qu'on
 * ne peut pas lire refuse, comme toute vérification des contrôles d'entreprise.
 */

export const FENETRE_MS = 24 * 60 * 60 * 1000;

type Installation = {
  database: Database;
  regles: ReglesConsommation;
  maintenant: () => Date;
};

let installation: Installation | undefined;

/** Au démarrage du serveur. Sans installation (un test, un script), tout tour passe. */
export function installerConsommation(entree: {
  database: Database;
  regles: ReglesConsommation;
  maintenant?: () => Date;
}) {
  installation = {
    database: entree.database,
    regles: entree.regles,
    maintenant: entree.maintenant ?? (() => new Date()),
  };
}

/** Pour les tests. */
export function desinstallerConsommation() {
  installation = undefined;
}

/** Les règles en vigueur, pour l'écran d'administration. */
export function reglesEnVigueur(): ReglesConsommation {
  return installation?.regles ?? SANS_REGLE;
}

export function consommationInstallee(): Installation | undefined {
  return installation;
}

const nombre = (valeur: number) =>
  new Intl.NumberFormat("fr-FR").format(valeur);

export function refusPlafond(plafond: number, consommes: number): string {
  return `Vous avez atteint votre plafond de ${nombre(plafond)} jetons sur 24 heures glissantes (${nombre(consommes)} consommés) : ce tour n'a pas été lancé. Réessayez plus tard, quand une partie de cette consommation aura plus de 24 heures, ou demandez à l'administrateur de relever le plafond.`;
}

export const REFUS_NON_MESURE =
  "Ce déploiement ne mesure pas les jetons de ce collègue IA, qui tourne sur un agent externe, et refuse les tours qu'il ne peut pas mesurer : ce tour n'a pas été lancé. Demandez à l'administrateur.";

/**
 * Un tour sans navigateur refusé par le budget. Nommée comme les autres refus des contrôles
 * (`CapabilityRefusedError`, `agents/turn-admission.ts`), que les relais tiennent pour définitifs :
 * réessayer dans une minute donnerait la même réponse. Sa classe à elle permet à une tâche
 * programmée de compter ce tour « ignoré », comme une pause, et non « en échec » : la règle de
 * lassitude ne doit pas couper une tâche parce que sa personne a atteint son plafond du jour.
 */
export class TourRefuseParLeBudget extends Error {
  override name = "CapabilityRefusedError";
}

export const REFUS_ILLISIBLE =
  "Votre consommation de jetons n'a pas pu être vérifiée : ce tour n'a pas été lancé. Réessayez dans un instant.";

/** La décision, sans base de données : ce que la fonction commune applique une fois les faits lus. */
export function decision(situation: {
  regles: ReglesConsommation;
  /** Jetons de la personne sur les 24 dernières heures. */
  consommes: number;
  /** Escouade mesure les jetons de ce collègue IA. */
  mesure: boolean;
}): string | null {
  const { regles, consommes, mesure } = situation;
  if (!mesure && regles.usageInconnu === "refuser") return REFUS_NON_MESURE;
  const plafond = regles.plafondJournalier;
  if (plafond !== null && consommes >= plafond)
    return refusPlafond(plafond, consommes);
  return null;
}

type Demande = {
  personneId: string;
  agentId: string;
  /** Le tour poursuit un tour déjà admis : il n'est pas coupé. */
  enCours?: boolean;
};

/** La phrase qui refuse ce tour, ou `null` pour l'admettre. */
export function refusDeConsommation(entree: Demande) {
  return verifierConsommation(entree);
}

/** Le titreur n'est pas un agent enregistré. Lui seul sait s'il rend des compteurs. */
export function refusDeTitrage(personneId: string, mesure: boolean) {
  return verifierConsommation(
    { personneId, agentId: "channel.summary" },
    mesure,
  );
}

async function verifierConsommation(
  entree: Demande,
  titreMesure?: boolean,
): Promise<string | null> {
  const installe = installation;
  if (!installe || entree.enCours) return null;
  const { regles, database } = installe;
  // Chaque lecture n'a lieu que si sa règle est posée : sans règle, aucune requête.
  try {
    const mesure =
      regles.usageInconnu === "refuser"
        ? (titreMesure ?? (await estMesure(database, entree.agentId)))
        : true;
    const consommes =
      regles.plafondJournalier === null
        ? 0
        : await jetonsDepuis(
            database,
            entree.personneId,
            new Date(installe.maintenant().getTime() - FENETRE_MS),
          );
    return decision({ regles, consommes, mesure });
  } catch (error) {
    // Jamais la valeur levée : une erreur de base peut porter des détails de connexion.
    console.error(
      JSON.stringify({
        type: "consommation-lecture-echouee",
        agentId: entree.agentId,
        erreur: error instanceof Error ? error.name : typeof error,
      }),
    );
    return REFUS_ILLISIBLE;
  }
}

/**
 * Si une exécution lancée depuis le navigateur poursuit un tour déjà admis : elle reprend une
 * interruption (`resume`), ou elle rapporte au modèle le résultat d'un outil que le navigateur a
 * exécuté (le dernier message est celui d'un outil, pas de la personne).
 *
 * Limite connue : l'historique d'une exécution du navigateur vient du navigateur. Une personne qui
 * fabrique sa requête peut donc passer pour une suite de tour. Le bac à sable (#89) devra vérifier
 * que l'appel d'outil ainsi « répondu » est bien ouvert dans la conversation enregistrée.
 */
export function poursuitUnTour(corps: Record<string, unknown>): boolean {
  if (Array.isArray(corps.resume) && corps.resume.length > 0) return true;
  const messages = corps.messages;
  if (!Array.isArray(messages) || messages.length === 0) return false;
  const dernier: unknown = messages[messages.length - 1];
  return (
    typeof dernier === "object" &&
    dernier !== null &&
    (dernier as { role?: unknown }).role === "tool"
  );
}

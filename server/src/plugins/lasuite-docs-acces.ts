// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * #1151. Ce que Docs dit de l'accès de chaque destinataire d'un courriel aux documents qu'il cite,
 * lu avec le compte de la personne qui l'envoie. Trois réponses, et la prudence décide :
 *
 * - « confirme » : le lien est public, ou Docs nomme l'adresse parmi les accès du document ou de
 *   ses ancêtres, ou c'est l'adresse du compte Docs de la personne ;
 * - « aucun » : le lien est restreint et Docs ne connaît aucun accès pour cette adresse. Seulement
 *   quand c'est sûr : la personne voit tous les accès (propriétaire ou administratrice du document)
 *   et aucun n'est celui d'une équipe, ou le seul accès de la chaîne est le sien ;
 * - « inconnu » : tout le reste. Un lien ouvert aux personnes connectées, une liste des accès que
 *   l'instance n'ouvre pas à son API externe (`document_access`, fermé par défaut dans Docs v6.1.1),
 *   un document illisible, un accès d'équipe. Inconnu ne bloque rien : la carte le dit.
 *
 * L'accès de la personne ne prouve rien pour les autres : il ne compte que pour sa propre adresse.
 * Une invitation en attente n'apparaît pas dans les accès : son destinataire n'a pas encore d'accès.
 */
export type AccesDocs = "confirme" | "aucun" | "inconnu";

export type LectureAccesDocs = {
  /** L'adresse du compte Docs de la personne (`GET users/me/`), ou null quand Docs ne la dit pas. */
  moi: string | null;
  /** `GET documents/{id}/`, ou null quand il ne se lit pas avec le compte de la personne. */
  document: {
    computed_link_reach?: unknown;
    user_role?: unknown;
    nb_accesses_ancestors?: unknown;
  } | null;
  /** `GET documents/{id}/accesses/`, ou null quand Docs ne la rend pas. */
  acces: unknown;
};

/** Les rôles de Docs qui voient tous les accès, adresses comprises (`PRIVILEGED_ROLES`). */
const ROLES_QUI_VOIENT_TOUT = new Set(["owner", "administrator"]);

/** Du plus sûr au moins sûr : un document suffit à rendre l'accès inconnu ou absent. */
const GRAVITE: Record<AccesDocs, number> = {
  confirme: 0,
  inconnu: 1,
  aucun: 2,
};

/** Une adresse comparable : sans espaces, en minuscules, sans le nom qui l'entoure. */
export function adresseComparable(valeur: unknown): string | null {
  if (typeof valeur !== "string") return null;
  const entre = valeur.match(/<([^<>]+)>\s*$/)?.[1] ?? valeur;
  const adresse = entre.trim().toLowerCase();
  return /^[^\s@<>]+@[^\s@<>]+$/.test(adresse) ? adresse : null;
}

type Acces = { adresse: string | null; equipe: boolean };

function accesLus(valeur: unknown): Acces[] | null {
  if (!Array.isArray(valeur)) return null;
  return valeur.map((acces) => {
    const ligne = (acces ?? {}) as { user?: unknown; team?: unknown };
    const user = (ligne.user ?? null) as { email?: unknown } | null;
    return {
      adresse: adresseComparable(user?.email),
      equipe: typeof ligne.team === "string" && ligne.team.trim() !== "",
    };
  });
}

/** L'accès de chaque adresse à un document. Les clés rendues sont les adresses reçues. */
export function accesDesDestinataires(
  lecture: LectureAccesDocs,
  adresses: readonly string[],
): Map<string, AccesDocs> {
  const resultat = new Map<string, AccesDocs>();
  const { document } = lecture;
  const role =
    typeof document?.user_role === "string" && document.user_role !== ""
      ? document.user_role
      : null;
  const portee = document?.computed_link_reach;
  const liste = accesLus(lecture.acces);
  const moi = adresseComparable(lecture.moi);
  // Docs v6.1.1 ne rattache personne à une équipe (`User.teams` rend une liste vide) ; une autre
  // version pourrait le faire : un accès d'équipe laisse l'accès inconnu.
  // Un accès sans adresse lisible pourrait être celui d'un destinataire : la liste n'est alors pas
  // complète pour lui.
  const toutVu =
    role !== null &&
    ROLES_QUI_VOIENT_TOUT.has(role) &&
    liste?.every((acces) => !acces.equipe && acces.adresse !== null) === true;
  // Un seul accès sur le document et ses ancêtres, et la personne a un rôle : c'est le sien.
  const seulAcces = role !== null && document?.nb_accesses_ancestors === 1;
  for (const recue of adresses) {
    const adresse = adresseComparable(recue);
    let acces: AccesDocs = "inconnu";
    if (!document || !adresse) acces = "inconnu";
    else if (portee === "public") acces = "confirme";
    else if (role !== null && adresse === moi) acces = "confirme";
    else if (liste?.some((ligne) => ligne.adresse === adresse))
      acces = "confirme";
    else if (portee === "restricted" && (toutVu || seulAcces)) acces = "aucun";
    resultat.set(recue, acces);
  }
  return resultat;
}

/** Plusieurs documents : pour chaque adresse, la réponse la moins sûre. */
export function accesLeMoinsSur(
  parDocument: readonly ReadonlyMap<string, AccesDocs>[],
  adresses: readonly string[],
): Map<string, AccesDocs> {
  return new Map(
    adresses.map((adresse) => {
      let pire: AccesDocs = parDocument.length ? "confirme" : "inconnu";
      for (const lu of parDocument) {
        const acces = lu.get(adresse) ?? "inconnu";
        if (GRAVITE[acces] > GRAVITE[pire]) pire = acces;
      }
      return [adresse, pire];
    }),
  );
}

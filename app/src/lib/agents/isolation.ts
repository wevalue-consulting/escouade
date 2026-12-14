import { t } from "@/lib/i18n";
/**
 * The words for Isolated Bots, said the same way in the New Bot sheet and on a Bot's Setup row.
 *
 * Kept together because they answer one question from two places, and a reader who meets the
 * tooltip when making a Bot should meet the same sentence when they come back to change it.
 */

/** What Isolated means. */
export const ISOLATED_EXPLAINED = t(
  "Fonctionne sur son propre ordinateur. Rien de ce qu'il fait ne peut atteindre les fichiers ou les connexions de vos autres collègues IA. Coûte plus cher à faire tourner.",
  "Runs in its own computer. Nothing it does can reach your other Bots' files or logins. Costs more to run.",
);

/** Added for a public Bot, whose one computer is everybody's. */
export const ISOLATED_PUBLIC = t(
  "Toutes les personnes qui utilisent ce collègue IA partagent cet ordinateur.",
  "Everyone who uses this Bot shares that computer.",
);

/**
 * Said on an isolated Bot's Visibility row. Its one computer is shared by everybody who uses it, so a public one shares
 * whatever anybody signed in to there with everybody else, as a shared Bot's computer does across the industry. Said
 * before it is made public, and while it is.
 */
export const ISOLATED_PUBLIC_SHARES_LOGINS = t(
  "Toutes les personnes qui l'utilisent partagent son ordinateur : tout compte connecté dessus est aussi le leur.",
  "Everyone who uses it shares its computer, so anything signed in to there is theirs too.",
);

/** The same, said to the owner of a private isolated Bot before they make it public. */
export const ISOLATED_MAKING_PUBLIC = t(
  "Le rendre public partage son ordinateur, et tout compte connecté dessus, avec toutes les personnes qui l'utilisent.",
  "Making it public shares its computer, and anything signed in to there, with everyone who uses it.",
);

/**
 * Escouade (#605) : dit au propriétaire d'un collègue IA isolé et privé, là où il le publie. Publié, son ordinateur
 * reste le sien : toute autre personne prend le sien avec lui, jamais celui-là, qui porte ses sessions.
 */
export const ISOLATED_PUBLISHED = t(
  "Son ordinateur isolé reste le vôtre. Les personnes à qui vous le publiez n'y travaillent jamais. Elles n'ont pas accès aux sites auxquels vous vous êtes connecté sur cet ordinateur.",
  "Its isolated computer stays yours. The people you publish it to never work on it. They can't reach the sites you signed in to on this computer.",
);

/** Why it cannot be ticked on this deployment. */
export const ISOLATION_UNAVAILABLE = t(
  "Ce déploiement ne peut pas donner un ordinateur à part à un collègue IA.",
  "This deployment can't give a Bot a computer of its own.",
);

/** Why it cannot be ticked by this person. */
export const ISOLATION_NOT_ALLOWED = t(
  "Votre administrateur a désactivé pour vous les collègues IA isolés.",
  "Your admin turned off Isolated Bots for you.",
);

/** An isolated Bot whose owner lost the switch, which keeps running on their shared computer. */
export const ISOLATION_WITHDRAWN = t(
  "Votre administrateur a désactivé les collègues IA isolés : ce collègue IA fonctionne donc sur votre ordinateur.",
  "Your admin turned off Isolated Bots, so this Bot runs on your computer.",
);

/** An isolated Bot on a deployment that can no longer make it a computer of its own. */
export const ISOLATION_GONE = t(
  "Ce déploiement ne peut pas donner un ordinateur à part à un collègue IA : ce collègue IA fonctionne donc sur votre ordinateur.",
  "This deployment can't give a Bot a computer of its own, so this Bot runs on your computer.",
);

/** The whole explanation for a Bot of this visibility. */
export function isolatedExplained(isPublic: boolean): string {
  return isPublic
    ? `${ISOLATED_EXPLAINED} ${ISOLATED_PUBLIC}`
    : ISOLATED_EXPLAINED;
}

/** Public ou publié, le collègue IA change de poste avec la personne. */
export function isolatedOnServices(): string {
  return t(
    "Le réglage « Isolé » reste coché. Sur cette instance à services, un collègue IA public ou publié travaille sur l'ordinateur de chaque personne.",
    "Isolated stays selected. On this deployment with services, a public or published Bot works on each person's computer.",
  );
}

export function publicComputerOnServices(): string {
  return t(
    "Sur cette instance à services, un collègue IA public travaille sur l'ordinateur de chaque personne, même si vous cochez « Isolé ».",
    "On this deployment with services, a public Bot works on each person's computer, even if you select Isolated.",
  );
}

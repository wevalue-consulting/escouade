// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Le logo d'Escouade, celui du site escouade-site et du favicon (`public/icons/escouade.svg`) : un
 * carré bleu nuit, un point menthe, deux points violets. Décoratif : le nom du produit est toujours
 * écrit à côté, ou porté par le libellé du lien qui l'entoure.
 *
 * Escouade (#184, spec 10 §1) : le seul dessin de la marque. Il remplace l'orbe d'OpenBot là où elle
 * tenait lieu de marque (page de connexion, entrée « Nouveau collègue IA »), et le composant qui
 * portait le même dessin sous le nom d'OpenBot s'y est fondu (navigateur d'une personne). Il ne
 * s'anime pas de lui-même : `className` le place, le dimensionne ou l'habille. `data-logo` le
 * désigne aux tests.
 */
export function EscouadeLogo({
  size = 32,
  className,
}: {
  size?: number;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      data-logo="escouade"
      height={size}
      viewBox="0 0 32 32"
      width={size}
      xmlns="http://www.w3.org/2000/svg"
    >
      <rect width="32" height="32" rx="8" fill="#0e2c3f" />
      <circle cx="8.6" cy="16" r="4.4" fill="#00e99d" />
      <circle cx="17" cy="16" r="3.4" fill="#8f80ff" />
      <circle cx="24.2" cy="16" r="3.4" fill="#8f80ff" />
    </svg>
  );
}

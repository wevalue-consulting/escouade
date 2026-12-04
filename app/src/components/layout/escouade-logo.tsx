// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/**
 * Le logo d'Escouade, celui du site escouade-site et du favicon (`public/icons/escouade.svg`) : un
 * carré bleu nuit, un point menthe, deux points violets. Décoratif : le nom du produit est toujours
 * écrit à côté, ou porté par le libellé du lien qui l'entoure.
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

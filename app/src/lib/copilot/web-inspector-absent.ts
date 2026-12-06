// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

/*
 * Ce module remplace `@copilotkit/web-inspector` dans le bundle (alias de `app/vite.config.ts`).
 *
 * `@copilotkit/react-core` charge l'inspecteur par un `import()` dynamique, et l'inspecteur importe
 * ses polices depuis `https://fonts.googleapis.com`. Escouade désactive l'inspecteur
 * (`enableInspector={false}` dans `provider.tsx`), mais l'adresse restait dans un morceau du bundle,
 * prête à être chargée. Avec cet alias, le code de l'inspecteur n'est plus livré du tout (#67).
 *
 * Si l'inspecteur était un jour réactivé, l'import échouerait ici : react-core attrape l'échec et
 * l'écrit dans la console, sans rien casser d'autre. Un inspecteur se rebranche par une décision,
 * pas par un réglage.
 */
export {};

// Sans nom de produit : le texte peut atteindre la console, et les tests de nommage le lisent.
throw new Error(
  "Ce build ne livre pas l'inspecteur du SDK : il chargerait des polices depuis Google Fonts.",
);

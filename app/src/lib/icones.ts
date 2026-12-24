// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import attributs from "@tabler/icons-react/dist/esm/defaultAttributes.mjs";

/**
 * Escouade (#2128) : une icône décore, le mot à côté ou l'`aria-label` du bouton dit la chose. Tabler
 * rend un `<svg>` sans `aria-hidden` : un lecteur d'écran y trouvait une image sans nom, et Orca lui
 * en inventait un, tiré de l'adresse du lien (« credentials image »). Elles sont donc cachées par
 * défaut, ici et une seule fois, dans les attributs que Tabler donne à toutes ses icônes (RGAA 1.2).
 *
 * Une icône seule qui dit quelque chose se nomme et se montre :
 * `<IconAlertTriangle aria-hidden={undefined} aria-label={t("…", "…")} role="img" />`.
 *
 * Importé par `main.tsx` avant toute autre chose. C'est la variante ESM, celle que Vite embarque :
 * `bun test` charge la variante CommonJS du paquet, où les icônes gardent les attributs d'origine.
 */
for (const jeu of Object.values(attributs)) jeu["aria-hidden"] = true;

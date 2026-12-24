// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { readdirSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants, gzip } from "node:zlib";
import type { Plugin } from "vite";

/**
 * Escouade (#2099) : la forme compressée des fichiers de l'interface, écrite une fois, à la
 * construction, à côté de chacun. Le serveur l'envoie telle quelle
 * (`server/src/fichiers-de-l-interface.ts`).
 *
 * Les deux formes servent : un navigateur ne demande `br` qu'en HTTPS ou sur sa propre machine, et
 * une instance en HTTP sur un réseau interne ne reçoit donc que `gzip`. La page `index.html` n'est pas
 * compressée : elle pèse moins de 3 Ko. Les images et les polices le sont déjà.
 */
const A_COMPRESSER = /\.(?:js|mjs|css|svg|json|webmanifest|txt|wasm)$/;
const TAILLE_MINIMALE = 1024;

const enBrotli = promisify(brotliCompress);
const enGzip = promisify(gzip);

export async function compresserLeDossier(dossier: string): Promise<number> {
  const fichiers = readdirSync(dossier, {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entree) => entree.isFile() && A_COMPRESSER.test(entree.name))
    .map((entree) => path.join(entree.parentPath, entree.name));
  await Promise.all(
    fichiers.map(async (fichier) => {
      const contenu = await readFile(fichier);
      if (contenu.length < TAILLE_MINIMALE) return;
      const [br, gz] = await Promise.all([
        enBrotli(contenu, {
          params: {
            [constants.BROTLI_PARAM_QUALITY]: 10,
            [constants.BROTLI_PARAM_SIZE_HINT]: contenu.length,
          },
        }),
        enGzip(contenu, { level: 9 }),
      ]);
      // Une forme qui ne gagne rien n'est pas écrite : le serveur envoie alors le fichier.
      if (br.length < contenu.length) await writeFile(`${fichier}.br`, br);
      if (gz.length < contenu.length) await writeFile(`${fichier}.gz`, gz);
    }),
  );
  return fichiers.length;
}

export function fichiersCompresses(): Plugin {
  return {
    name: "escouade-fichiers-compresses",
    apply: "build",
    enforce: "post",
    // Après `writeBundle` : les fichiers de `public/` sont copiés, et les contrôles passés.
    writeBundle: {
      order: "post",
      sequential: true,
      async handler(options) {
        if (options.dir) await compresserLeDossier(options.dir);
      },
    },
  };
}

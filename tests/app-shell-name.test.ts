// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import { afterEach, expect, test } from "bun:test";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { indexHtmlNamed, manifestNamed } from "../scripts/app-shell-name";
import { writeAppConfig } from "../scripts/generate-app-config";

/**
 * Escouade (#193, spec 10 §6) : le titre de la page et le manifeste prennent le nom du paquet utilisé
 * pour construire l'image, comme `appConfig`. `scripts/generate-app-config.ts` les écrit.
 */
const REPO = join(import.meta.dir, "..");
const SERVICE_PUBLIC = join(REPO, "examples", "service-public");

const temporary: string[] = [];
afterEach(async () => {
  for (const directory of temporary.splice(0))
    await rm(directory, { recursive: true, force: true });
});

/** Un dépôt réduit à ce que le script écrit, avec l'index et le manifeste du dépôt. */
async function projectCopy(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "escouade-app-shell-"));
  temporary.push(root);
  await mkdir(join(root, "app", "public"), { recursive: true });
  await cp(join(REPO, "app", "index.html"), join(root, "app", "index.html"));
  await cp(
    join(REPO, "app", "public", "manifest.webmanifest"),
    join(root, "app", "public", "manifest.webmanifest"),
  );
  return root;
}

/** Le paquet par défaut, recopié avec un autre nom de produit. */
async function packageNamed(product: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "escouade-paquet-"));
  temporary.push(directory);
  await cp(SERVICE_PUBLIC, directory, { recursive: true });
  const brand = join(directory, "brand.yaml");
  const original = await readFile(brand, "utf8");
  const renamed = original.replace(
    /product_name: .*/,
    `product_name: ${product}`,
  );
  expect(renamed).not.toBe(original);
  await writeFile(brand, renamed);
  return directory;
}

test("avec le paquet par défaut, le script laisse l'index et le manifeste du dépôt tels quels", async () => {
  const root = await projectCopy();
  await writeAppConfig(root, SERVICE_PUBLIC);
  expect(await readFile(join(root, "app", "index.html"), "utf8")).toBe(
    await readFile(join(REPO, "app", "index.html"), "utf8"),
  );
  expect(
    await readFile(join(root, "app", "public", "manifest.webmanifest"), "utf8"),
  ).toBe(
    await readFile(join(REPO, "app", "public", "manifest.webmanifest"), "utf8"),
  );
});

test("un paquet renommé donne son nom au titre, à l'application installée et à appConfig", async () => {
  const root = await projectCopy();
  await writeAppConfig(root, await packageNamed("Brigade & Cie"));

  const html = await readFile(join(root, "app", "index.html"), "utf8");
  expect(html).toContain("<title>Brigade &amp; Cie</title>");
  expect(html).toContain(
    '<meta name="apple-mobile-web-app-title" content="Brigade &amp; Cie" />',
  );
  expect(html).not.toContain("Escouade</title>");

  const manifest = JSON.parse(
    await readFile(join(root, "app", "public", "manifest.webmanifest"), "utf8"),
  ) as { name: string; short_name: string; icons: unknown[] };
  expect(manifest.name).toBe("Brigade & Cie");
  expect(manifest.short_name).toBe("Brigade & Cie");
  expect(manifest.icons.length).toBeGreaterThan(0);

  const config = await readFile(
    join(root, "app", "src", "lib", "generated", "application-config.ts"),
    "utf8",
  );
  expect(config).toContain('"productName": "Brigade & Cie"');
});

test("un index ou un manifeste sans les champs à réécrire fait échouer la construction", () => {
  expect(() => indexHtmlNamed("<html></html>", "Brigade")).toThrow();
  expect(() => manifestNamed("{}", "Brigade")).toThrow();
});

test("l'image construit l'app avec le paquet donné en argument, le paquet par défaut sinon", async () => {
  const dockerfile = await readFile(join(REPO, "Dockerfile"), "utf8");
  const build = dockerfile.slice(
    dockerfile.indexOf("FROM deps AS app-build"),
    dockerfile.indexOf("FROM base AS runtime"),
  );
  expect(build).toContain("ARG TENANT_PACKAGE_DIR=../examples/service-public");
  expect(build).toContain(
    'RUN TENANT_PACKAGE_DIR="$TENANT_PACKAGE_DIR" bun run --cwd app build',
  );
});

// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { expect, test } from "bun:test";
import {
  customUrlRefusal,
  parseMcpAllowedHosts,
} from "../src/plugins/catalogue";

/*
 * Les serveurs MCP internes d'une administration (Grist, Docs, messagerie) ne s'ajoutent que si
 * l'exploitant les a nommés dans MCP_ALLOWED_HOSTS. Sans liste, la règle d'origine s'applique.
 */

const none = new Set<string>();

test("sans liste, un serveur interne ou en http reste refusé", () => {
  expect(customUrlRefusal("http://grist-mcp:8000/mcp", none)).toContain(
    "https",
  );
  expect(
    customUrlRefusal("https://grist.ministere.local/mcp", none),
  ).not.toBeNull();
  expect(customUrlRefusal("https://localhost:8101/mcp", none)).not.toBeNull();
});

test("un hôte nommé par l'exploitant est admis, en http comme en https", () => {
  const allowed = parseMcpAllowedHosts(
    " grist-mcp:8000, grist.ministere.local ,localhost:8101",
  );
  expect(customUrlRefusal("http://grist-mcp:8000/mcp", allowed)).toBeNull();
  expect(
    customUrlRefusal("https://grist.ministere.local/mcp", allowed),
  ).toBeNull();
  expect(customUrlRefusal("http://localhost:8101/mcp", allowed)).toBeNull();
});

test("la liste vaut pour l'hôte et le port nommés, pas pour les autres", () => {
  const allowed = parseMcpAllowedHosts("localhost:8101");
  expect(customUrlRefusal("http://localhost:9999/mcp", allowed)).not.toBeNull();
  expect(customUrlRefusal("http://autre.local/mcp", allowed)).not.toBeNull();
});

test("même nommés, un identifiant dans l'adresse et l'adresse des identifiants du cloud sont refusés", () => {
  const allowed = parseMcpAllowedHosts(
    "grist-mcp:8000,metadata.google.internal",
  );
  expect(
    customUrlRefusal("http://user:secret@grist-mcp:8000/mcp", allowed),
  ).toContain("credential");
  expect(
    customUrlRefusal("http://grist-mcp:8000/mcp?token=abc", allowed),
  ).toContain("credential");
  expect(
    customUrlRefusal("http://metadata.google.internal/mcp", allowed),
  ).toContain("cloud");
});

test("le schéma reste http ou https", () => {
  const allowed = parseMcpAllowedHosts("grist-mcp:8000");
  expect(customUrlRefusal("ftp://grist-mcp:8000/mcp", allowed)).toContain(
    "https",
  );
});

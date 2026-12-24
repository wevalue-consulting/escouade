#!/usr/bin/env bun
// The mutation register: known defects, planted on purpose, that named suites MUST catch.
//
// WHY THIS EXISTS. The defect class this repo's review cycles found most often is not a wrong line;
// it is a suite that cannot tell two things apart that the code must keep apart — a local id and a
// vendor id, a folded and an unfolded status, an absent field and an unreadable one, a scoped query
// and an unscoped one, a call made and a call silently not made. A suite like that stays green when
// the distinction is broken, so nothing fails and nothing changes. Each review wave checked this by
// hand — "five planted identity defects passed 245/245" — and the check was never recorded, so the
// next fake or fixture could re-collapse the distinction without anyone noticing. This file is that
// hand check, written down, so it can be re-run by anyone at any time.
//
// WHAT A RUN DOES, per entry:
//   1. Locates the entry's quoted expression in the target file (see "KEYED BY QUOTED EXPRESSION").
//   2. Runs the entry's test files UNMUTATED, once per distinct file set. They must pass: a mutant
//      "caught" by a suite that was already red proves nothing.
//   3. Runs the same files with the mutation applied IN MEMORY by `mutation-register-preload.ts`,
//      a bun loader plugin that rewrites the module's source as it is imported. The file on disk is
//      never written, so a crash, a timeout or a Ctrl-C cannot leave the tree mutated. The preload
//      leaves a mark when it actually rewrote the module; no mark means the named suites never
//      imported the file, which is the register being wrong, and it fails as such.
//   4. A mutant is KILLED when the run reports at least one `(fail)` test. Only a failing TEST
//      counts — an import error or a crash is not a suite telling the distinction apart.
//
// THE VERDICT, and what each failure means:
//   - an entry with no `survivesUntil` whose mutant SURVIVES → a coverage hole. The named suite
//     cannot see this distinction any more. Fix the suite, not the register.
//   - an entry WITH `survivesUntil` whose mutant is KILLED → the debt is paid. Delete the
//     `survivesUntil` field so the entry starts guarding.
//   - an expression that cannot be located → the guarded code changed. Re-quote it deliberately.
//
// `survivesUntil` IS A RECORD OF DEBT, the same discipline as `server/tests/typecheck-baseline.txt`:
// every entry carrying it is a real defect the suite cannot see today, named by the finding that
// owns it. Removing one because the suite now catches the mutant is always correct. ADDING one to
// an entry that was guarding is not — that is a suite losing coverage, and this check exists to say
// so. A new entry may land with `survivesUntil` only when the hole it records is pre-existing and
// has a finding id.
//
// KEYED BY QUOTED EXPRESSION, NEVER BY `path:line`. A line-keyed list goes red when someone rewraps
// a comment three functions above the guarded code, and people learn to re-baseline it without
// reading. An entry
// names the expression itself. When the expression appears more than once in its file, `anchor`
// names a second quoted expression that occurs EXACTLY ONCE, and the mutated expression is its first
// occurrence after the anchor, within {@link ANCHOR_WINDOW} characters — so deleting the guarded
// line cannot silently re-aim the mutation at a sibling further down the file.
//
// Usage:
//   bun run test:mutations                  # run every entry; exit 1 on any failure above
//   bun run test:mutations <id> [<id> ...]  # run only the named entries
//   bun run test:mutations --list           # print the register without running anything
//
// Suites that need a database read TEST_DATABASE_URL from the environment, as they always do.

import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** How far past its anchor an expression may start and still be the one the entry means. */
export const ANCHOR_WINDOW = 600;

/**
 * The five ways a distinction collapses. Every entry is one of them. `casing` covers every
 * normalization of a vendor word before it is compared: case, padding, and which words the
 * comparison accepts at all.
 */
export type DistinctionKind =
  | "identity"
  | "casing"
  | "absent-vs-unreadable"
  | "query-scope"
  | "call-made";

export interface MutationEntry {
  /** Stable name, used on the command line and in the report. */
  id: string;
  kind: DistinctionKind;
  /** Repo-relative path of the production file the mutation applies to. */
  path: string;
  /** Optional quoted expression occurring exactly once, used to locate a non-unique `find`. */
  anchor?: string;
  /** The exact quoted expression the mutation replaces. */
  find: string;
  /** What it is replaced with. Must still parse: a syntax error is not a kill. */
  replace: string;
  /** Repo-relative test files, 1-3, that must go red under the mutation. */
  tests: string[];
  /** Why this mutation matters, and the watched red it is based on. */
  why: string;
  /** Finding id that owns a KNOWN hole: the mutant is expected to survive until it is fixed. */
  survivesUntil?: string;
}

export const REGISTER: MutationEntry[] = [
  {
    id: "composio-revoke-asks-under-local-id",
    kind: "identity",
    path: "server/src/plugins/composio-client/consent.ts",
    anchor: "async revoke({ account, toolkit }): Promise<boolean> {",
    find: "const userId = account.vendorUserId;",
    replace: "const userId = account.userId;",
    tests: ["server/tests/composio-adapter.test.ts"],
    why: "A8a: withdrawal must ask Composio under the vendor id. Passed 245/245 before A8a; 18 fail after.",
  },
  {
    id: "composio-is-connected-asks-under-local-id",
    kind: "identity",
    path: "server/src/plugins/composio-client/consent.ts",
    anchor: "async isConnected({ account, toolkit }): Promise<boolean> {",
    find: "const userId = account.vendorUserId;",
    replace: "const userId = account.userId;",
    tests: ["server/tests/composio-adapter.test.ts"],
    why: "A8a: the gate ./access asks before running an action must ask under the vendor id. 0 fail before A8a; 3 after.",
  },
  {
    id: "arcade-connection-status-unfolded",
    kind: "casing",
    // K2: every vendor status is folded in ONE place, `vendorStatusOf` in the transport, so the
    // per-site expressions this entry and the next once quoted are gone. Both re-quote the shared
    // fold; each still names the suites that must see it for ITS reader.
    path: "server/src/plugins/arcade.ts",
    find: 'return { kind: "text", text: value.trim().toLowerCase() };',
    replace: 'return { kind: "text", text: value };',
    tests: [
      "server/tests/arcade-adapter-connections.test.ts",
      "server/tests/arcade-adapter-status.test.ts",
    ],
    why: "A vendor-side change of case or padding on connection_status must not change whether somebody is shown as connected.",
  },
  {
    id: "arcade-mint-status-unfolded",
    kind: "casing",
    path: "server/src/plugins/arcade.ts",
    find: 'return { kind: "text", text: value.trim().toLowerCase() };',
    replace: 'return { kind: "text", text: value };',
    tests: ["server/tests/arcade-authorize-status-engine.test.ts"],
    why: "D6: deleting the fold on the mint's own status was reported to leave arcade-authorize-status-engine green, because :118 asserts only BrokerRefusalError, which the allowlist yields anyway. K2 added padded/re-cased allowlist rows that are handed on only when folded.",
  },
  {
    id: "arcade-mint-not-started-dropped",
    kind: "casing",
    path: "server/src/plugins/arcade-adapter.ts",
    find: 'const MINT_AWAITS_CONSENT_STATUSES = new Set(["not_started", "pending"]);',
    replace: 'const MINT_AWAITS_CONSENT_STATUSES = new Set(["pending"]);',
    tests: ["server/tests/arcade-authorize-status-engine.test.ts"],
    why: "D6: not_started, half the allowlist, is untested — a mint that has not begun would be refused as if it were finished. K2 added the not_started rows.",
  },
  {
    id: "arcade-unreadable-authorization-read-as-none",
    kind: "absent-vs-unreadable",
    // K2 moved `authorizationRequirementOf` into the transport, which both readers import.
    path: "server/src/plugins/arcade.ts",
    anchor:
      'if (typeof authorization !== "object" || Array.isArray(authorization)) {',
    find: 'kind: "unreadable",',
    replace: 'kind: "none",',
    tests: [
      "server/tests/arcade-adapter-status.test.ts",
      "server/tests/arcade-auth-provider.test.ts",
      "server/tests/arcade-adapter-connections.test.ts",
    ],
    why: "C2/C2b: an authorization block that cannot be read is not the vendor saying none — reading it as none silently drops the consent requirement.",
  },
  {
    id: "arcade-unreadable-scopes-read-as-none",
    kind: "absent-vs-unreadable",
    path: "server/src/plugins/arcade.ts",
    find: 'return { kind: "unreadable", field: "scopes", shape: shapeOf(scopes) };',
    replace: 'return { kind: "read", scopes: [] };',
    tests: ["server/tests/arcade-vendor-read-contract.test.ts"],
    why: "K2 (C2c): an unreadable oauth2 scopes value read as [] is 'the connection is the grant' on the gate, the catalogue and the grants screen at once.",
  },
  {
    id: "arcade-missing-token-status-read-as-held",
    kind: "absent-vs-unreadable",
    path: "server/src/plugins/arcade-adapter.ts",
    find: 'if (tokenStatus.kind !== "text") {',
    replace:
      'if (tokenStatus.kind !== "text") return [{ action, state: "authorized", scopes, authorization: "held" }]; if (false) {',
    tests: ["server/tests/arcade-vendor-read-contract.test.ts"],
    why: "K2 (A7c): a token_status the listing did not give read as a held grant marked every action of a configured provider authorized for everyone.",
  },
  {
    id: "arcade-unreadable-status-read-as-absent",
    kind: "absent-vs-unreadable",
    path: "server/src/plugins/arcade.ts",
    find: 'return { kind: "unreadable", shape: shapeOf(value) };',
    replace: 'return { kind: "absent" };',
    tests: [
      "server/tests/arcade-vendor-read-contract.test.ts",
      "server/tests/arcade-authorize-status-engine.test.ts",
    ],
    why: "K2 (A7b, L2-b): a present-but-unreadable vendor status read as silence makes a connection live and hands a mint's bearer url on as a redirect.",
  },
  {
    id: "arcade-auth-providers-skip-unreadable",
    kind: "absent-vs-unreadable",
    path: "server/src/plugins/arcade-adapter.ts",
    find: "unreadable ??= { action, field: read.field, shape: read.shape };",
    replace: "void action;",
    tests: [
      "server/tests/arcade-adapter-connections.test.ts",
      "server/tests/arcade-auth-provider.test.ts",
    ],
    why: "C2b: restoring the silent skip of an unreadable authorization in authProvidersNamedBy turned 3 refusals back into answers (35 pass / 3 fail).",
  },
  {
    id: "composio-account-listing-unscoped-by-person",
    kind: "query-scope",
    path: "server/src/plugins/composio-client/context.ts",
    find: "userIds: [userId],",
    replace: "",
    tests: ["server/tests/composio-adapter.test.ts"],
    why: "A8a: an account listing without its userIds filter reads everybody's accounts as this person's. 5 fail before A8a's honest fakes; 23 after.",
  },
  {
    id: "arcade-connection-listing-unscoped-by-person",
    kind: "query-scope",
    path: "server/src/plugins/arcade-adapter.ts",
    anchor: "client.admin.userConnections.list({",
    find: "user_id: vendorUserId,",
    replace: "",
    tests: [
      "server/tests/arcade-adapter-connections.test.ts",
      "server/tests/arcade-adapter.test.ts",
    ],
    why: "A6b: the connection listing must be scoped to this person, or somebody else's connection answers isConnected and is what revoke deletes.",
  },
  {
    id: "disconnect-never-asks-the-vendor",
    kind: "call-made",
    path: "server/src/plugins/plugin-store/connections.ts",
    find: "const ended = await broker.revoke({",
    replace:
      "const ended = await ((_skipped: unknown) => Promise.resolve(false))({",
    tests: [
      "server/tests/arcade-disconnect-route.test.ts",
      "server/tests/arcade-disconnect-cascade.test.ts",
    ],
    why: "C8c: a disconnect that never asks the vendor to withdraw leaves a live account behind a deleted local row.",
  },
  // Lecture des PDF joints (#40). Les trois familles demandées : extraction coupée, limite
  // contournée, type usurpé. Toutes côté parent : le processus enfant (`pdf-text-child.ts`) n'est
  // jamais importé par un test, donc ce registre ne peut pas le muter ; ses mutants à la main sont
  // consignés dans la PR.
  {
    id: "pdf-upload-skips-extraction",
    kind: "call-made",
    path: "server/src/channels/attachments.ts",
    find: "const read = await readAttachedPdf(bytes, extractPdfText, actor.id);",
    replace:
      "const read = { ok: true, value: null } as unknown as Awaited<ReturnType<typeof readAttachedPdf>>;",
    tests: ["server/tests/pdf-attachments-routes.test.ts"],
    why: "#40 : un envoi qui ne lit plus le PDF accepte un scan, un PDF chiffré ou cassé sans rien dire à la personne.",
  },
  {
    id: "pdf-turn-skips-extraction",
    kind: "call-made",
    path: "server/src/channels/attachment-parts.ts",
    find: 'if (kind === "pdf") return pdfPart(id, attachment, budget);',
    replace: "if (false) return pdfPart(id, attachment, budget);",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40 : un tour qui ne passe plus par la lecture du PDF n'en donne pas le texte au modèle.",
  },
  {
    id: "pdf-extractor-size-check-bypassed",
    kind: "call-made",
    path: "server/src/documents/pdf-text.ts",
    find: "if (bytes.byteLength > limits.maxBytes) {",
    replace: "if (false) {",
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40 : la taille se vérifie avant de lancer un processus ; sans elle, un fichier trop gros est analysé.",
  },
  {
    id: "pdf-timeout-never-kills",
    kind: "call-made",
    path: "server/src/documents/pdf-text.ts",
    find: 'const timer = setTimeout(() => kill("timeout"), limits.timeoutMs);',
    replace: "const timer = setTimeout(() => {}, limits.timeoutMs);",
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40 : un PDF qui fait boucler l'analyse doit être arrêté au délai, pas tenir un des deux créneaux.",
  },
  {
    id: "pdf-memory-never-kills",
    kind: "call-made",
    path: "server/src/documents/pdf-text.ts",
    find: "if (resident !== null && resident > limits.maxMemoryBytes) {",
    replace: "if (false) {",
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40 : une bombe de décompression doit être tuée à son plafond de mémoire, pas au délai.",
  },
  {
    id: "pdf-output-never-capped",
    kind: "call-made",
    path: "server/src/documents/pdf-text.ts",
    find: "if (received > outputCeiling(limits)) {",
    replace: "if (false) {",
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40 : un enfant qui inonde sa sortie doit être coupé au plafond, avant de remplir la mémoire du serveur.",
  },
  {
    id: "pdf-child-reply-trusted",
    kind: "identity",
    path: "server/src/documents/pdf-text.ts",
    find: "if (isPdfText(value, limits)) {",
    replace: "if (true) {",
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40 : la réponse de l'enfant est vérifiée contre les limites ; un enfant compromis ne dicte pas sa taille.",
  },
  {
    id: "pdf-child-inherits-environment",
    kind: "query-scope",
    path: "server/src/documents/pdf-text.ts",
    find: 'env: { DO_NOT_TRACK: "1" },',
    replace: 'env: { ...process.env, DO_NOT_TRACK: "1" },',
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40 : l'enfant qui lit un PDF ne voit ni l'adresse de la base ni aucune clé.",
  },
  {
    id: "pdf-extractor-skips-signature",
    kind: "identity",
    path: "server/src/documents/pdf-text.ts",
    find: 'if (!hasPdfSignature(bytes)) return { ok: false, reason: "not-pdf" };',
    replace: 'if (false) return { ok: false, reason: "not-pdf" };',
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40, type usurpé : la lecture revérifie la signature, pour un appelant qui ne l'aurait pas fait.",
  },
  {
    id: "pdf-sniff-ignores-signature",
    kind: "identity",
    path: "server/src/channels/attachment-mime.ts",
    find: "if (hasPdfSignature(bytes)) return ACCEPTED_PDF_MIME;",
    replace: "if (false) return ACCEPTED_PDF_MIME;",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40 : le type d'un PDF se lit dans ses octets ; sans la signature, un PDF annoncé texte serait rangé comme texte.",
  },
  {
    id: "pdf-claim-without-signature-kept",
    kind: "identity",
    path: "server/src/channels/attachment-mime.ts",
    anchor: "if (normalizedClaim === ACCEPTED_PDF_MIME) {",
    find: 'return "application/octet-stream";',
    replace: "return ACCEPTED_PDF_MIME;",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40, type usurpé : un fichier annoncé application/pdf sans la signature n'est pas un PDF.",
  },
  {
    id: "pdf-text-not-marked-untrusted",
    kind: "identity",
    path: "server/src/channels/attachment-parts.ts",
    find: 'markUntrusted(read.value.text, "PDF attachment")',
    replace: "read.value.text",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40 : le texte d'un PDF est un contenu non fiable, comme une page web ; sans l'enveloppe, il parle au modèle comme la personne.",
  },
  // `read_file` du connecteur Microsoft 365 (#27) lit aussi les PDF, par le même lecteur.
  {
    id: "graph-pdf-read-as-text",
    kind: "call-made",
    path: "server/src/plugins/microsoft-graph.ts",
    find: "if (pdf) {",
    replace: "if (false) {",
    tests: ["server/tests/microsoft-graph-pdf.test.ts"],
    why: "#40 : un PDF de SharePoint qui ne passe plus par le lecteur arrive au modèle en octets bruts, sans plafond de pages ni de temps.",
  },
  {
    id: "graph-pdf-size-metadata-ignored",
    kind: "call-made",
    path: "server/src/plugins/microsoft-graph.ts",
    find: 'pdf && typeof file.size === "number" && file.size > MAX_PDF_BYTES',
    replace: "false",
    tests: ["server/tests/microsoft-graph-pdf.test.ts"],
    why: "#40 : un PDF que Graph annonce au-delà de 8 Mo est refusé avant d'être téléchargé.",
  },
  {
    id: "graph-pdf-download-never-capped",
    kind: "call-made",
    path: "server/src/plugins/microsoft-graph.ts",
    find: "if (received > maxBytes) return null;",
    replace: "if (false) return null;",
    tests: ["server/tests/microsoft-graph-pdf.test.ts"],
    why: "#40 : le plafond sauté. Graph peut annoncer une petite taille et servir un corps sans fin ; c'est le plafond sur les octets reçus qui arrête le téléchargement.",
  },
  {
    id: "pdf-extractor-ignores-per-call-cap",
    kind: "call-made",
    path: "server/src/documents/pdf-text.ts",
    find: "? Math.min(limits.maxCharacters, asked)",
    replace: "? limits.maxCharacters",
    tests: ["server/tests/microsoft-graph-pdf.test.ts"],
    why: "#40 : le texte d'un PDF lu par read_file doit tenir dans un résultat d'outil, coupé par le lecteur avec sa note, pas au hasard par la troncature générique.",
  },
  // Corrections de la revue d'agent (#40, reprise du 2026-12-04).
  {
    id: "pdf-budget-charges-bytes-only",
    kind: "call-made",
    path: "server/src/channels/attachment-parts.ts",
    find: "? Math.max(storedBytes, PDF_LIMITS.maxCharacters)",
    replace: "? storedBytes",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40, limite contournée : 2,5 Ko de PDF rendent 120 000 caractères. Débitée de ses seuls octets, une partie PDF laissait passer des centaines de millions de caractères sous un budget à peine entamé.",
  },
  {
    id: "pdf-text-not-cleaned",
    kind: "identity",
    path: "server/src/documents/pdf-text.ts",
    find: "text: cleanText(value.text)",
    replace: "text: value.text as string",
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40 : un glyphe /uniD800 ou une table ToUnicode vers <0000> donnent une demi-paire isolée ou un caractère nul, que le fournisseur du modèle et la colonne jsonb de threads.messages refusent.",
  },
  {
    id: "pdf-reader-shares-the-queue",
    kind: "query-scope",
    path: "server/src/documents/pdf-text.ts",
    find: "if (reader === undefined) return enqueue(bytes, call);",
    replace: "return enqueue(bytes, call);",
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40, déni de service : sans file par personne, une seule personne qui joint des PDF lents prend les deux créneaux et les seize places, et tout le monde entend « réessayez ».",
  },
  {
    id: "pdf-reader-cap-ignored",
    kind: "query-scope",
    path: "server/src/documents/pdf-text.ts",
    find: "if (lane.pending >= limits.maxPerReader)",
    replace: "if (false)",
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40 : les lectures en attente d'une même personne sont bornées ; sans borne, elle empile des promesses sans fin hors de la file commune.",
  },
  {
    id: "pdf-cache-characters-unbounded",
    kind: "call-made",
    path: "server/src/channels/pdf-attachments.ts",
    find: "cachedCharacters > MAX_CACHED_CHARACTERS",
    replace: "false",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40 : le cache du texte des PDF est borné en caractères ; sans cette borne, il garde jusqu'à 1 024 fois 120 000 caractères.",
  },
  {
    id: "pdf-cache-counted-in-pdfs",
    kind: "call-made",
    path: "server/src/channels/pdf-attachments.ts",
    find: "export const MAX_CACHED_PDFS = 1024;",
    replace: "export const MAX_CACHED_PDFS = 64;",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40 : une borne de 64 PDF se vidait entière à chaque tour d'une conversation qui en comptait 65 ; chaque tour relançait alors un processus par PDF.",
  },
  {
    id: "graph-pdf-download-error-raw",
    kind: "call-made",
    path: "server/src/plugins/microsoft-graph.ts",
    find: "bytes = await readBytesAtMost(response, MAX_PDF_BYTES);\n  } catch {",
    replace:
      "bytes = await readBytesAtMost(response, MAX_PDF_BYTES);\n  } catch (error) {\n    throw error;",
    tests: ["server/tests/microsoft-graph-pdf.test.ts"],
    why: "#40 : un téléchargement de PDF coupé en route (ou abandonné au bout de 30 s) devient un constat en français, pas l'erreur brute du flux.",
  },
  {
    id: "pdf-turn-rereads-unbounded",
    kind: "call-made",
    path: "server/src/channels/attachment-parts.ts",
    find: "budget !== undefined && budget.pdfRereads <= 0",
    replace: "false",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40 : cache vide après un redémarrage, un tour relirait tous les PDF de l'historique à la suite, jusqu'à 20 s chacun ; au-delà de huit, une note.",
  },
  {
    id: "download-evicted-unsaid",
    kind: "absent-vs-unreadable",
    path: "agent-computer/src/downloads.ts",
    find: 'if (oldest.said === "ready")',
    replace: "if (true)",
    tests: ["agent-computer/tests/downloads.test.ts"],
    why: "#1969 : un fichier remplacé avant d'avoir été dit disparaîtrait sans un mot.",
  },
  {
    id: "download-unlisted-unsaid",
    kind: "absent-vs-unreadable",
    path: "agent-computer/src/downloads.ts",
    find: "unlisted += 1;",
    replace: "",
    tests: ["agent-computer/tests/downloads.test.ts"],
    why: "#1969 : les fichiers annulés au-delà de la liste ne seraient dits nulle part.",
  },
  {
    id: "download-running-holds-gestures",
    kind: "query-scope",
    path: "agent-computer/src/downloads.ts",
    find: 'entry.state === "running" && entry.said === undefined',
    replace: 'entry.state === "running"',
    tests: ["agent-computer/tests/downloads.test.ts"],
    why: "#1969 : chaque geste attendrait un fichier déjà dit en route.",
  },
  {
    id: "download-size-not-applied",
    kind: "call-made",
    path: "agent-computer/src/download-size.ts",
    find: "if (size <= bound.maxBytes) continue;",
    replace: "continue;",
    tests: ["agent-computer/tests/downloads.test.ts"],
    why: "#1969 : la limite de taille ne s'appliquerait pas pendant le téléchargement.",
  },
  {
    id: "download-cut-unexplained",
    kind: "absent-vs-unreadable",
    path: "agent-computer/src/downloads.ts",
    find: 'cut === -1 ? "interrupted" : "too_large"',
    replace: '"interrupted"',
    tests: ["agent-computer/tests/downloads.test.ts"],
    why: "#1969 : un fichier annulé pour sa taille se lirait comme une coupure, à refaire.",
  },
  {
    id: "download-over-list-unsaid",
    kind: "absent-vs-unreadable",
    path: "server/src/computer/telechargements.ts",
    find: "Math.max(0, listed.length - MAX_REPORTED) +",
    replace: "0 +",
    tests: ["server/tests/computer-telechargements.test.ts"],
    why: "#1969 : les fichiers au-delà de la liste reçue de l'ordinateur seraient tus.",
  },
  {
    id: "download-too-large-kept",
    kind: "query-scope",
    path: "agent-computer/src/downloads.ts",
    find: "size > limits.maxBytes",
    replace: "false",
    tests: ["agent-computer/tests/downloads.test.ts"],
    why: "#1969 : un fichier téléchargé plus gros que la limite du dossier serait gardé et proposé.",
  },
  {
    id: "download-dropped-before-limit",
    kind: "query-scope",
    path: "agent-computer/src/downloads.ts",
    find: "Math.max(0, ready.length - limits.maxHeld)",
    replace: "ready.length - limits.maxHeld",
    tests: ["agent-computer/tests/downloads.test.ts"],
    why: "#1969 : dès trois fichiers en attente, une fin de tranche négative effacerait les plus anciens avant la limite de cinq.",
  },
  {
    id: "download-too-slow-kept",
    kind: "call-made",
    path: "agent-computer/src/downloads.ts",
    find: 'if (done === "late") {',
    replace: "if (false) {",
    tests: ["agent-computer/tests/downloads.test.ts"],
    why: "#1969 : un téléchargement sans fin ne serait ni annulé, ni effacé, ni dit perdu.",
  },
  {
    id: "download-person-told-to-bot",
    kind: "query-scope",
    path: "agent-computer/src/downloads.ts",
    find: "if (options.botIsDriving && !options.botIsDriving()) return;",
    replace: "",
    tests: ["agent-computer/tests/downloads.test.ts"],
    why: "#1969 : le nom d'un fichier que la personne télécharge pendant qu'elle a la main serait dit au collègue IA.",
  },
  {
    id: "download-replaces-file",
    kind: "call-made",
    path: "agent-computer/src/workspace.ts",
    find: 'if (error.code !== "EEXIST") throw error;',
    replace: "return;",
    tests: ["agent-computer/tests/downloads.test.ts"],
    why: "#1969 : un dépôt sur un fichier existant se dirait fait, sans l'avoir été.",
  },
  {
    id: "download-id-unchecked",
    kind: "identity",
    path: "server/src/computer/telechargements.ts",
    find: "DOWNLOAD_ID.test(id) &&",
    replace: "",
    tests: ["server/tests/computer-telechargements.test.ts"],
    why: "#1969 : un identifiant quelconque entrerait dans la note, hors de l'enveloppe des contenus non fiables.",
  },
  {
    id: "download-note-from-computer",
    kind: "identity",
    path: "server/src/computer/telechargements.ts",
    find: "downloadNote: _ours,",
    replace: "",
    tests: ["server/tests/computer-telechargements.test.ts"],
    why: "#1969 : une note écrite ailleurs qu'ici passerait pour la nôtre.",
  },
  {
    id: "dialog-confirmed-for-the-person",
    kind: "identity",
    path: "agent-computer/src/dialogs.ts",
    find: 'kind === "beforeunload" ? dialog.accept() : dialog.dismiss()',
    replace: "dialog.accept()",
    tests: ["agent-computer/tests/dialogs.test.ts"],
    why: "#1970 : « Envoyer ? » recevrait « OK » d'office, et le formulaire partirait sans que personne l'ait décidé.",
  },
  {
    id: "dialog-person-told-to-bot",
    kind: "query-scope",
    path: "agent-computer/src/dialogs.ts",
    find: "if (options.botIsDriving && !options.botIsDriving())",
    replace: "if (false)",
    tests: ["agent-computer/tests/dialogs.test.ts"],
    why: "#1970 : ce qu'une page demande à la personne qui a la main serait dit au collègue IA.",
  },
  {
    id: "dialog-loop-unbounded",
    kind: "query-scope",
    path: "agent-computer/src/dialogs.ts",
    find: "kept.length >= MAX_DIALOGS",
    replace: "false",
    tests: ["agent-computer/tests/dialogs.test.ts"],
    why: "#1970 : une page qui ouvre des boîtes en boucle ferait grossir la réponse sans borne.",
  },
  {
    id: "dialog-failed-answer-unsaid",
    kind: "absent-vs-unreadable",
    path: "agent-computer/src/dialogs.ts",
    find: 'if (report && answer === "failed") report.answer = answer;',
    replace: "",
    tests: ["agent-computer/tests/dialogs.test.ts"],
    why: "#1970 : une boîte restée sans réponse se dirait annulée, alors que la page peut être bloquée.",
  },
  {
    id: "dialog-notice-to-next-holder",
    kind: "query-scope",
    path: "agent-computer/src/person-dialogs.ts",
    find: "if (now !== heldAt) {",
    replace: "if (heldAt === undefined) {",
    tests: ["agent-computer/tests/person-dialogs.test.ts"],
    why: "#1970 : ce qu'une page a demandé à une personne s'afficherait à la suivante.",
  },
  {
    id: "dialog-notice-to-any-screen",
    kind: "query-scope",
    path: "agent-computer/src/person-dialogs.ts",
    find: "if (current() === undefined || screen === by) return;",
    replace: "if (screen === by) return;",
    tests: ["agent-computer/tests/person-dialogs.test.ts"],
    why: "#1970 : un écran serait retenu alors que personne n'a la main.",
  },
  {
    id: "dialog-notice-to-watcher",
    kind: "query-scope",
    path: "app/src/components/computer/live-screen.tsx",
    find: "if (drivingNow.current)",
    replace: "if (true)",
    tests: ["app/tests/live-screen-page-dialogs.test.tsx"],
    why: "#1970 : qui regarde sans avoir la main lirait ce que la page demande à une autre personne.",
  },
  {
    id: "dialog-cancelled-unsaid",
    kind: "absent-vs-unreadable",
    path: "server/src/computer/boites-de-dialogue.ts",
    find: 'if (answered("cancelled"))',
    replace: "if (false)",
    tests: ["server/tests/computer-boites-de-dialogue.test.ts"],
    why: "#1970 : un envoi arrêté par une boîte de dialogue ne se lirait plus comme non parti.",
  },
  {
    id: "dialog-note-from-computer",
    kind: "identity",
    path: "server/src/computer/boites-de-dialogue.ts",
    find: "dialogNote: _ours,",
    replace: "",
    tests: ["server/tests/computer-boites-de-dialogue.test.ts"],
    why: "#1970 : une note écrite ailleurs qu'ici passerait pour la nôtre.",
  },
  {
    id: "pdf-filename-not-flattened",
    kind: "identity",
    path: "server/src/channels/attachment-parts.ts",
    find: 'return oneLine(cleanText(name.replace(/\\p{Cc}+/gu, " ")), 255);',
    replace: "return cleanText(name);",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40, injection : le nom du fichier est hors de l'enveloppe et vient du navigateur d'un membre ; sur plusieurs lignes, il écrirait sous l'en-tête comme Escouade.",
  },
  {
    id: "pdf-spawn-error-escapes",
    kind: "call-made",
    path: "server/src/documents/pdf-text.ts",
    anchor: "return await runChild(bytes, call, childScript);",
    find: 'return { ok: false, reason: "failed" };',
    replace: 'throw new Error("enfant non lancé");',
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40 : un enfant qui ne se lance pas rend « failed » ; une exception ferait échouer le tour qui relit l'historique et répondre 500 à l'envoi.",
  },
  {
    id: "pdf-child-may-report-crashes",
    kind: "query-scope",
    path: "server/src/documents/pdf-text.ts",
    find: 'env: { DO_NOT_TRACK: "1" },',
    replace: "env: {},",
    tests: ["server/tests/pdf-text.test.ts"],
    why: "#40, rien ne sort : sans DO_NOT_TRACK=1, Bun enverrait à bun.report le rapport d'un plantage de l'enfant, le processus qui lit l'entrée hostile.",
  },
  {
    id: "pdf-turn-reread-outside-lane",
    kind: "query-scope",
    path: "server/src/channels/attachment-parts.ts",
    find: "pdfTextFor(id, attachment.bytes, undefined, budget?.reader)",
    replace: "pdfTextFor(id, attachment.bytes, undefined, undefined)",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40, déni de service : hors de la voie de sa personne, chaque tour lancé en parallèle relit dans la file commune, et une personne seule la remplit.",
  },
  {
    id: "pdf-reread-reader-dropped",
    kind: "query-scope",
    path: "server/src/channels/pdf-attachments.ts",
    find: "extract(bytes, reader === undefined ? {} : { reader })",
    replace: "extract(bytes, {})",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40, déni de service : la voie nommée par le tour doit arriver jusqu'au lecteur de PDF.",
  },
  {
    id: "pdf-budget-reader-dropped",
    kind: "query-scope",
    path: "server/src/channels/attachment-parts.ts",
    find: "...(reader === undefined ? {} : { reader }),",
    replace: "",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40, déni de service : le budget du tour porte la personne jusqu'aux relectures de PDF.",
  },
  {
    id: "pdf-upload-reader-dropped",
    kind: "query-scope",
    path: "server/src/channels/attachments.ts",
    find: "readAttachedPdf(bytes, extractPdfText, actor.id)",
    replace: "readAttachedPdf(bytes, extractPdfText)",
    tests: ["server/tests/pdf-attachments-routes.test.ts"],
    why: "#40, déni de service : l'envoi nomme la voie de la personne ; sans elle, une personne seule remplit la file commune.",
  },
  // OCR des PDF scannés (#108). Le processus enfant (`pdf-text-child.ts`) n'est pas importé par un
  // test : ses mutants, dont « le nombre de pages donné sans avoir lu chaque page », sont consignés
  // dans la PR 283.
  {
    id: "pdf-ocr-follows-redirect",
    kind: "call-made",
    path: "server/src/documents/pdf-ocr.ts",
    find: 'redirect: "error",',
    replace: 'redirect: "follow",',
    tests: ["server/tests/pdf-ocr.test.ts"],
    why: "#108, sortie réseau : le document entier suivrait une redirection vers une adresse que l'exploitant n'a pas écrite.",
  },
  {
    id: "pdf-ocr-pages-beyond-limit-trusted",
    kind: "call-made",
    path: "server/src/documents/pdf-text.ts",
    find: "pages <= limits.maxPages",
    replace: "true",
    tests: ["server/tests/pdf-ocr.test.ts"],
    why: "#108 : un nombre de pages au-delà de maxPages ouvrirait l'OCR pour un PDF dont la fin, peut-être du texte, n'a pas été lue.",
  },
  {
    id: "pdf-ocr-keeps-sending-after-refusal",
    kind: "call-made",
    path: "server/src/documents/pdf-ocr.ts",
    find: "if (DEFINITIVE_REFUSALS.has(response.status)) {",
    replace: "if (false) {",
    tests: ["server/tests/pdf-ocr.test.ts"],
    why: "#108 : après un 401 ou un 403, chaque tour qui relit un PDF scanné renverrait le document entier avec une clé révoquée.",
  },
  {
    id: "pdf-ocr-queued-call-sent-after-refusal",
    kind: "call-made",
    path: "server/src/documents/pdf-ocr.ts",
    anchor:
      "// Arrêté pendant que l'appel attendait dans la file : il ne part pas.",
    find: "if (stoppedBy !== undefined) return stopped();",
    replace: "if (false) return stopped();",
    tests: ["server/tests/pdf-ocr.test.ts"],
    why: "#108 : un appel déjà en file derrière un 401 enverrait encore son document.",
  },
  {
    id: "pdf-ocr-stopped-said-missing",
    kind: "identity",
    path: "server/src/documents/pdf-ocr.ts",
    find: 'const stopped = (): PdfExtraction => ({ ok: false, reason: "ocr-stopped" });',
    replace:
      'const stopped = (): PdfExtraction => ({ ok: false, reason: "scanned" });',
    tests: ["server/tests/pdf-ocr.test.ts"],
    why: "#108 : après un 401 ou un 403, la personne lirait que l'OCR n'existe pas sur l'instance, au lieu de savoir qu'il est arrêté et qu'il faut prévenir l'administrateur.",
  },
  {
    id: "pdf-ocr-not-sent-said-missing",
    kind: "identity",
    path: "server/src/channels/pdf-attachments.ts",
    find: 'if (read.pages === undefined) return { ok: false, reason: "ocr-not-sent" };',
    replace: "if (read.pages === undefined) return read;",
    tests: ["server/tests/pdf-ocr.test.ts"],
    why: "#108 : l'OCR posé, un PDF scanné de plus de 300 pages, ou dont une page ne se lit pas, recevrait la phrase de l'OCR coupé, qui dit à tort que l'OCR n'existe pas ici.",
  },
  {
    id: "pdf-turn-budget-without-reader",
    kind: "query-scope",
    path: "server/src/copilot.ts",
    find: "newInlineBudget(undefined, load.reader)",
    replace: "newInlineBudget()",
    tests: ["server/tests/pdf-turn-reader.test.ts"],
    why: "#40, déni de service : un tour relit ses PDF dans la voie de sa personne ; sans elle, ses tours parallèles remplissent la file commune.",
  },
  {
    id: "graph-pdf-reader-dropped",
    kind: "query-scope",
    path: "server/src/plugins/microsoft-graph.ts",
    find: "          pdfReader(connection),\n          askedText.start,\n",
    replace: "          undefined,\n          askedText.start,\n",
    tests: ["server/tests/microsoft-graph-pdf.test.ts"],
    why: "#40, déni de service : read_file lit dans la voie de la personne ; sans elle, chaque lecture entre directement dans la file commune.",
  },
  {
    id: "graph-pdf-lane-per-token",
    kind: "query-scope",
    path: "server/src/plugins/microsoft-graph.ts",
    find: "return connection.actorId || undefined;",
    replace: "return connection.token || undefined;",
    tests: ["server/tests/microsoft-graph-pdf.test.ts"],
    why: "#40, déni de service : Microsoft 365 émet un jeton neuf à chaque appel ; une voie par jeton serait une voie par lecture, et une personne seule remplirait la file.",
  },
  {
    id: "pdf-filename-keeps-invisibles",
    kind: "identity",
    path: "server/src/channels/attachment-parts.ts",
    find: 'return oneLine(cleanText(name.replace(/\\p{Cc}+/gu, " ")), 255);',
    replace: 'return oneLine(name.replace(/\\p{Cc}+/gu, " "), 255);',
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40, #335, injection : un nom hors de l'enveloppe ne garde aucun caractère de format invisible, qui ferait lire au modèle un autre nom que celui que la personne voit.",
  },
  {
    id: "pdf-cache-key-not-canonical",
    kind: "call-made",
    path: "server/src/channels/pdf-attachments.ts",
    find: "if (!/^[0-9a-f]{32}$/.test(hex)) return attachmentId;",
    replace: "return attachmentId;",
    tests: ["server/tests/pdf-attachments.test.ts"],
    why: "#40, déni de service : chaque graphie d'un même uuid manquerait le cache, forcerait une relecture et chasserait les textes des autres.",
  },
  {
    id: "drive-upload-sent-off-storage",
    kind: "call-made",
    path: "server/src/plugins/lasuite.ts",
    find: "if (url.origin !== storage.origin) return null;",
    replace: "",
    tests: [
      "server/tests/lasuite-drive.test.ts",
      "server/tests/lasuite-drive-config.test.ts",
    ],
    why: "#76 : le contenu d'un dépôt partirait vers toute adresse pré-signée que Fichiers rendrait, hors de LASUITE_DRIVE_STORAGE_URL.",
  },
  {
    id: "drive-upload-carries-person-token",
    kind: "call-made",
    path: "server/src/plugins/lasuite-drive.ts",
    find: '"content-type": uploadType(filename),',
    replace:
      '"content-type": uploadType(filename), authorization: "Bearer " + connection.token,',
    tests: ["server/tests/lasuite-drive.test.ts"],
    why: "#76 : le jeton de la personne partirait au stockage objet avec le contenu déposé, alors qu'il ne doit aller qu'à Fichiers.",
  },
  {
    id: "drive-read-token-off-drive",
    kind: "call-made",
    path: "server/src/plugins/lasuite-drive.ts",
    find: "if (url.origin !== driveOrigin) return null;",
    replace: "",
    tests: ["server/tests/lasuite-drive.test.ts"],
    why: "#76 : read_file suivrait l'`url` d'un fichier hors de Fichiers, avec le jeton de la personne.",
  },
  {
    // #341 : la porte de #76 a déménagé. Le magasin lit maintenant le point de révocation de chaque
    // connecteur par `grantRevocationUrl`, et c'est là que Fichiers reçoit le sien.
    id: "drive-token-not-revoked",
    kind: "call-made",
    path: "server/src/plugins/account-check.ts",
    find: "return laSuiteDriveFor(environment)?.revocationUrl ?? null;",
    replace: "return null;",
    tests: ["server/tests/lasuite-drive-revocation.integration.test.ts"],
    why: "#76 : le jeton Fichiers d'une personne retirée resterait valable chez le fournisseur d'identité, sans révocation.",
  },
  {
    id: "google-notion-token-not-revoked-on-removal",
    kind: "call-made",
    path: "server/src/plugins/account-check.ts",
    find: "return entry.auth.revokeUrl ?? null;",
    replace: "return null;",
    tests: [
      "server/tests/revocation-retrait-google-notion.integration.test.ts",
    ],
    why: "#341 : le jeton Google Drive ou Notion d'une personne retirée, ou d'un connecteur retiré, resterait valable chez le fournisseur.",
  },
];

/** Where in `source` the entry's expression starts, or a sentence saying why it cannot be found. */
export function locate(
  source: string,
  entry: MutationEntry,
): { index: number } | { error: string } {
  const count = (needle: string) => source.split(needle).length - 1;
  if (entry.anchor === undefined) {
    const n = count(entry.find);
    if (n === 1) return { index: source.indexOf(entry.find) };
    return {
      error:
        n === 0
          ? `${entry.path} no longer contains ${JSON.stringify(entry.find)}. The guarded code changed; re-quote the entry deliberately.`
          : `${entry.path} contains ${JSON.stringify(entry.find)} ${n} times. Give the entry an anchor that occurs exactly once.`,
    };
  }
  const anchors = count(entry.anchor);
  if (anchors !== 1) {
    return {
      error: `${entry.path} contains the anchor ${JSON.stringify(entry.anchor)} ${anchors} times; it must occur exactly once.`,
    };
  }
  const after = source.indexOf(entry.anchor) + entry.anchor.length;
  const index = source.indexOf(entry.find, after);
  if (index === -1 || index - after > ANCHOR_WINDOW) {
    return {
      error: `${entry.path} has no ${JSON.stringify(entry.find)} within ${ANCHOR_WINDOW} characters after ${JSON.stringify(entry.anchor)}. The guarded code changed; re-quote the entry deliberately.`,
    };
  }
  return { index };
}

/** `source` with the entry's mutation applied. Throws when the expression cannot be located. */
export function mutate(source: string, entry: MutationEntry): string {
  const found = locate(source, entry);
  if ("error" in found) throw new Error(found.error);
  return (
    source.slice(0, found.index) +
    entry.replace +
    source.slice(found.index + entry.find.length)
  );
}

interface Run {
  exitCode: number;
  failed: number;
  failNames: string[];
  output: string;
}

const RUN_TIMEOUT_MS = 300_000;

function runTests(files: string[], env: Record<string, string>): Run {
  const preload = join(REPO_ROOT, "scripts", "mutation-register-preload.ts");
  const args = ["bun", "test"];
  if (env.MUTATION_REGISTER_ENTRY) args.push("--preload", preload);
  const proc = Bun.spawnSync([...args, ...files], {
    cwd: REPO_ROOT,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
    timeout: RUN_TIMEOUT_MS,
  });
  const output = `${proc.stdout.toString()}\n${proc.stderr.toString()}`;
  const failNames = output
    .split("\n")
    .filter((line) => line.startsWith("(fail)"))
    .map((line) =>
      line.replace(/^\(fail\)\s*/, "").replace(/\s*\[[^\]]*\]$/, ""),
    );
  return {
    exitCode: proc.exitCode ?? -1,
    failed: failNames.length,
    failNames,
    output,
  };
}

type Verdict =
  | "killed"
  | "survived"
  | "not-reached"
  | "unlocatable"
  | "control-red";

interface Outcome {
  entry: MutationEntry;
  verdict: Verdict;
  ok: boolean;
  detail: string;
}

function judge(
  entry: MutationEntry,
  verdict: Verdict,
  detail: string,
): Outcome {
  if (verdict === "killed") {
    return entry.survivesUntil
      ? {
          entry,
          verdict,
          ok: false,
          detail: `${detail}. STALE DEBT: the suite now catches this; delete survivesUntil "${entry.survivesUntil}".`,
        }
      : { entry, verdict, ok: true, detail };
  }
  if (verdict === "survived" && entry.survivesUntil) {
    return {
      entry,
      verdict,
      ok: true,
      detail: `known hole, owned by ${entry.survivesUntil}`,
    };
  }
  return { entry, verdict, ok: false, detail };
}

function main(argv: string[]): number {
  if (argv.includes("--list")) {
    for (const e of REGISTER) {
      console.log(
        `${e.id}  [${e.kind}]  ${e.path}${e.survivesUntil ? `  survivesUntil ${e.survivesUntil}` : ""}`,
      );
    }
    return 0;
  }
  const wanted = argv.filter((a) => !a.startsWith("--"));
  const unknown = wanted.filter((id) => !REGISTER.some((e) => e.id === id));
  if (unknown.length > 0) {
    console.error(`No register entry named ${unknown.join(", ")}.`);
    return 1;
  }
  const entries = wanted.length
    ? REGISTER.filter((e) => wanted.includes(e.id))
    : REGISTER;

  const controls = new Map<string, Run>();
  const outcomes: Outcome[] = [];
  const markDir = mkdtempSync(join(tmpdir(), "mutation-register-"));
  try {
    for (const entry of entries) {
      const target = join(REPO_ROOT, entry.path);
      const before = readFileSync(target, "utf8");
      const found = locate(before, entry);
      if ("error" in found) {
        outcomes.push(judge(entry, "unlocatable", found.error));
        continue;
      }
      const key = [...entry.tests].sort().join(" ");
      let control = controls.get(key);
      if (!control) {
        process.stdout.write(`control  ${key} ... `);
        control = runTests(entry.tests, {});
        controls.set(key, control);
        console.log(control.exitCode === 0 ? "green" : "RED");
      }
      if (control.exitCode !== 0) {
        outcomes.push(
          judge(
            entry,
            "control-red",
            `the named suites fail WITHOUT the mutation (${control.failed} failing), so a kill would prove nothing:\n${control.failNames.join("\n")}`,
          ),
        );
        continue;
      }
      const mark = join(markDir, entry.id);
      process.stdout.write(`mutant   ${entry.id} ... `);
      const run = runTests(entry.tests, {
        MUTATION_REGISTER_ENTRY: entry.id,
        MUTATION_REGISTER_MARK: mark,
      });
      if (readFileSync(target, "utf8") !== before) {
        // The preload never writes, so this is a bug in the register itself. Say so loudly.
        throw new Error(
          `${entry.path} changed on disk during the mutant run. Inspect it with git diff.`,
        );
      }
      let outcome: Outcome;
      if (!existsSync(mark)) {
        outcome = judge(
          entry,
          "not-reached",
          `the named suites never imported ${entry.path}, so the mutation was never applied. Name a suite that exercises it.\n${run.output.slice(-2000)}`,
        );
      } else if (run.failed > 0) {
        outcome = judge(entry, "killed", `${run.failed} test(s) failed`);
      } else {
        outcome = judge(
          entry,
          "survived",
          run.exitCode === 0
            ? "every named test still passes with the distinction broken: COVERAGE HOLE"
            : `no test failed (exit ${run.exitCode}); a crash is not a kill:\n${run.output.slice(-2000)}`,
        );
      }
      console.log(outcome.verdict.toUpperCase());
      outcomes.push(outcome);
    }
  } finally {
    rmSync(markDir, { recursive: true, force: true });
  }

  console.log("");
  for (const o of outcomes) {
    console.log(
      `${o.ok ? "ok  " : "FAIL"}  ${o.verdict.padEnd(11)}  ${o.entry.id}  — ${o.detail}`,
    );
  }
  const failures = outcomes.filter((o) => !o.ok).length;
  console.log(
    `\n${outcomes.length - failures} ok, ${failures} failing, of ${outcomes.length} entries.`,
  );
  return failures === 0 ? 0 : 1;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));

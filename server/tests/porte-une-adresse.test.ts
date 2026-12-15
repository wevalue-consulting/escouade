// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
import { describe, expect, test } from "bun:test";
import { laSuiteErrorDetail } from "../src/plugins/lasuite-docs";
import {
  ADRESSE_RETIREE,
  commeLu,
  markdownText,
  messageDuReseau,
  PORTE_UNE_ADRESSE,
} from "../src/plugins/markdown-link";
import { failureForTheTrail } from "../src/plugins/plugin-store/model";
import {
  CONNEXION_COUPEE,
  CONNEXION_COUPEE_LUE,
  HOTE_INTROUVABLE,
} from "./support/erreurs-reseau";
import { liensLitteraux } from "./support/liens-markdown";

/*
 * Escouade (#476, revue de la PR 468) : les formes d'adresse que `PORTE_UNE_ADRESSE` ne reconnaissait
 * pas. Chacune est reconnue, et le texte qui la porte n'est plus recopié (le modèle n'en lit rien, le
 * registre n'en garde que la cause qui la précède), ou écartée, avec sa raison dans le commentaire
 * de la règle (`server/src/plugins/markdown-link.ts`).
 *
 * Chaque forme reconnue a son voisin qui ne l'est pas, et qui reste recopié tel quel : une règle trop
 * large ferait perdre la phrase qui explique une panne.
 */

const HOTE = "stockage.ministere.test";
const SIGNATURE = "X-Amz-Signature=signature-de-l-adresse";

/** La règle, lue comme le modèle lit le texte. */
const porte = (texte: string) => PORTE_UNE_ADRESSE.test(commeLu(texte));

/**
 * Un message qui porte une adresse : le modèle n'en lit rien (`messageDuReseau`, le défaut), et le
 * registre (`failure` de `mcp.call_failed`, par `failureForTheTrail`) garde la cause qui la précède.
 */
function nonRecopie(cause: string, adresse: string) {
  const message = `${cause} ${adresse}`;
  expect({ message, porte: porte(message) }).toEqual({ message, porte: true });
  expect({ message, modele: messageDuReseau(new TypeError(message)) }).toEqual({
    message,
    modele: "",
  });
  expect({
    message,
    registre: failureForTheTrail(new TypeError(message)),
  }).toEqual({ message, registre: `${cause} ${ADRESSE_RETIREE}` });
}

/**
 * Un message qui ne porte pas d'adresse : recopié tel quel, au modèle comme au registre, son
 * Markdown échappé et rien d'autre (`[` y devient `\[`).
 */
function recopie(message: string) {
  const lu = markdownText(message);
  expect({ message, porte: porte(message) }).toEqual({ message, porte: false });
  expect({ message, modele: messageDuReseau(new TypeError(message)) }).toEqual({
    message,
    modele: lu,
  });
  expect({
    message,
    registre: failureForTheTrail(new TypeError(message)),
  }).toEqual({ message, registre: lu });
}

describe("ce qui reste recopié, quoi que la règle reconnaisse (#476)", () => {
  test("les messages de Bun 1.4.3 cités dans `messageDuReseau`, le nom d'hôte seul compris", () => {
    recopie(
      "ECONNREFUSED: Unable to connect. Is the computer able to access the url?",
    );
    recopie(HOTE_INTROUVABLE);
    recopie("self signed certificate");
    // Ses accents graves sont échappés, et c'est tout.
    expect(messageDuReseau(new TypeError(CONNEXION_COUPEE))).toBe(
      CONNEXION_COUPEE_LUE,
    );
    expect(failureForTheTrail(new TypeError(CONNEXION_COUPEE))).toBe(
      CONNEXION_COUPEE_LUE,
    );
    expect(porte(CONNEXION_COUPEE)).toBe(false);
  });

  test("un texte ordinaire qui porte un point, deux-points ou un `@` : une version, une heure, un nom de fichier", () => {
    for (const message of [
      "release v0.2.12 is required",
      "meeting moved to 10:30",
      "slot 10:30/11:30 is taken",
      "rapport.pdf is too large",
      "Did you mean rapport.pdf?",
      "install bun@1.4.3 first",
      "missing @types/node",
    ])
      recopie(message);
  });
});

describe("un nom d'hôte sans schéma, suivi d'un chemin, d'une requête ou d'une ancre : reconnu (#476)", () => {
  test("le piège est armé : GFM n'en fait pas de lien, mais l'adresse porte sa signature", () => {
    expect(liensLitteraux(`- ${HOTE}/depot/x?${SIGNATURE}`)).toEqual([]);
  });

  test("le message n'est pas recopié au modèle, et le registre n'en garde que la cause", () => {
    nonRecopie("fetch failed:", `${HOTE}/depot/x?${SIGNATURE}`);
    nonRecopie("Unable to connect to", `${HOTE}:9000/depot/x?${SIGNATURE}`);
    nonRecopie("redirected to", `${HOTE}?state=etat-de-reconnexion`);
    nonRecopie("redirected to", `${HOTE}/cb#access_token=jeton`);
    // Un compte devant l'hôte ne le cache pas : l'adresse porte même un secret de plus.
    nonRecopie("proxy refused", `nom:secret@${HOTE}/auth`);
    nonRecopie("see", "xn--ministre-b1a.test/auth?prompt=none");
  });

  test("un `?` ou un `#` qui ouvre une requête ou une ancre, quoi qu'il y ait derrière, hors ponctuation (revue de la PR 491)", () => {
    nonRecopie("redirected to", `${HOTE}#access_token=jeton`);
    // La route d'une application, et sa requête : `#/cb?code=`, `#!/`.
    nonRecopie("redirected to", `${HOTE}#/cb?code=code-de-la-redirection`);
    nonRecopie("redirected to", `${HOTE}#!/cb`);
    // Une clé qui n'est pas en ASCII, une requête qui commence par `&` ou par un crochet.
    nonRecopie("redirected to", `${HOTE}?état=etat-de-reconnexion`);
    nonRecopie("redirected to", `${HOTE}?&sig=signature-de-l-adresse`);
    nonRecopie("redirected to", `${HOTE}?[sig]=signature-de-l-adresse`);
  });

  test("un `?` qui n'ouvre rien : le chaînage optionnel que Bun 1.4.3 recopie, une question (revue de la PR 491)", () => {
    for (const message of [
      // Mesuré avec Bun 1.4.3 : JavaScriptCore recopie l'expression en cause.
      "TypeError: undefined is not an object (evaluating 'response.data?.items.length')",
      "TypeError: undefined is not an object (evaluating 'body.items?.[0].name')",
      "(did you mean config.json?)",
      "Did you mean 'rapport.pdf?'",
      "is it config.json?, or config.yaml?",
    ])
      recopie(message);
  });

  test("ce qui reste : un nom d'hôte seul ou avec son port, une version suivie d'une barre, un chemin de fichier, une abréviation", () => {
    for (const message of [
      `getaddrinfo ENOTFOUND ${HOTE}`,
      `connect ECONNREFUSED ${HOTE}:443`,
      `certificate for ${HOTE} has expired.`,
      "download v0.2.12/linux-x64 failed",
      "Cannot find module '/app/node_modules/pdf.js/build/pdf.mjs'",
      "open ./config.d/app.yaml failed",
      "e.g./i.e. are not allowed here",
    ])
      recopie(message);
  });
});

describe("une adresse encodée en pourcentages : reconnue (#476)", () => {
  test("le message n'est pas recopié au modèle, et le registre n'en garde que la cause", () => {
    nonRecopie(
      "invalid redirect_uri",
      `https%3A%2F%2F${HOTE}%2Fcb%3Fcode%3Dcode-de-la-redirection`,
    );
    // Les deux barres encodées seules, sans schéma, en minuscules ou à barres inverses.
    nonRecopie("invalid next", `%2F%2F${HOTE}%2Fcb`);
    nonRecopie("invalid next", `%2f%2f${HOTE}%2fcb`);
    nonRecopie("invalid share", `%5C%5C${HOTE}%5Cpartage`);
    // Le schéma encodé seul, sans barres : `https:hote/…`, qu'un navigateur complète.
    nonRecopie("invalid next", `https%3A${HOTE}%2Fcb`);
    // Encodée deux fois : une adresse dans le paramètre d'une adresse. Avec ou sans son schéma.
    nonRecopie("invalid next", `https%253A%252F%252F${HOTE}%252Fcb`);
    nonRecopie("invalid next", `%252F%252F${HOTE}%252Fcb`);
  });

  test("ce qui reste : une espace ou une seule barre encodée, un pourcentage", () => {
    for (const message of [
      "rapport%20final.pdf not found",
      "dossier%2Fannexe.pdf not found",
      "quota at 100%",
      "quota at 100% / 50%",
    ])
      recopie(message);
  });
});

describe("une adresse IPv4 sans schéma, suivie d'un chemin, d'une requête ou d'une ancre : reconnue (#476)", () => {
  test("le message n'est pas recopié au modèle, et le registre n'en garde que la cause", () => {
    nonRecopie("Unable to connect to", "10.0.0.5:8443/chemin?prompt=none");
    nonRecopie("Unable to connect to", "10.0.0.5/chemin");
    nonRecopie("fetch failed:", "169.254.169.254/latest/meta-data/");
    nonRecopie("fetch failed:", "10.0.0.5?prompt=none");
    nonRecopie("fetch failed:", "10.0.0.5#/cb?code=code-de-la-redirection");
    // Un ou deux chiffres suivis d'autre chose qu'une fin de mot : un chemin, pas un bloc.
    nonRecopie("fetch failed:", "10.0.0.5/8.txt");
    nonRecopie("fetch failed:", "10.0.0.5/12/x");
  });

  test("ce qui reste : l'adresse seule ou avec son port, un bloc d'adresses", () => {
    for (const message of [
      "connect ECONNREFUSED 10.0.0.5:8443",
      "connect ETIMEDOUT 10.0.0.5",
      "10.0.0.5 is outside 10.0.0.0/8",
      "allowed ranges: 10.0.0.0/8, 172.16.0.0/12.",
      "blocked (192.168.0.0/16)",
      // Un `?` qui n'ouvre rien (revue de la PR 491).
      "(did you mean 10.0.0.5?)",
    ])
      recopie(message);
  });
});

describe("un courriel : écarté, et recopié (#476)", () => {
  test("GFM en fait un lien `mailto:`, que l'interface montre en texte dans le résultat d'un outil", () => {
    expect(liensLitteraux("- chef@ministere.test")).toEqual([
      { url: "mailto:chef@ministere.test", texte: "chef@ministere.test" },
    ]);
  });

  test("il nomme le compte en cause : le message est recopié, au modèle comme au registre", () => {
    recopie("The mailbox chef@ministere.test is not enabled for REST API.");
    recopie(
      "Permission denied for service account escouade@projet.iam.ministere.test",
    );
  });

  test("une adresse qui porte un compte reste reconnue, par son chemin", () => {
    nonRecopie("fetch failed:", `chef@${HOTE}/depot/x?${SIGNATURE}`);
  });
});

describe("une adresse `data:` : écartée, et recopiée (#476)", () => {
  test("GFM n'en fait pas de lien", () => {
    expect(liensLitteraux("- data:text/html;base64,PHA+")).toEqual([]);
  });

  test("le message est recopié, et le mot « data: » d'un message d'erreur aussi", () => {
    recopie("unsupported avatar data:image/png;base64,iVBORw0KGgo=");
    recopie("Invalid data: expected string");
  });
});

describe("le détail d'une erreur de Docs ou de Fichiers suit la même règle (#476)", () => {
  test("un champ qui porte une adresse sans schéma, encodée ou en IPv4 n'est pas recopié ; un courriel l'est", () => {
    expect(
      laSuiteErrorDetail({
        detail: `Storage unavailable: ${HOTE}/depot/x?${SIGNATURE}`,
        value: ["https%3A%2F%2Fidp.ministere.test%2Fauth"],
        source: ["10.0.0.5:8443/auth?prompt=none"],
        owner: ["chef@ministere.test is not a member."],
        title: ["This field is required."],
      }),
    ).toBe(
      "owner: chef@ministere.test is not a member.; title: This field is required.",
    );
  });
});

describe("un nom d'hôte sans point, avec son port, suivi d'un chemin, d'une requête ou d'une ancre : reconnu (#514, point 1)", () => {
  test("le piège est armé : GFM n'en fait pas de lien, mais l'adresse porte sa signature", () => {
    expect(liensLitteraux(`- minio:9000/bucket/x?${SIGNATURE}`)).toEqual([]);
  });

  test("le message n'est pas recopié au modèle, et le registre n'en garde que la cause", () => {
    // Le nom d'un service de Compose, comme le stockage objet d'une pile de développement.
    nonRecopie("fetch failed:", `minio:9000/bucket/x?${SIGNATURE}`);
    nonRecopie(
      "Unable to connect to",
      `lasuite_minio:9000/drive/item?${SIGNATURE}`,
    );
    nonRecopie("Unable to connect to", "localhost:3000/api?token=jeton");
    nonRecopie("Unable to connect to", "localhost:3000/api/files");
    // Une clé d'objet qui commence par une date : un chemin de chiffres, suivi d'autre chose.
    nonRecopie("fetch failed:", `minio:9000/2026/12/x?${SIGNATURE}`);
    nonRecopie("redirected to", "localhost:8080?state=etat-de-reconnexion");
    nonRecopie("redirected to", "localhost:8080#access_token=jeton");
    // Après un compte, ou collé à un deux-points.
    nonRecopie("proxy refused", `nom@minio:9000/bucket/x?${SIGNATURE}`);
    nonRecopie("fetch failed:", `upstream=minio:9000/bucket/x?${SIGNATURE}`);
  });

  test("ce qui reste : le nom seul avec son port, une heure, un compte, une pile d'appels", () => {
    for (const message of [
      "connect ECONNREFUSED minio:9000",
      "connect ECONNREFUSED localhost:5432.",
      "meeting moved to 10:30:00",
      "slot 10:30:00/11:30:00 is taken",
      "retry:1/3 failed",
      "retry:10/20 failed",
      // Un port d'un chiffre n'en est pas un.
      "parse error at line:1/col:5",
      // #558 : deux chiffres, mais une colonne après la barre, et non un chemin.
      "parse error at line:12/col:5",
      "page:2/10",
      "redis:6379/0 is unreachable",
      "at foo (/app/src/x.ts:12:5)",
      "at processTicksAndRejections (node:internal/process/task_queues:95:5)",
      "at <anonymous> (index:12:5)",
      "at Foo.bar (Foo.java:42)",
    ])
      recopie(message);
  });

  test("les voisins relevés par la revue de la PR 491 restent recopiés", () => {
    for (const message of [
      "connect ECONNREFUSED 127.0.0.1:5432",
      "Connect Timeout Error (attempted address: graph.microsoft.com:443, timeout: 10000ms)",
      "Item not found: root:/Documents/Rapport.docx:",
      "Invalid $orderby=receivedDateTime/desc",
      "Quota 1.5/2 Go, 2.5MB/s",
    ])
      recopie(message);
  });
});

describe("une clé et sa valeur après `?` ou `#`, quoi que la clé commence : reconnue (#514, ajout du pilote)", () => {
  test("`hôte#?code=` et `hôte?.sig=`, que la correction de la PR 491 laissait passer, sont reconnus", () => {
    nonRecopie("redirected to", `${HOTE}#?code=code-de-la-redirection`);
    nonRecopie("redirected to", `${HOTE}?.sig=signature-de-l-adresse`);
    nonRecopie("redirected to", `${HOTE}#state=etat-de-reconnexion`);
  });

  test("ce qui reste : le chaînage optionnel de Bun suivi d'une comparaison, un regard en arrière", () => {
    for (const message of [
      // Une comparaison, et non une valeur, après la clé.
      "TypeError: undefined is not an object (evaluating 'res.data?.count==0')",
      "TypeError: undefined is not an object (evaluating 'res.data?.items!==undefined')",
      "TypeError: undefined is not an object (evaluating 'res.data?.count<=limit')",
      "Invalid regular expression: /(?<=a)b/: Invalid group",
    ])
      recopie(message);
  });
});

describe("une ancre seule reste une adresse, comme depuis la PR 491 : sur le doute, rien ne sort (#514)", () => {
  test("un hôte ou un nom de fichier suivi d'une ancre n'est pas recopié, au prix de `README.md#installation`", () => {
    // Le risque qui tranche : un secret nu dans l'ancre, sans clé ni route.
    nonRecopie("redirected to", `${HOTE}#jeton-nu-dans-l-ancre`);
    nonRecopie("see", `${HOTE}#installation`);
    nonRecopie("see", "docs.ministere.test#section-2");
    // Tus à tort, limite acceptée.
    nonRecopie("see", "README.md#installation");
    nonRecopie("no such method", "com.example.Foo#bar");
  });
});

describe("une adresse IPv6 entre crochets, sans schéma, suivie d'un chemin, d'une requête ou d'une ancre : reconnue (#514, point 2)", () => {
  test("le piège est armé : GFM n'en fait pas de lien, mais l'adresse porte sa signature", () => {
    expect(liensLitteraux(`- [fd00::1]:9000/bucket/x?${SIGNATURE}`)).toEqual(
      [],
    );
  });

  test("le message n'est pas recopié au modèle, et le registre n'en garde que la cause", () => {
    nonRecopie("Unable to connect to", `[fd00::1]:9000/bucket/x?${SIGNATURE}`);
    nonRecopie("Unable to connect to", "[fd00::1]:8443/auth?prompt=none");
    nonRecopie("fetch failed:", "[2001:db8::5]/depot/x");
    nonRecopie("fetch failed:", "[::1]:3000/api?token=jeton");
    nonRecopie("fetch failed:", "[::ffff:10.0.0.5]:8443/auth");
    // Avec sa zone, ou suivie d'une ancre qui porte un jeton.
    nonRecopie("fetch failed:", "[fe80::1%eth0]:8443/auth");
    nonRecopie("redirected to", "[fd00::1]#access_token=jeton");
  });

  test("ce qui reste : l'adresse seule ou avec son port, un indice, une tranche", () => {
    for (const message of [
      "connect ECONNREFUSED [fd00::1]:8443",
      "connect ECONNREFUSED [::1]:5432.",
      "connect ECONNREFUSED ::1:5432",
      "listening on [::]:3000",
      "items[0] is undefined",
      "range [1:2] is invalid",
      // Un seul deux-points entre crochets : une heure, pas une adresse IPv6.
      "slot [10:30]/[11:30] is taken",
    ])
      recopie(message);
  });
});

describe("un compte et son secret devant un hôte et son port, sans chemin : reconnus (#514, point 3)", () => {
  test("le piège est armé : GFM fait du secret et de l'hôte un lien `mailto:`", () => {
    expect(liensLitteraux("- nom:secret@proxy.ministere.test:3128")).toEqual([
      {
        url: "mailto:secret@proxy.ministere.test",
        texte: "secret@proxy.ministere.test",
      },
    ]);
  });

  test("le message n'est pas recopié au modèle, et le registre n'en garde que la cause", () => {
    nonRecopie("proxy refused", "nom:secret@proxy.ministere.test:3128");
    nonRecopie("proxy refused", "nom:secret@10.0.0.5:3128");
    nonRecopie("proxy refused", "nom:secret@[fd00::1]:3128");
    nonRecopie("proxy refused", "nom:secret@squid:3128");
    // Un secret qui porte des deux-points, ou encodé ; un port suivi d'un point.
    nonRecopie("proxy refused", "nom:mot:de:passe@squid:3128");
    nonRecopie("proxy refused", "nom:p%40ss@squid:3128.");
    // Après `=` ou un guillemet.
    nonRecopie("invalid", "HTTPS_PROXY=nom:secret@squid:3128");
    nonRecopie("invalid proxy", '"nom:secret@squid:3128"');
  });

  test("ce qui reste : un courriel, un dépôt git, un compte sans secret, une image et son empreinte", () => {
    for (const message of [
      "550 5.1.1 RCPT TO:<chef@ministere.test> rejected",
      "SMTP login failed for chef@smtp.ministere.test:587",
      "Permission denied for git@github.com:org/depot.git",
      "pull nginx:1.27@sha256:0123abcd failed",
      "connect ECONNREFUSED proxy.ministere.test:3128",
    ])
      recopie(message);
  });
});

describe("une requête qui porte une clé et sa valeur, séparée de son hôte : reconnue (#514, point 4)", () => {
  test("un hôte, une fin de ligne, puis son chemin et sa requête : le modèle n'en lit rien, le registre garde la cause et l'hôte", () => {
    const message = `Unable to connect to ${HOTE}\n/depot/x?${SIGNATURE}`;
    expect(porte(message)).toBe(true);
    expect(messageDuReseau(new TypeError(message))).toBe("");
    expect(failureForTheTrail(new TypeError(message))).toBe(
      `Unable to connect to ${HOTE} ${ADRESSE_RETIREE}`,
    );
  });

  test("une fin de ligne entre l'hôte et son port, ou juste après le deux-points : la requête n'est pas recopiée (revue de la PR 525)", () => {
    for (const [avant, apres] of [
      ["fetch failed: minio", `:9000/bucket/x?${SIGNATURE}`],
      ["fetch failed: minio:", `9000/bucket/x?${SIGNATURE}`],
      ["fetch failed: minio", `:9000?${SIGNATURE}`],
      [
        "Unable to connect to [fd00::1]",
        ":8443/auth?state=etat-de-reconnexion",
      ],
      [`Unable to connect to ${HOTE}`, `:443/depot/x?${SIGNATURE}`],
      ["Unable to connect to 10.0.0.5", ":8443/auth?state=etat-de-reconnexion"],
    ]) {
      const message = `${avant}\n${apres}`;
      expect({ message, porte: porte(message) }).toEqual({
        message,
        porte: true,
      });
      expect({
        message,
        modele: messageDuReseau(new TypeError(message)),
      }).toEqual({ message, modele: "" });
      expect({
        message,
        registre: failureForTheTrail(new TypeError(message)),
      }).toEqual({
        message,
        registre: `${markdownText(avant)} ${ADRESSE_RETIREE}`,
      });
    }
  });

  test("le message n'est pas recopié au modèle, et le registre n'en garde que la cause", () => {
    nonRecopie("fetch failed:", `/depot/x?${SIGNATURE}`);
    nonRecopie("redirected to", "?code=code-de-la-redirection");
    nonRecopie("redirected to", "#access_token=jeton");
    nonRecopie("invalid", "redirect_uri=/cb?code=code-de-la-redirection");
    nonRecopie("invalid", "(/cb?state=etat-de-reconnexion)");
  });

  test("ce qui reste : un `?` sans clé ni valeur, une clé sans `?`, un chemin relatif, un chemin de fichier", () => {
    for (const message of [
      "WHERE id = ? AND name=?",
      // #558 : sans blanc, la valeur de `,b` n'est qu'un paramètre de SQL.
      "UPDATE t SET a=?,b=? WHERE id=?",
      "is it config.json? (y/n)",
      "Invalid filter: status=active",
      "Not Found: repos/org/depot/contents/README?ref=main",
      "Cannot find module '/app/src/x.ts'",
    ])
      recopie(message);
  });
});

describe("un chemin, une requête ou une ancre encodés, sans schéma : reconnus (#514, point 5)", () => {
  test("le message n'est pas recopié au modèle, et le registre n'en garde que la cause", () => {
    nonRecopie(
      "fetch failed:",
      `${HOTE}%2Fdepot%2Fx%3FX-Amz-Signature%3Dsignature-de-l-adresse`,
    );
    nonRecopie("invalid next", `${HOTE}%3Fstate%3Detat-de-reconnexion`);
    nonRecopie("invalid next", `${HOTE}%23access_token%3Djeton`);
    nonRecopie("invalid next", `${HOTE}%252Fcb`);
    nonRecopie("fetch failed:", "10.0.0.5%2Fdepot");
    nonRecopie("fetch failed:", "10.0.0.5:8443%2Fauth");
    nonRecopie("fetch failed:", "minio:9000%2Fbucket%2Fx");
    nonRecopie("fetch failed:", "[fd00::1]:8443%2Fauth");
  });

  test("ce qui reste : une espace encodée après un nom de fichier, une barre encodée sans hôte", () => {
    for (const message of [
      "rapport.pdf%20final not found",
      "dossier%2Fannexe.pdf not found",
    ])
      recopie(message);
  });
});

describe("les schémas sans `//` : `javascript:` et `file:` écartés, `mailto:` et `ftp:` à la règle commune (#514, point 6)", () => {
  test("GFM ne fait de lien ni de `javascript:`, ni de `file:`, ni de `ftp:` ; d'un `mailto:` à paramètres, que de ses courriels", () => {
    expect(liensLitteraux("- javascript:alert(1)")).toEqual([]);
    expect(liensLitteraux("- file:/etc/passwd")).toEqual([]);
    expect(liensLitteraux("- ftp:depot.ministere.test/x")).toEqual([]);
    expect(
      liensLitteraux("- mailto:chef@ministere.test?bcc=pirate@ailleurs.test"),
    ).toEqual([
      { url: "mailto:chef@ministere.test", texte: "chef@ministere.test" },
      { url: "mailto:pirate@ailleurs.test", texte: "pirate@ailleurs.test" },
    ]);
  });

  test("`javascript:`, `file:` et `ftp:` sans hôte à point ni port restent recopiés : ni hôte ni requête", () => {
    for (const message of [
      "invalid href javascript:alert(1)",
      "cannot open file:/etc/passwd",
      "cannot open ftp:depot/x",
    ])
      recopie(message);
  });

  test("`mailto:` avec ses paramètres, `ftp:` avec son hôte et son chemin, `file://` : reconnus", () => {
    nonRecopie("invalid link", "mailto:chef@ministere.test?subject=x&body=y");
    nonRecopie("cannot open", "ftp:depot.ministere.test/x");
    nonRecopie("cannot open", "file://serveur/partage/x");
  });
});

describe("le détail d'une erreur de Docs ou de Fichiers suit la même règle (#514)", () => {
  test("un champ qui porte une des formes de #514 n'est pas recopié ; un nom sans point avec son port l'est", () => {
    expect(
      laSuiteErrorDetail({
        detail: `Storage unavailable: minio:9000/bucket/x?${SIGNATURE}`,
        source: ["[fd00::1]:8443/auth?prompt=none"],
        proxy: ["nom:secret@squid:3128"],
        query: ["?code=code-de-la-redirection"],
        value: [`${HOTE}%2Fdepot%3Fsig%3Dx`],
        host: ["connect ECONNREFUSED minio:9000"],
        title: ["This field is required."],
      }),
    ).toBe(
      "host: connect ECONNREFUSED minio:9000; title: This field is required.",
    );
  });
});

/**
 * Un message qu'une exception de #558 recopierait, si rien d'autre dans le texte ne pouvait porter
 * une adresse : le modèle n'en lit rien, et le registre coupe au moins là où il coupait avant #558,
 * au morceau de l'exception ou plus tôt (revue de la PR 995). `registre` est ce qu'il garde.
 */
function tuCommeAvant(message: string, registre: string) {
  expect({ message, porte: porte(message) }).toEqual({ message, porte: true });
  expect({ message, modele: messageDuReseau(new TypeError(message)) }).toEqual({
    message,
    modele: "",
  });
  expect({
    message,
    registre: failureForTheTrail(new TypeError(message)),
  }).toEqual({ message, registre });
}

/*
 * Escouade (#558) : les faux positifs relevés par les revues de la PR 525. Un message n'est recopié
 * que si aucune adresse de la même forme ne passe avec lui : chacun a son voisin, qui porte une
 * adresse et reste tu. Un message qui porte aussi ce que la règle ne voit pas seul reste tu, et le
 * registre coupe au moins là où il coupait avant (revues de la PR 995). Ce que la règle taisait avant
 * et qu'une exception laisse encore passer est nommé à la fin (« recopié, limite acceptée »).
 */
describe("des paramètres de SQL après une clé qui commence par une virgule, sans hôte : recopiés (#558)", () => {
  test("`UPDATE t SET a=?,b=? WHERE id=?` : la valeur de `,b` n'est qu'un `?`, suivi d'un blanc ou de la fin du texte", () => {
    recopie("UPDATE t SET a=?,b=? WHERE id=?");
    recopie("UPDATE t SET a=?,b=? WHERE id=?;");
    recopie("near WHERE: UPDATE t SET a=?,b=?");
    recopie('UPDATE "t" SET "a"=?,"b"=? WHERE "id"=?');
  });

  test("le voisin qui porte une valeur, ou un hôte, reste une adresse", () => {
    nonRecopie("redirected to", "?,code=code-de-la-redirection");
    nonRecopie("redirected to", "?,code=?code-de-la-redirection");
    // Un `?` suivi d'une virgule : ce qui le suit est encore la valeur de la clé.
    nonRecopie("fetch failed:", "/depot/x?sig=?,signature-de-l-adresse");
    nonRecopie("fetch failed:", "/depot/x?,sig=?,signature-de-l-adresse");
    nonRecopie("redirected to", "?,code=?,code-de-la-redirection");
    // Un contrôle n'est pas un blanc : `?jeton` est encore la valeur de la clé (revue de la PR 995).
    nonRecopie("fetch failed:", "/depot/x?,sig=?\u000Bsignature-de-l-adresse");
    nonRecopie("redirected to", "?,code=?\u000Bcode-de-la-redirection");
    // Après un hôte, la règle ne change pas.
    nonRecopie("redirected to", `${HOTE}?,code=?`);
  });

  test("sans virgule devant la clé, une valeur `?` passée à la ligne reste tue, comme sur `main` (revue de la PR 995)", () => {
    for (const [avant, apres] of [
      ["fetch failed: /x?sig=?", "signature-de-l-adresse"],
      ["fetch failed: minio\n:9000/x?sig=?", "signature-de-l-adresse"],
      ["redirected to ?sig=?", "signature-de-l-adresse"],
    ]) {
      const message = `${avant}\n${apres}`;
      expect({ message, porte: porte(message) }).toEqual({
        message,
        porte: true,
      });
      expect({
        message,
        modele: messageDuReseau(new TypeError(message)),
      }).toEqual({ message, modele: "" });
      const registre = failureForTheTrail(new TypeError(message));
      expect(registre).toEndWith(ADRESSE_RETIREE);
      expect(registre).not.toContain("signature-de-l-adresse");
    }
  });

  test("ce qui peut porter une adresse ailleurs dans le texte : tu, et le registre coupe au plus tard aux paramètres (revue de la PR 995)", () => {
    const coupe = `UPDATE t SET ${ADRESSE_RETIREE}`;
    tuCommeAvant("UPDATE t SET a=?,b=?\n?=signature-de-l-adresse", coupe);
    tuCommeAvant("UPDATE t SET a=?,b=? WHERE x=y\n/f?jeton-nu", coupe);
    tuCommeAvant("UPDATE t SET a=?,b=?\nnom:secret@hote.fr", coupe);
    // Une adresse reconnue plus loin : le trou entre les deux ne reste pas au registre.
    tuCommeAvant(
      "UPDATE t SET a=?,b=?\n?=signature-de-l-adresse then https://x.test/a",
      coupe,
    );
    // Un hôte et son `?`, puis la requête à la ligne.
    tuCommeAvant(`UPDATE t SET a=?,b=? failed: ${HOTE}?\n${SIGNATURE}`, coupe);
    // Une valeur ou un `&` passés à la ligne.
    tuCommeAvant("UPDATE t SET a=?,b=?\n;sig=signature-de-l-adresse", coupe);
    tuCommeAvant("UPDATE t SET a=?,b=?\n&jeton-nu", coupe);
    // Un `?` pleine chasse (U+FF1F).
    tuCommeAvant(
      "UPDATE t SET a=?,b=? \uFF1Fsig=signature-de-l-adresse",
      coupe,
    );
    // Devant les paramètres, le premier morceau qui peut porter une adresse coupe.
    tuCommeAvant("#jeton-nu UPDATE t SET a=?,b=?", ADRESSE_RETIREE);
  });

  test("la valeur `?` d'une clé qui ne suit pas le `?,` des paramètres, suivie d'un mot : tue, comme sur `main` (troisième revue de la PR 995)", () => {
    const coupe = `UPDATE t SET ${ADRESSE_RETIREE}`;
    // Elle peut continuer à la ligne.
    tuCommeAvant(
      "UPDATE t SET a=?,b=?\nlist,sig=?\nsignature-de-l-adresse",
      coupe,
    );
    tuCommeAvant("UPDATE t SET a=?,b=?\nsig=?\nsignature-de-l-adresse", coupe);
    tuCommeAvant(
      "UPDATE t SET a=?,b=?\nX-Amz-Signature=?)\nsignature-de-l-adresse",
      coupe,
    );
    // Un blanc ne se distingue pas d'une fin de ligne : `id=?` suivi d'un mot ouvre aussi.
    tuCommeAvant("UPDATE t SET a=?,b=? WHERE id=? AND c=?", coupe);
  });

  test("tu à tort, limite acceptée : trois colonnes ou plus sans blanc, où la valeur de `,b` est `?,c=?`", () => {
    nonRecopie("UPDATE t SET", "a=?,b=?,c=? WHERE id=?");
  });
});

describe("une colonne après le port d'un nom sans point : recopiée (#558)", () => {
  test("`line:12/col:5` : `col:` ou `column:`, puis des chiffres seuls jusqu'à la fin du mot", () => {
    recopie("parse error at line:12/col:5");
    recopie("parse error at line:120/column:42.");
    recopie("YAMLException at line:12/col:5 (bad indentation)");
    // Un `?` en fin de texte ou des paramètres de SQL ailleurs n'ouvrent rien.
    recopie("parse error at line:12/col:5, did you mean config.json?");
    recopie("parse error at line:12/col:5, did you mean config.json?)");
    recopie("UPDATE t SET a=?,b=? at line:12/col:5");
  });

  test("le voisin dont le chemin continue, porte une requête ou un autre mot, reste une adresse", () => {
    nonRecopie("fetch failed:", `minio:9000/col:5/bucket/x?${SIGNATURE}`);
    nonRecopie("fetch failed:", "minio:9000/col:5/bucket/item");
    nonRecopie("fetch failed:", "minio:9000/col:5jeton-nu");
    nonRecopie("fetch failed:", `minio:9000/col:5?${SIGNATURE}`);
    nonRecopie("fetch failed:", "minio:9000/jeton:5");
    nonRecopie("fetch failed:", "minio:9000/col:jeton");
    // Sans le deux-points, ce n'est plus le mot fixé (revue de la PR 995).
    nonRecopie("fetch failed:", "minio:9000/col123");
  });

  test("un `?` après la colonne : une adresse coupée après son `?`, tue (revue de la PR 995)", () => {
    nonRecopie("fetch failed:", "minio:9000/col:5?");
    nonRecopie("fetch failed:", `minio:9000/col:5?\n${SIGNATURE}`);
    nonRecopie("fetch failed:", `minio:9000/col:5?)\n${SIGNATURE}`);
  });

  test("ce qui peut porter une adresse ailleurs dans le texte : tu, et le registre coupe au plus tard à la colonne (revue de la PR 995)", () => {
    const coupe = `fetch failed: ${ADRESSE_RETIREE}`;
    tuCommeAvant(
      "fetch failed: minio:9000/col:5\n?=signature-de-l-adresse",
      coupe,
    );
    tuCommeAvant("fetch failed: minio:9000/col:5\n#jeton-nu", coupe);
    tuCommeAvant(
      "fetch failed: minio:9000/col:5 (evaluating 'res.data?.items')",
      coupe,
    );
    // Ce que la règle ne voit pas seul : un compte et son mot de passe devant un hôte sans port, un
    // chemin passé à la ligne, une requête encodée, une valeur ou un `&` passés à la ligne.
    tuCommeAvant("fetch failed: minio:9000/col:5\nnom:secret@hote.fr", coupe);
    tuCommeAvant(
      "fetch failed: minio:9000/col:5\nhote.fr\n/depot/jeton-nu",
      coupe,
    );
    tuCommeAvant(
      "fetch failed: minio:9000/col:5\ndepot%2Fx%3Fsig%3Djeton-nu",
      coupe,
    );
    tuCommeAvant("fetch failed: minio:9000/col:5;\nsig=jeton-nu", coupe);
    tuCommeAvant("fetch failed: minio:9000/col:5\n&jeton-nu", coupe);
    // Une adresse reconnue plus loin : le trou entre les deux ne reste pas au registre.
    for (const trou of ["nom:secret@hote.fr", "?=jeton-nu", "#jeton-nu"]) {
      tuCommeAvant(
        `fetch failed: minio:9000/col:5\n${trou} then https://x.test/a`,
        coupe,
      );
    }
    // Devant la colonne, le premier morceau qui peut porter une adresse coupe.
    tuCommeAvant(
      "?=signature-de-l-adresse\nat minio:9000/col:5",
      ADRESSE_RETIREE,
    );
  });

  test("une barre au début d'un mot ouvre toujours : un segment de chiffres coupé à la ligne, tu (troisième revue de la PR 995)", () => {
    tuCommeAvant(
      "fetch failed: minio:9000/col:5\n/1234\nabcdef-jeton-nu",
      `fetch failed: ${ADRESSE_RETIREE}`,
    );
    tuCommeAvant(
      `parse error at line:12/col:5 fetch failed: ${HOTE}\n/1234\nabcdef-jeton-nu`,
      `parse error at ${ADRESSE_RETIREE}`,
    );
    tuCommeAvant(
      "fetch failed: minio:9000/col:5 (/1234\nabcdef-jeton-nu",
      `fetch failed: ${ADRESSE_RETIREE}`,
    );
    // Même devant une colonne : `/col:5` n'est l'exception qu'après le port d'un nom sans point.
    tuCommeAvant(
      `parse error at line:12/col:5 ${HOTE}\n/col:5\njeton-nu`,
      `parse error at ${ADRESSE_RETIREE}`,
    );
  });

  test("une barre au milieu d'un mot, devant des chiffres seuls, puis une fin de ligne : tue (quatrième revue de la PR 995)", () => {
    const coupe = `parse error at ${ADRESSE_RETIREE}`;
    // Le segment de chiffres continue à la ligne d'après : `minio:9000/1234abcdef-jeton-nu`.
    tuCommeAvant(
      "parse error at line:12/col:5 fetch failed: minio:9000/1234\nabcdef-jeton-nu",
      coupe,
    );
    tuCommeAvant(
      "parse error at line:12/col:5 fetch failed: depot/1234\nabcdef-jeton-nu",
      coupe,
    );
    tuCommeAvant(
      "parse error at line:12/col:5 fetch failed: 10.0.0.5/12\n34abcdef-jeton-nu",
      coupe,
    );
    tuCommeAvant(
      "parse error at line:12/col:5 fetch failed: minio\n:9000/1234\nabcdef-jeton-nu",
      coupe,
    );
    tuCommeAvant(
      "UPDATE t SET a=?,b=? failed: minio:9000/1234\nabcdef-jeton-nu",
      `UPDATE t SET ${ADRESSE_RETIREE}`,
    );
    tuCommeAvant(
      "fetch failed: minio:9000/col:5 depot/12\n34abcdef-jeton-nu",
      `fetch failed: ${ADRESSE_RETIREE}`,
    );
  });

  test("un `%` séparé de ses deux chiffres par une fin de ligne : tu (quatrième revue de la PR 995)", () => {
    const coupe = `parse error at ${ADRESSE_RETIREE}`;
    tuCommeAvant(
      `parse error at line:12/col:5 fetch failed: ${HOTE}%2\nF1234-jeton-nu`,
      coupe,
    );
    tuCommeAvant(
      `parse error at line:12/col:5 fetch failed: ${HOTE}%\n2F1234-jeton-nu`,
      coupe,
    );
    // Sans hôte devant lui (#1002) : seul le `%` ouvre.
    tuCommeAvant(
      "parse error at line:12/col:5 fetch failed: depot%2\nF1234-jeton-nu",
      coupe,
    );
  });

  test("une fraction à côté d'une exception : tue, comme sur `main` (quatrième revue de la PR 995)", () => {
    // Une barre au milieu d'un mot, devant des chiffres, peut être un chemin coupé à la ligne. Le
    // registre coupe au premier morceau qui peut porter une adresse, et perd ici la cause.
    tuCommeAvant("retry:1/3 at line:12/col:5", ADRESSE_RETIREE);
    tuCommeAvant("retry:10/20 at line:12/col:5", ADRESSE_RETIREE);
    tuCommeAvant(
      "parse error at line:12/col:5 (1/2 done)",
      `parse error at ${ADRESSE_RETIREE}`,
    );
    // Sans exception, la fraction est recopiée, comme avant.
    recopie("retry:1/3 failed");
    recopie("1/2 done");
  });

  test("les trous que la colonne taisait sur `main` restent tus (revue de la PR 995)", () => {
    const coupe = `parse error at ${ADRESSE_RETIREE}`;
    // Une clé sans `?` ni `&` devant elle, sa valeur `?`, puis la suite à la ligne (troisième
    // revue de la PR 995).
    tuCommeAvant(
      "parse error at line:12/col:5 X-Amz-Signature=?\nsignature-de-l-adresse",
      coupe,
    );
    // Un hôte, ou un nom et son port suivis de chiffres, puis `?` et la requête à la ligne.
    tuCommeAvant(
      `parse error at line:12/col:5 fetch failed: ${HOTE}?\njeton-nu`,
      coupe,
    );
    tuCommeAvant(
      `parse error at line:12/col:5 fetch failed: ${HOTE}?\n${SIGNATURE}`,
      coupe,
    );
    tuCommeAvant(
      `parse error at line:12/col:5 minio:9000/5?\n${SIGNATURE}`,
      coupe,
    );
    // Un `@` et une barre inverse, encodés ou non.
    tuCommeAvant(
      "parse error at line:12/col:5 proxy nom:secret%40proxy.test:3128",
      coupe,
    );
    tuCommeAvant("parse error at line:12/col:5 hote.fr%5Cx", coupe);
    tuCommeAvant("parse error at line:12/col:5 hote.fr\\jeton-nu", coupe);
    // La barre après un nom à point suffit à elle seule depuis #1038.
    // La protection de la colonne reste nécessaire pour un mot sans point.
    tuCommeAvant("parse error at line:12/col:5 partage\\jeton-nu", coupe);
    // Les sosies pleine chasse et petits (U+FF03 `＃`, U+FF20 `＠`, U+FF1F `？`…).
    tuCommeAvant("parse error at line:12/col:5 \uFF03jeton-nu", coupe);
    tuCommeAvant("parse error at line:12/col:5 nom:secret\uFF20hote.fr", coupe);
    tuCommeAvant("parse error at line:12/col:5 hote.fr\uFF1Fjeton-nu", coupe);
    for (const sosie of [
      "\uFF03",
      "\uFF05",
      "\uFF06",
      "\uFF0F",
      "\uFF1D",
      "\uFF1F",
      "\uFF20",
      "\uFF3C",
      "\uFE56",
      "\uFE5F",
      "\uFE60",
      "\uFE66",
      "\uFE68",
      "\uFE6A",
      "\uFE6B",
    ]) {
      tuCommeAvant(
        `parse error at line:12/col:5 hote.fr${sosie}jeton-nu`,
        coupe,
      );
    }
  });
});

describe("recopié, limite acceptée : ce que la règle taisait avant #558 et qu'une exception laisse passer (troisième revue de la PR 995)", () => {
  test("sans aucun signe qui puisse porter une adresse, un mot autour d'une exception est recopié", () => {
    // Une fin de ligne se lit comme un blanc. Un mot autour de la colonne : il ne continuerait une
    // adresse que dans le nom du segment `col:5`, où aucun secret ne vit. Un jeton dans un chemin a
    // son propre segment, et toute autre barre ouvre.
    recopie("fetch failed: minio:9000/col:5 abcdef");
    // La valeur de la clé qui commence par une virgule : aucune clé de requête réelle ne
    // commence par une virgule.
    recopie("UPDATE t SET a=?,b=? abcdef");
    // Les sosies que NFKC ne ramène pas à leur forme simple (U+2215, U+2047, U+2550) : aucune
    // adresse réelle ne les porte, et la règle ne les voit nulle part.
    recopie(`parse error at line:12/col:5 ${HOTE}\u2215x\u2047sig\u2550abcdef`);
  });
});

describe("le registre, sans exception de #558 : la cause reste, même quand elle porte un `=` ou une barre (revue de la PR 995)", () => {
  test("seul le morceau qui porte une adresse coupe", () => {
    nonRecopie("request id=42 failed for /app/x.ts:", `https://${HOTE}/x`);
  });
});

describe("un nombre au début d'un mot, suivi d'une requête : tu à tort, limite acceptée (#558)", () => {
  test("`page 2?x=1`, `retry 10/20?x=1`, `Error 42?code=1` se lisent comme un port, son chemin et sa requête", () => {
    nonRecopie("page", "2?x=1");
    nonRecopie("retry", "10/20?x=1");
    nonRecopie("Error", "42?code=1");
  });

  test("le voisin : un hôte et son deux-points, une fin de ligne, puis la même forme, qui porte une adresse", () => {
    for (const [avant, apres] of [
      [`fetch failed: ${HOTE}:`, "2?state=etat-de-reconnexion"],
      ["fetch failed: minio:", `10/20?${SIGNATURE}`],
      ["fetch failed: minio:", `42?${SIGNATURE}`],
    ]) {
      const message = `${avant}\n${apres}`;
      expect({ message, porte: porte(message) }).toEqual({
        message,
        porte: true,
      });
      expect({
        message,
        modele: messageDuReseau(new TypeError(message)),
      }).toEqual({ message, modele: "" });
      expect({
        message,
        registre: failureForTheTrail(new TypeError(message)),
      }).toEqual({
        message,
        registre: `${markdownText(avant)} ${ADRESSE_RETIREE}`,
      });
    }
  });
});

/** Les fins de ligne que `surUneLigne` change en espace. */
const FINS_DE_LIGNE = ["\n", "\r", "\r\n", "\u0085", "\u2028", "\u2029"];

/**
 * Les caractères de contrôle que `cleanText` change en U+FFFD : C0, DEL et C1, sauf la tabulation
 * (un blanc) et les fins de ligne (LF, CR, NEL).
 */
const CONTROLES = [
  ...Array.from({ length: 0x20 }, (_, point) => point),
  ...Array.from({ length: 0x21 }, (_, rang) => 0x7f + rang),
]
  .filter((point) => ![0x09, 0x0a, 0x0d, 0x85].includes(point))
  .map((point) => String.fromCharCode(point));

describe("un caractère de contrôle entre un hôte et son port ou son chemin : la requête n'est pas recopiée (#558)", () => {
  test("le piège est armé : chaque fin de ligne devient une espace, chaque autre contrôle U+FFFD", () => {
    for (const fin of FINS_DE_LIGNE)
      expect({ fin, lu: commeLu(`a${fin}b`) }).toEqual({ fin, lu: "a b" });
    expect(CONTROLES.length).toBe(61);
    expect(CONTROLES).toContain("\u000B");
    expect(CONTROLES).toContain("\u000C");
    for (const controle of CONTROLES)
      expect({ controle, lu: commeLu(`a${controle}b`) }).toEqual({
        controle,
        lu: "a\uFFFDb",
      });
  });

  test("une fin de ligne, quelle qu'elle soit (LF, CR, CRLF, NEL, LS, PS) : le registre garde la cause et l'hôte", () => {
    for (const fin of FINS_DE_LIGNE) {
      const message = `fetch failed: minio${fin}:9000/bucket/x?${SIGNATURE}`;
      expect({ fin, modele: messageDuReseau(new TypeError(message)) }).toEqual({
        fin,
        modele: "",
      });
      expect({
        fin,
        registre: failureForTheTrail(new TypeError(message)),
      }).toEqual({ fin, registre: `fetch failed: minio ${ADRESSE_RETIREE}` });
    }
  });

  test("VT, FF et chaque autre contrôle, avant le port, après son deux-points, avant le chemin ou la requête : le modèle n'en lit rien, le registre garde la cause", () => {
    for (const c of CONTROLES)
      for (const adresse of [
        `minio${c}:9000/bucket/x?${SIGNATURE}`,
        `minio:${c}9000/bucket/x?${SIGNATURE}`,
        `[fd00::1]:8443${c}/auth?state=etat-de-reconnexion`,
        `${HOTE}${c}/depot/x?${SIGNATURE}`,
        `10.0.0.5${c}?state=etat-de-reconnexion`,
      ])
        nonRecopie("fetch failed:", adresse);
  });

  test("ce qui reste : un hôte et son port sans requête, où le contrôle se lit U+FFFD", () => {
    for (const [message, lu] of [
      [
        "connect ECONNREFUSED minio:9000\u000B",
        "connect ECONNREFUSED minio:9000\uFFFD",
      ],
      [
        "connect ECONNREFUSED minio\u000C:9000",
        "connect ECONNREFUSED minio\uFFFD:9000",
      ],
    ]) {
      expect({ message, porte: porte(message) }).toEqual({
        message,
        porte: false,
      });
      expect(messageDuReseau(new TypeError(message))).toBe(lu);
      expect(failureForTheTrail(new TypeError(message))).toBe(lu);
    }
  });
});

/*
 * Escouade (#1002) : une adresse qu'une fin de ligne, ou un autre caractère de contrôle, coupe en
 * deux mots dont aucun ne porte une adresse seul. Avant, chaque mot se lisait seul : l'hôte n'est
 * pas une adresse sans ce qui le suit, et une ancre ou une requête sans clé n'en est pas une sans
 * son hôte. La règle lit maintenant les deux mots ensemble, et le registre chaque mot avec celui qui
 * le précède : à la fin de ligne, la cause et l'hôte restent ; avec un autre contrôle, que le
 * nettoyage change en U+FFFD, l'hôte et la suite forment un seul mot, et partent ensemble.
 */
describe("une ancre ou une requête sans clé, séparée de son hôte par une fin de ligne : tue (#1002)", () => {
  test("les exemples de l'issue : le modèle n'en lit rien, le registre garde la cause et l'hôte", () => {
    for (const suite of [
      "#jeton-nu",
      "/f/ID#CLE-SECRETE",
      "/f?JETON-SECRET",
      "/x?=JETON",
      "#=JETON",
    ])
      tuCommeAvant(
        `fetch failed: ${HOTE}\n${suite}`,
        `fetch failed: ${HOTE} ${ADRESSE_RETIREE}`,
      );
  });

  test("la même chose avec un VT, ou tout autre caractère de contrôle : l'hôte part avec l'adresse", () => {
    for (const c of CONTROLES)
      for (const suite of [
        "#jeton-nu",
        "/f/ID#CLE-SECRETE",
        "/f?JETON-SECRET",
        "/x?=JETON",
      ])
        nonRecopie("fetch failed:", `${HOTE}${c}${suite}`);
  });

  test("une fin de ligne dans le nom, ou dans une adresse IP : le registre garde le morceau d'avant", () => {
    for (const [avant, apres] of [
      ["stockage", `.ministere.test/x?${SIGNATURE}`],
      ["stockage.", `ministere.test/x?${SIGNATURE}`],
      ["stockage.minis", "tere.test#jeton-nu"],
      ["10.0.", "0.5:8443/auth?state=etat-de-reconnexion"],
      ["10.0.0.1", "2:8443/auth?state=etat-de-reconnexion"],
      ["[fd00::1", "]:8443/auth?state=etat-de-reconnexion"],
      // Revue de la PR 1026 : la zone d'une IPv6, un domaine en punycode coupé après un chiffre, un
      // nom sans point coupé devant `_` ou `-`, une clé que n'ouvre ni `?` ni `#` seuls.
      ["[fe80::1%25eth", "0]:8443/auth?state=etat-de-reconnexion"],
      ["[fe80::1%", "25eth0]:8443/auth?state=etat-de-reconnexion"],
      ["[fe80::", "1%25eth0]:8443/auth?state=etat-de-reconnexion"],
      ["stockage.xn--p1", `ai/x?${SIGNATURE}`],
      ["stockage.xn--p1", "ai#jeton-nu"],
      ["lasuite", "_minio:9000/x?jeton-nu"],
      ["lasuite", "-minio:9000/x#jeton-nu"],
      ["stockage", ".ministere.test/x?.sig=jeton-nu"],
      ["stockage.ministere.", "test/x?,sig=jeton-nu"],
    ])
      tuCommeAvant(
        `fetch failed: ${avant}\n${apres}`,
        `fetch failed: ${markdownText(avant)} ${ADRESSE_RETIREE}`,
      );
    // Un VT dans le nom : un seul mot, qui part entier.
    for (const c of CONTROLES) {
      nonRecopie("fetch failed:", `stockage${c}.ministere.test/x?${SIGNATURE}`);
      nonRecopie(
        "fetch failed:",
        `10.0.${c}0.5:8443/auth?state=etat-de-reconnexion`,
      );
    }
  });

  test("un nom sans point et son port, coupés avant ou après le deux-points, puis une ancre : tu", () => {
    for (const [avant, apres] of [
      ["minio", ":9000/x#jeton-nu"],
      ["minio:9000", "/x#jeton-nu"],
      ["minio\n:9000", "/x#jeton-nu"],
      ["minio:", "9000/x#jeton-nu"],
      ["minio:9", "000/x#jeton-nu"],
      [`${HOTE}:`, "8443/f?jeton-nu"],
      ["10.0.0.5/12", "#jeton-nu"],
      // Revue de la PR 1026 : le bloc ou la fraction suivis d'une ponctuation.
      ["10.0.0.5/12.", "#jeton-nu"],
      ["minio:9000/12.", "#jeton-nu"],
    ])
      tuCommeAvant(
        `fetch failed: ${avant}\n${apres}`,
        `fetch failed: ${avant.replace("\n", " ")} ${ADRESSE_RETIREE}`,
      );
  });

  test("coupée juste après son `#`, son `?`, son `%` ou sa première barre : tue", () => {
    for (const [avant, apres] of [
      [`${HOTE}#`, "jeton-nu"],
      [`${HOTE}?`, SIGNATURE],
      [`${HOTE}?,`, "sig=?jeton-nu"],
      [`${HOTE}%2`, "Ff%3Fjeton-nu"],
      [`${HOTE}%`, "2Ff%3Fjeton-nu"],
      ["/", `/${HOTE}/f?jeton-nu`],
    ])
      tuCommeAvant(
        `fetch failed: ${avant}\n${apres}`,
        `fetch failed: ${avant} ${ADRESSE_RETIREE}`,
      );
  });

  test("deux barres, une barre encodée ou un schéma coupés, puis un nom et sa requête : tu (revue de la PR 1026)", () => {
    for (const [avant, apres] of [
      ["//", "minio/x?jeton-nu"],
      ["//", "minio?jeton-nu"],
      ["//", "minio#jeton-nu"],
      ["\\\\", "srv?jeton-nu"],
      ["%2F%2F", "minio%2Fcb%3Fcode%3Djeton-nu"],
      ["%2F%", "2Fminio%2Fcb%3Fcode%3Djeton-nu"],
      ["%2F%2", "Fminio%2Fcb%3Fcode%3Djeton-nu"],
      ["%", "2F%2Fminio%2Fcb%3Fcode%3Djeton-nu"],
      ["%2", "F%2Fminio%2Fcb%3Fcode%3Djeton-nu"],
      ["\\\\", `srv.ministere.test\\partage\\x?${SIGNATURE}`],
      ["http", "s:minio/x?jeton-nu"],
      ["h", "ttps:minio/x?jeton-nu"],
      ["https", ":minio/x?jeton-nu"],
    ])
      tuCommeAvant(
        `fetch failed: ${avant}\n${apres}`,
        `fetch failed: ${markdownText(avant)} ${ADRESSE_RETIREE}`,
      );
    // Les voisins : un commentaire, un pourcentage, une barre inverse qui ne ferme pas un nom.
    recopie("SyntaxError: // TODO here");
    recopie("progress 50% 2F done");
    recopie("invalid escape \\\\ n in pattern");
  });

  test("une fin de ligne suivie d'une indentation, ou deux fins de ligne : une seule coupure (revue de la PR 1026)", () => {
    for (const fin of ["\n    ", "\n\t", "\r\n  ", "\n\n"])
      for (const suite of ["#jeton-nu", "/f?JETON-SECRET"])
        tuCommeAvant(
          `fetch failed: ${HOTE}${fin}${suite}`,
          `fetch failed: ${HOTE} ${ADRESSE_RETIREE}`,
        );
  });

  test("au registre, un contrôle ou un invisible seul entre deux blancs ne sépare pas l'hôte de son ancre (revue de la PR 1026)", () => {
    // Le modèle lit `hote`, des blancs, puis `#jeton-nu` : le registre lit la même chose.
    for (const seul of ["\u000B", "\u0000", "\u200D", "\u000B\u200D"])
      tuCommeAvant(
        `fetch failed: ${HOTE} ${seul} #jeton-nu then https://x.test/`,
        `fetch failed: ${HOTE} ${ADRESSE_RETIREE}`,
      );
  });

  test("un chemin sans hôte, coupé avant la clé de sa requête ou dans la clé : tu", () => {
    for (const [avant, apres] of [
      ["/depot/", `x?${SIGNATURE}`],
      ["/x?X-Amz-", "Signature=signature-de-l-adresse"],
    ])
      tuCommeAvant(
        `fetch failed: ${avant}\n${apres}`,
        `fetch failed: ${avant} ${ADRESSE_RETIREE}`,
      );
  });

  test("au registre, avec une exception : un `?` à la fin d'un mot ouvre, sauf à la fin du texte", () => {
    // Le mot est lu avec le blanc qui le suit, comme dans le texte entier.
    tuCommeAvant(
      `fetch failed: ${HOTE}?\njeton-nu at line:12/col:5`,
      `fetch failed: ${ADRESSE_RETIREE}`,
    );
    recopie("parse error at line:12/col:5, is it config.json?");
  });
});

describe("une barre au milieu d'un mot devant une colonne ouvre : seule celle d'une exception n'ouvre pas (revue de la PR 995)", () => {
  test("`depot/col:5`, une fin de ligne, puis un jeton, à côté d'une colonne : tu", () => {
    tuCommeAvant(
      "fetch failed: depot/col:5\njeton-nu at line:12/col:5",
      `fetch failed: ${ADRESSE_RETIREE}`,
    );
    // Seul, sans exception ailleurs, le mot n'est pas une adresse.
    recopie("depot/col:5 parse error");
    recopie("parse error at line:12/col:5");
  });
});

describe("tu à tort, limite acceptée : un blanc ne se distingue pas d'une fin de ligne (#1002)", () => {
  test("un nom de fichier, une version, un hôte, un `?` ou un chemin, un blanc, puis une ancre, une requête ou une clé", () => {
    // Le registre garde le mot d'avant : seul, il ne porte pas d'adresse.
    for (const [avant, apres] of [
      ["see README.md", "#installation"],
      ["error: script failed (see build.log", "#3)"],
      ["invalid range 10.0.0.0/8", "#2"],
      ["see docs.exemple.fr", "/guide#install"],
      ["ERROR:", "42#x"],
      ["NoMethodError: undefined method.", "Array#map is not defined"],
      ["Path /", "/tmp is not allowed"],
      // Revue de la PR 1026.
      ["Failed to load", ".github/workflows/ci.yml#L12"],
      ["Is it config.json?", "debug=true is not allowed"],
      ["Step 1?", "answer=yes"],
      ["Error 42?", "key=value"],
      ["File /tmp/x", "foo?a=1 not found"],
      ["ERROR:", "404?retry"],
      ["invalid escape \\", "\\n in pattern"],
      ["[a", "b]#x"],
    ])
      tuCommeAvant(
        `${avant} ${apres}`,
        `${markdownText(avant)} ${ADRESSE_RETIREE}`,
      );
  });

  test("deux barres, deux barres inverses, un drapeau, un schéma ou une barre encodée, un blanc, puis la suite d'une adresse (deuxième revue de la PR 1026)", () => {
    for (const [avant, apres] of [
      ["error at //", "src/app.ts#L12"],
      ["see //", "issue#42"],
      ["unknown flag", "--port:3000/x"],
      ["docker run", "-p:8080/tcp failed"],
      ["use \\\\", "server\\share"],
      ["C:\\\\", "Users\\x failed"],
      ["invalid h", "ttps: scheme"],
      ["50%2F%", "2fx"],
    ])
      tuCommeAvant(
        `${avant} ${apres}`,
        `${markdownText(avant)} ${ADRESSE_RETIREE}`,
      );
  });

  test("les voisins qui restent recopiés : un `#` qui ne suit pas un hôte, une question", () => {
    recopie("retry:1/3 #2");
    recopie("Upload of rapport.pdf failed (attempt #2)");
    recopie("fetch failed. retrying #2");
    recopie("v1.2 issue#42");
    recopie("Did you mean rapport.pdf? Try again.");
    recopie("connect ECONNREFUSED minio:9000");
  });
});

describe("recopié, limite acceptée : ce que la règle ne lit pas dans une adresse coupée (#1002)", () => {
  /** Recopié, la fin de ligne lue comme une espace. */
  function recopieSurUneLigne(message: string, lu: string) {
    expect({ message, porte: porte(message) }).toEqual({
      message,
      porte: false,
    });
    expect(messageDuReseau(new TypeError(message))).toBe(lu);
    expect(failureForTheTrail(new TypeError(message))).toBe(lu);
  }

  test("une question : un hôte et son `?`, une fin de ligne, puis un mot sans `=`", () => {
    // Rien ne le distingue de `is it config.json? (y/n)`.
    recopieSurUneLigne(
      `fetch failed: ${HOTE}?\njeton-nu`,
      `fetch failed: ${HOTE}? jeton-nu`,
    );
  });

  test("un chemin seul, sans requête ni ancre, après une fin de ligne, même dans le nom", () => {
    recopieSurUneLigne(
      `fetch failed: ${HOTE}\n/depot/1234abcdef-jeton-nu`,
      `fetch failed: ${HOTE} /depot/1234abcdef-jeton-nu`,
    );
    recopieSurUneLigne(
      "fetch failed: stockage\n.ministere.test/depot/1234abcdef-jeton-nu",
      "fetch failed: stockage .ministere.test/depot/1234abcdef-jeton-nu",
    );
  });

  test("un compte et son secret séparés de l'hôte, deux fins de ligne dans une adresse, une requête sans hôte ni chemin", () => {
    recopieSurUneLigne(
      "fetch failed: nom\n:secret@proxy.exemple.fr:3128",
      "fetch failed: nom :secret@proxy.exemple.fr:3128",
    );
    recopieSurUneLigne(
      `fetch failed: stockage\n.ministere.test/\ndepot/x?${SIGNATURE}`,
      `fetch failed: stockage .ministere.test/ depot/x?${SIGNATURE}`,
    );
    recopieSurUneLigne(
      "fetch failed: ?\n,sig=?jeton-nu",
      "fetch failed: ? ,sig=?jeton-nu",
    );
  });

  test("un nom sans point coupé devant un chiffre, une barre encodée deux fois coupée dans son `%25` (revue de la PR 1026)", () => {
    // `slot 10:30/11:30 is taken` a la même forme que `minio`, une fin de ligne, puis `2:9000/x?…`.
    recopieSurUneLigne(
      `fetch failed: minio\n2:9000/x?${SIGNATURE}`,
      `fetch failed: minio 2:9000/x?${SIGNATURE}`,
    );
    recopieSurUneLigne(
      "fetch failed: %252F%2\n52Fminio%252Fcb%253Fcode%253Djeton-nu",
      "fetch failed: %252F%2 52Fminio%252Fcb%253Fcode%253Djeton-nu",
    );
  });
});

/*
 * Escouade (#1031, relevé par la revue de la PR 1026) : un nom suivi de son point final, celui de la
 * racine du DNS. `stockage.ministere.test.` désigne le même hôte que `stockage.ministere.test`, et
 * `fetch` lit `minio.` comme `minio`, `10.0.0.5.` comme `10.0.0.5`. Le point ne passait ni pour un
 * port ni pour un chemin, et la requête qui le suivait ne commençait pas un mot : le message entier
 * arrivait au modèle et au registre, sur `main` comme après #1002.
 */
describe("un nom suivi de son point final : tu (#1031)", () => {
  test("le piège est armé : `fetch` lit le nom à point final comme le nom", () => {
    expect(new URL("https://stockage.ministere.test./x?sig=1").hostname).toBe(
      "stockage.ministere.test.",
    );
    expect(new URL("https://10.0.0.5./x").hostname).toBe("10.0.0.5");
  });

  test("sans fin de ligne, avec ou sans port, sous chaque forme : le modèle n'en lit rien, le registre garde la cause", () => {
    for (const adresse of [
      `${HOTE}./x?${SIGNATURE}`,
      `${HOTE}.:8443/x#jeton-nu`,
      `${HOTE}.?sig=jeton-nu`,
      `${HOTE}.?jeton-nu`,
      `${HOTE}.#jeton-nu`,
      `${HOTE}.%2Fx%3Fsig%3Djeton-nu`,
      `stockage.xn--p1ai./x?${SIGNATURE}`,
      "10.0.0.5./auth?state=etat-de-reconnexion",
      "10.0.0.5.:8443/auth?state=etat-de-reconnexion",
      "10.0.0.5.#jeton-nu",
      `minio.:9000/x?${SIGNATURE}`,
      "minio.:9000#jeton-nu",
      "localhost.:3000/cb#access_token=jeton-nu",
      "nom:secret@proxy.exemple.fr.:3128",
      "nom:secret@minio.:3128",
      "nom:secret@10.0.0.5.:3128",
    ])
      nonRecopie("fetch failed:", adresse);
    // Un VT, ou tout autre contrôle, après le point : un seul mot, qui part entier.
    for (const c of CONTROLES) {
      nonRecopie("fetch failed:", `${HOTE}.${c}#jeton-nu`);
      nonRecopie("fetch failed:", `${HOTE}${c}./x#jeton-nu`);
    }
  });

  test("une fin de ligne avant ou après le point, dans le nom, le port ou après le `#`, le `?` ou le `%` : le registre garde le mot d'avant", () => {
    for (const [avant, apres] of [
      [`${HOTE}.`, "/x#jeton-nu"],
      [`${HOTE}.`, "#jeton-nu"],
      [HOTE, "./x#jeton-nu"],
      [HOTE, ".#jeton-nu"],
      [HOTE, ".?jeton-nu"],
      [HOTE, ".:8443/x#jeton-nu"],
      [`${HOTE}.:`, "8443/x#jeton-nu"],
      [`${HOTE}.:84`, "43/x#jeton-nu"],
      [`${HOTE}.#`, "jeton-nu"],
      [`${HOTE}.?`, SIGNATURE],
      [`${HOTE}.%2`, "Fx%3Fjeton-nu"],
      ["10.0.0.5.", "#jeton-nu"],
      ["10.0.0.5", "./x#jeton-nu"],
      ["10.0.0.5./12", "#jeton-nu"],
      // Un point au début de la ligne après un segment de chiffres : il continue le chemin.
      ["10.0.0.5/12", "./x#jeton-nu"],
      ["minio:9000/12", "./x#jeton-nu"],
      ["minio.:", "9000/x#jeton-nu"],
      ["minio.:9000", "/x#jeton-nu"],
      ["minio", ".:9000/x#jeton-nu"],
      ["minio.", ":9000/x#jeton-nu"],
      // La seconde partie seule n’est pas un nom à plusieurs étiquettes
      // (#1040). C’est bien la lecture à travers la coupure qui protège ici.
      ["stockage", ".test./x#jeton-nu"],
      ["stockage", ".ministere.test./x#jeton-nu"],
      ["stockage.ministere.", "test./x#jeton-nu"],
      ["stockage.ministere.tes", "t./x#jeton-nu"],
      ["stockage.xn--p1", "ai./x#jeton-nu"],
      ["10.0.0.1", "2./x#jeton-nu"],
      ["10.0.", "0.5./x#jeton-nu"],
      ["lasuite", "_minio.:9000/x#jeton-nu"],
      ["//", "minio./x?jeton-nu"],
      ["//", "minio.#jeton-nu"],
    ])
      tuCommeAvant(
        `fetch failed: ${avant}\n${apres}`,
        `fetch failed: ${markdownText(avant)} ${ADRESSE_RETIREE}`,
      );
  });

  test("ce qui reste : une phrase qui finit par un nom et son point, un nom à point final seul ou avec son port", () => {
    for (const message of [
      "getaddrinfo ENOTFOUND docs.exemple.fr. Retrying",
      "Did you mean rapport.pdf?",
      "Did you mean rapport.pdf? Try again.",
      `getaddrinfo ENOTFOUND ${HOTE}.`,
      `certificate for ${HOTE}. has expired.`,
      `connect ECONNREFUSED ${HOTE}.:443`,
      "connect ECONNREFUSED minio.:9000",
      "connect ECONNREFUSED 10.0.0.5.:8443",
      "upload failed for rapport.pdf. Retry #2",
      "Could not reach api.exemple.fr. /health returned 503",
      "Could not reach api.exemple.fr /health returned 503",
      "loading app.js...",
      "Error in config.json.?",
      "Use e.g./i.e. carefully",
      "Expected 2 items. Got 3.",
    ])
      recopie(message);
  });

  test("tu à tort, limite acceptée : un nom et son point, puis une ancre ou une requête, même après un blanc ; un nom à point, une adresse IPv4 ou un segment de chiffres, un blanc, puis un chemin relatif à point", () => {
    // Le registre garde le mot d'avant : seul, il ne porte pas d'adresse.
    for (const [avant, apres] of [
      ["See README.md.", "#installation"],
      ["See README.md.", "?full"],
      ["Moved to docs.exemple.fr.", "#2"],
      ["upload failed for rapport.pdf.", "#2"],
      ["Saved to report.pdf.", "/tmp/x?y"],
      ["release 1.2.3.4.", "#2"],
      ["Error at app.ts", "./src/x.ts#L12"],
      // Revue de la PR 1036 : une adresse IPv4 ou une version en quatre nombres, sans port, ou un
      // segment de chiffres.
      ["host 10.0.0.5", "./src/x.ts#L12"],
      ["version 4.2.1.0", "./src/x.ts#L12"],
      ["range 10.0.0.0/8", "./src/x.ts#L12"],
    ])
      tuCommeAvant(
        `${avant} ${apres}`,
        `${markdownText(avant)} ${ADRESSE_RETIREE}`,
      );
    // Un nom à point, son point, puis une ancre, sans blanc : un champ privé de JavaScript.
    tuCommeAvant(
      "TypeError: this.state.#count is not a function",
      `TypeError: ${ADRESSE_RETIREE}`,
    );
  });

  test("tu à tort, comme sans le point (revue de la PR 1036) : chaque famille d'avant quand le nom porte son point final", () => {
    for (const [message, registre] of [
      ["Error in module.ts./x", `Error in ${ADRESSE_RETIREE}`],
      ["panic at main.go.:42/x", `panic at ${ADRESSE_RETIREE}`],
      ["Host localhost.:3000 #2", `Host localhost.:3000 ${ADRESSE_RETIREE}`],
      ["docker run -p.:8080/tcp failed", `docker run ${ADRESSE_RETIREE}`],
    ])
      tuCommeAvant(message, registre);
    // Sans le point, `main` les taisait déjà.
    for (const message of [
      "Error in module.ts/x",
      "panic at main.go:42/x",
      "Host localhost:3000 #2",
      "docker run -p:8080/tcp failed",
    ])
      expect({ message, porte: porte(message) }).toEqual({
        message,
        porte: true,
      });
  });

  test("recopié (revue de la PR 1036) : un point au début d'un mot après un port ou une adresse IPv6, qui ne peut pas finir un hôte", () => {
    // `URL` refuse `minio:9000./x` et `[fd00::1]./x`.
    expect(() => new URL("http://minio:9000./x")).toThrow();
    expect(() => new URL("http://[fd00::1]./x")).toThrow();
    for (const message of [
      "listening on minio:9000 ./src/x.ts#L12",
      "listening on localhost:3000 ./src/x.ts#L12",
      "listening on 127.0.0.1:5432 ./src/x.ts#L12",
      "see docs.exemple.fr:443 ./src/x.ts#L12",
      "listening on [::1]:5432 ./src/x.ts#L12",
      "listening on [fd00::1] ./src/x.ts#L12",
      "ERROR :42 ./src/x.ts#L12",
    ])
      recopie(message);
  });

  test("recopié, limite acceptée (revue de la PR 1036) : plusieurs points finaux, aucun hôte ne se résout ainsi", () => {
    // Bun répond `getaddrinfo ENOTFOUND localhost..`.
    for (const message of [
      `fetch failed: ${HOTE}../x?${SIGNATURE}`,
      "fetch failed: 10.0.0.5..#jeton-nu",
      "fetch failed: minio..:9000/x#jeton-nu",
      "Unsupported runtime Node.js. ./run.sh?x",
    ])
      recopie(message);
    // De même, le second point passé à la ligne.
    for (const [avant, apres] of [
      [`${HOTE}.`, "./x#jeton-nu"],
      ["10.0.0.5.", "./x#jeton-nu"],
    ]) {
      const message = `fetch failed: ${avant}\n${apres}`;
      const lu = `fetch failed: ${markdownText(avant)} ${markdownText(apres)}`;
      expect({ message, porte: porte(message) }).toEqual({
        message,
        porte: false,
      });
      expect(messageDuReseau(new TypeError(message))).toBe(lu);
      expect(failureForTheTrail(new TypeError(message))).toBe(lu);
    }
  });

  test("recopié, limite acceptée (revue de la PR 1036) : un nom sans point suivi de son point, sans port, comme sans le point", () => {
    // Le port est obligatoire après un nom sans point (#514) : sans lui, `minio/x?sig=…` ne se
    // distingue pas d'un mot suivi d'un chemin, et `minio./x?sig=…` pas de `Done./x?y=1`.
    for (const message of [
      "fetch failed: minio/x?sig=jeton-nu",
      "fetch failed: minio./x?sig=jeton-nu",
      "Done./x?y=1",
    ])
      recopie(message);
  });
});

describe("un sosie du point ou un point encodé : lu comme le point (#1037)", () => {
  /** Les trois sosies que `URL` ramène à `.`, et le point encodé, une fois ou deux. */
  const POINTS = [
    "。",
    "．",
    "｡",
    "%2E",
    "%2e",
    "%252E",
    "%E3%80%82",
    "%EF%BC%8E",
    "%EF%BD%A1",
    "%25E3%2580%2582",
  ];

  test("le piège est armé : `URL` ramène chaque sosie et chaque point encodé une fois à `.`", () => {
    for (const point of POINTS.filter((p) => !p.startsWith("%25")))
      expect({
        point,
        hote: new URL(`http://stockage${point}ministere${point}test/x`)
          .hostname,
      }).toEqual({ point, hote: HOTE });
  });

  test("sans fin de ligne, à chaque place d'un point, sous chaque forme : le modèle n'en lit rien, le registre garde la cause", () => {
    for (const p of POINTS)
      for (const adresse of [
        `stockage${p}ministere${p}test/x?${SIGNATURE}`,
        `stockage.ministere${p}test/x?${SIGNATURE}`,
        `stockage${p}ministere.test#jeton-nu`,
        `${HOTE}${p}/x?${SIGNATURE}`,
        `stockage${p}ministere${p}test${p}:8443/x#jeton-nu`,
        `stockage${p}ministere${p}test?sig=jeton-nu`,
        `stockage${p}ministere${p}test%2Fx%3Fsig%3Djeton-nu`,
        `stockage${p}xn--p1ai/x?${SIGNATURE}`,
        `10${p}0${p}0${p}5/auth?state=etat-de-reconnexion`,
        `10${p}0${p}0${p}5:8443/x#jeton-nu`,
        `10.0.0.5${p}#jeton-nu`,
        `minio${p}:9000/x?${SIGNATURE}`,
        `nom:secret@proxy${p}exemple${p}fr:3128`,
        `nom:secret@10${p}0${p}0${p}5:3128`,
      ])
        nonRecopie("fetch failed:", adresse);
  });

  test("une fin de ligne avant ou après un sosie ou un point encodé, dans le nom, l'adresse IPv4 ou le point final : le registre garde le mot d'avant", () => {
    for (const p of POINTS)
      for (const [avant, apres] of [
        [HOTE, `${p}/x#jeton-nu`],
        [`stockage${p}ministere${p}test`, `${p}/x#jeton-nu`],
        [`stockage${p}ministere${p}test`, "#jeton-nu"],
        [`stockage${p}ministere${p}test${p}`, "#jeton-nu"],
        [`stockage${p}ministere${p}test`, `${p}#jeton-nu`],
        [`stockage${p}ministere${p}test${p}%2`, "Fx%3Fjeton-nu"],
        ["stockage", `${p}ministere${p}test/x?${SIGNATURE}`],
        [`stockage${p}ministere`, `${p}test/x?${SIGNATURE}`],
        [`stockage${p}`, `ministere${p}test/x?${SIGNATURE}`],
        [`stockage${p}ministere${p}`, `test/x?${SIGNATURE}`],
        [`stockage${p}ministere${p}tes`, `t${p}/x#jeton-nu`],
        [`stockage${p}xn--p1`, `ai${p}/x#jeton-nu`],
        [`10${p}0${p}`, `0${p}5:8443/auth?state=etat-de-reconnexion`],
        [`10${p}0${p}0${p}1`, "2:8443/auth?state=etat-de-reconnexion"],
        [`10${p}0${p}0${p}5`, `${p}/x#jeton-nu`],
        [`10${p}0${p}0${p}5${p}`, "#jeton-nu"],
        [`10${p}0${p}0${p}5/12`, `${p}/x#jeton-nu`],
        ["minio", `${p}:9000/x#jeton-nu`],
        [`minio${p}`, ":9000/x#jeton-nu"],
        ["lasuite", `_minio${p}:9000/x#jeton-nu`],
        ["//", `minio${p}/x?jeton-nu`],
      ])
        tuCommeAvant(
          `fetch failed: ${avant}\n${apres}`,
          `fetch failed: ${markdownText(avant)} ${ADRESSE_RETIREE}`,
        );
  });

  test("un nom après la fin d'une phrase japonaise, après un `%` ou après un sosie : tu", () => {
    for (const message of [
      `fetch failed: 接続できません。stockage。ministere。test/x?${SIGNATURE}`,
      `fetch failed: 接続できません。${HOTE}/x?${SIGNATURE}`,
      "fetch failed: 接続できません。10。0。0。5/x#jeton-nu",
      `fetch failed: 100%${HOTE}/x?${SIGNATURE}`,
      // Un nom à points simples commence encore derrière le `%` du dernier octet d'un point encodé
      // ou après un sosie qui suit une lettre, comme avant #1037 : là seulement, une barre devant
      // l'étiquette d'avant ne le fait pas recopier.
      `fetch failed: /depot。${HOTE}/x?${SIGNATURE}`,
      `fetch failed: /depot%2E${HOTE}/x?${SIGNATURE}`,
      `fetch failed: /depot。${HOTE}#jeton-nu`,
      `fetch failed: /depot%2E${HOTE}#jeton-nu`,
      `fetch failed: x/a%E3%80%82${HOTE}#jeton-nu`,
      `fetch failed: x/a｡${HOTE}/x?${SIGNATURE}`,
    ])
      tuCommeAvant(message, `fetch failed: ${ADRESSE_RETIREE}`);
  });

  test("un nom en sosies ou en points encodés juste après un caractère encodé (`%3D`, `%22`, `%40`, `%20`, `%26`), une lettre encodée ou un `%` seul : le modèle n'en lit rien, le registre garde la cause", () => {
    for (const p of POINTS)
      for (const avant of [
        "next%3D",
        "%22",
        "user%40",
        "%20",
        "a%26next%3D",
        "next%253D",
        "100%",
      ])
        for (const apres of [
          `stockage${p}ministere${p}test%2Fx%3Fsig%3Djeton-nu`,
          `stockage${p}ministere${p}test/x?${SIGNATURE}`,
          `stockage${p}ministere${p}test${p}%3Fsig%3Djeton-nu`,
        ])
          nonRecopie("invalid redirect:", `${avant}${apres}`);
    for (const p of POINTS)
      nonRecopie(
        "fetch failed:",
        `%73tockage${p}ministere${p}test/x?${SIGNATURE}`,
      );
  });

  test("un nom en sosies ou en points encodés juste après un caractère encodé qui finit par le dernier octet d'un sosie encodé (`あ`, `ノ`, `ァ`, `т`, `¡`), ou après ses deux premiers octets sans le `%` : le modèle n'en lit rien", () => {
    // Seul le `%` du dernier octet d'un point encodé garde le temps (`DANS_UN_NOM`) : `%E3%81%82`
    // finit par `%82` comme `%E3%80%82`, mais n'est pas un point.
    for (const p of POINTS)
      for (const avant of [
        "%E3%81%82",
        "%E3%83%8E",
        "%E3%82%A1",
        "%D1%82",
        "%C2%A1",
        "%2582",
        "xe3%80%82",
      ])
        nonRecopie(
          "invalid redirect:",
          `${avant}stockage${p}ministere${p}test/x?${SIGNATURE}`,
        );
  });

  test("le point initial d'un nom (#1040) écrit en sosie ou encodé : `URL` le lit comme le point", () => {
    for (const point of POINTS.filter((p) => !p.startsWith("%25")))
      expect({
        point,
        hote: new URL(`http://${point}stockage${point}ministere${point}test/x`)
          .hostname,
      }).toEqual({ point, hote: `.${HOTE}` });
  });

  test("un point initial en sosie ou encodé, devant un nom à plusieurs étiquettes et sa requête ou son ancre, ou devant le port d'un compte et de son secret : le modèle n'en lit rien, le registre garde la cause", () => {
    for (const p of POINTS)
      for (const adresse of [
        `${p}stockage${p}ministere${p}test/x?${SIGNATURE}`,
        `${p}${HOTE}/x?${SIGNATURE}`,
        `${p}stockage${p}test#jeton-nu`,
        `${p}stockage${p}test${p}:/x#jeton-nu`,
        `${p}stockage${p}ｔｅｓｔ:8443%2Fx%3Fsig%3Djeton-nu`,
        `(${p}stockage${p}test#jeton-nu)`,
        `nom:secret@${p}proxy${p}test:3128`,
        `nom:secret@${p}proxy.test:3128`,
        `nom:secret@${p}proxy${p}test${p}:3128`,
      ])
        nonRecopie("fetch failed:", adresse);
    // Au début du message, sans cause.
    for (const message of [
      `%2Estockage%2Eministere%2Etest/x?${SIGNATURE}`,
      `%E3%80%82stockage%E3%80%82ministere%E3%80%82test/x?${SIGNATURE}`,
      "%2Estockage%2Etest#jeton-nu",
      "nom:secret@。proxy。test:3128",
    ])
      tuCommeAvant(message, ADRESSE_RETIREE);
  });

  test("ce qui reste, comme avec le point initial : le nom seul ou avec son port, une seule étiquette, un compte sans port", () => {
    for (const p of POINTS)
      for (const message of [
        `getaddrinfo ENOTFOUND ${p}stockage${p}ministere${p}test`,
        `connect ECONNREFUSED ${p}stockage${p}test:8443`,
        `fetch failed: ${p}stockage/x?sig=valeur`,
        `login failed for nom:secret@${p}proxy${p}test`,
      ])
        recopie(message);
    // Un point encodé n'est jamais la fin d'une phrase : comme `.config.local/build` (#1040),
    // un chemin seul reste lisible, et un point initial après une barre ne se lit pas.
    for (const p of POINTS.filter((p) => p.startsWith("%")))
      for (const message of [
        `file missing ${p}config${p}local/build`,
        `file missing /tmp/${p}config${p}local/build#L12`,
      ])
        recopie(message);
  });

  test("ce qui reste : le nom seul ou avec son port, une phrase qui finit par un nom et un sosie", () => {
    for (const message of [
      "getaddrinfo ENOTFOUND docs。exemple。fr",
      "getaddrinfo ENOTFOUND docs%2Eexemple%2Efr",
      "getaddrinfo ENOTFOUND docs.exemple.fr。 再試行します",
      "connect ECONNREFUSED docs．exemple．fr:443",
      "connect ECONNREFUSED 10｡0｡0｡5:8443",
      "connect ECONNREFUSED minio。:9000",
      "ファイル rapport。pdf が見つかりません。",
      "Did you mean rapport。pdf?",
      "接続できません。再試行します",
      // Comme avec le point : un nom sans point et sans port, plusieurs points finaux.
      "fetch failed: minio。/x?sig=jeton-nu",
      `fetch failed: ${HOTE}。。/x?${SIGNATURE}`,
      `fetch failed: ${HOTE}.%2E/x?${SIGNATURE}`,
    ])
      recopie(message);
  });

  test("une coupure dans les octets encodés d'un point : le reste du nom en est un, lu seul, et tu (revue de la PR 1042)", () => {
    // Coupé dans `%2E`, le reste du nom est lu seul (`Eministere%2Etest/x?…`). Coupé dans un sosie
    // encodé, aussi : le `%` qui suit la fin de ligne n'est plus celui du dernier octet d'un point
    // encodé, et un nom commence derrière lui (`82ministere%E3%80%82test/x?…`).
    for (const [avant, apres] of [
      ["stockage%2", `Eministere%2Etest/x?${SIGNATURE}`],
      ["stockage%E3%80", `%82ministere%E3%80%82test/x?${SIGNATURE}`],
      ["stockage%E3", `%80%82ministere%E3%80%82test/x?${SIGNATURE}`],
      ["stockage%EF%BC", `%8Eministere%EF%BC%8Etest/x?${SIGNATURE}`],
      ["stockage%EF%BD", `%A1ministere%EF%BD%A1test/x?${SIGNATURE}`],
    ])
      tuCommeAvant(
        `fetch failed: ${avant}\n${apres}`,
        `fetch failed: ${markdownText(avant)} ${ADRESSE_RETIREE}`,
      );
  });

  test("tu à tort, limite acceptée : chaque famille d'avant quand un sosie ou un point encodé tient la place d'un point ; plus de quatre nombres séparés par des sosies", () => {
    for (const [message, registre, commeAvant] of [
      [
        "設定ファイル app.ts。#L12 を参照してください",
        `設定ファイル ${ADRESSE_RETIREE}`,
        "設定ファイル app.ts.#L12 を参照してください",
      ],
      [
        "ファイル report.pdf。 #2 を再試行",
        `ファイル report.pdf。 ${ADRESSE_RETIREE}`,
        "ファイル report.pdf. #2 を再試行",
      ],
      [
        "バージョン 4．2．1．0/x64 はサポートされていません",
        `バージョン ${ADRESSE_RETIREE}`,
        "バージョン 4.2.1.0/x64 はサポートされていません",
      ],
      ["Error。Retry/x", ADRESSE_RETIREE, "Error.Retry/x"],
      [
        "TypeError: this.state。#count is not a function",
        `TypeError: ${ADRESSE_RETIREE}`,
        "TypeError: this.state.#count is not a function",
      ],
      [
        "invalid name report%2Epdf/x",
        `invalid name ${ADRESSE_RETIREE}`,
        "invalid name report.pdf/x",
      ],
      // Un point initial (#1040) en sosie, puis un chemin seul : le sosie peut finir une phrase, et
      // le nom qui suit se lit comme `config.local/build`. Encodé, puis une ancre : comme
      // `.config.local/build#L12`.
      [
        "file missing 。config。local/build",
        `file missing ${ADRESSE_RETIREE}`,
        "file missing config.local/build",
      ],
      [
        "file missing %2Econfig%2Elocal/build#L12",
        `file missing ${ADRESSE_RETIREE}`,
        "file missing .config.local/build#L12",
      ],
      // Lu depuis son deuxième nombre : un sosie après un chiffre n'empêche pas une adresse IPv4
      // de commencer, et `1。2.3.4.5/x64` était déjà tu avant #1037.
      [
        "バージョン 1。2。3。4。5/x64 はサポートされていません",
        `バージョン ${ADRESSE_RETIREE}`,
        "バージョン 1。2.3.4.5/x64 はサポートされていません",
      ],
    ]) {
      tuCommeAvant(message, registre);
      // Avec un point à la place, la règle d'avant le taisait déjà.
      expect({ commeAvant, porte: porte(commeAvant) }).toEqual({
        commeAvant,
        porte: true,
      });
    }
  });
});

describe("une entrée très longue : la règle n'en lit que le début (#514, point 8)", () => {
  test("`commeLu` coupe à 20 000 unités", () => {
    expect(commeLu("a".repeat(3_000_000)).length).toBe(20_000);
  });

  test("une adresse près de la 300e unité, puis trois millions de caractères : tue au modèle, coupée au registre", () => {
    const cause = `Unable to connect to ${"é".repeat(260)}`;
    const message = `${cause} https://${HOTE}/x?${SIGNATURE} ${"a".repeat(3_000_000)}`;
    expect(messageDuReseau(new TypeError(message))).toBe("");
    expect(failureForTheTrail(new TypeError(message))).toBe(
      `${cause} ${ADRESSE_RETIREE}`,
    );
  });

  test("le détail d'une erreur de Docs ou de Fichiers : des blancs de tête au-delà de la coupe ne cachent pas l'adresse que le `trim` ferait remonter (revue de la PR 525)", () => {
    const adresse = `https://${HOTE}/x?${SIGNATURE}`;
    for (const blancs of [" ", "\n", "\u0085"]) {
      // Le détail seul : la partie entière est tue.
      for (const corps of [
        { detail: `${blancs.repeat(20_001)}${adresse}` },
        { errors: [{ detail: `${blancs.repeat(20_001)}${adresse}` }] },
      ])
        expect({ blancs, detail: laSuiteErrorDetail(corps) }).toEqual({
          blancs,
          detail: "",
        });
      // Après le nom d'un champ, les blancs restent au milieu : l'adresse reste au-delà des 300.
      const nomme = laSuiteErrorDetail({
        title: [`${blancs.repeat(20_001)}${adresse}`],
      });
      expect(nomme).not.toContain(HOTE);
      expect(nomme).not.toContain(SIGNATURE);
    }
  });

  test("une adresse juste avant la coupe est lue ; au-delà, elle n'est pas lue, et rien d'elle n'est recopié", () => {
    expect(porte(`${"é".repeat(19_900)} https://${HOTE}/x`)).toBe(true);
    const loin = `${"x ".repeat(15_000)}https://${HOTE}/x?${SIGNATURE}`;
    expect(porte(loin)).toBe(false);
    for (const garde of [
      messageDuReseau(new TypeError(loin)),
      failureForTheTrail(new TypeError(loin)),
    ]) {
      expect(garde.length).toBeLessThanOrEqual(300);
      expect(garde).not.toContain(HOTE);
    }
  });
});

describe("0,4 Mo de blancs, de contrôles, de U+FFFD ou de VT : moins de 50 ms au modèle et au registre (revue de la PR 1026)", () => {
  /** Le meilleur de trois lectures, après une qui chauffe : le temps de la règle, pas d'une pause. */
  function duree(lire: () => unknown) {
    lire();
    let meilleure = Number.POSITIVE_INFINITY;
    for (let fois = 0; fois < 3; fois++) {
      const debut = performance.now();
      lire();
      meilleure = Math.min(meilleure, performance.now() - debut);
    }
    return meilleure;
  }
  const suite = (motif: string) =>
    motif.repeat(Math.ceil(400_000 / motif.length)).slice(0, 400_000);

  test("sans adresse, ou après un hôte et son ancre que le registre doit trouver", () => {
    for (const texte of [
      `a${suite(" ")}b`,
      `a${suite("\n")}b`,
      `a${suite("\u000B")}b`,
      `fetch failed ${suite("\u0000")} x`,
      `a${suite("\uFFFD")}b`,
      `x ${suite(" \u000B")} y`,
      `/x?k ${suite("\u000B")}=v`,
      `${HOTE} \u200D #jeton-nu ${suite(`${"\u000B".repeat(20_000)} `)}`,
      `${HOTE}\n#jeton-nu ${suite("a \u000B ")}`,
      // #1031 : des noms à point final, des points seuls et des ports après un point.
      `a${suite("a.fr. .")}b`,
      `x ${suite(" .:99/\u000B")} y`,
      `${HOTE}.\n#jeton-nu ${suite("a. \u000B ")}`,
      // Revue de la PR 1036 : un point au début d'un mot après un port, une adresse IPv6 ou un
      // segment.
      `x ${suite("../x? ./y? ")} y`,
      `x ${suite("a.fr: %5 a.fr\\ ")} y`,
      `x ${suite("a:99 .")} y`,
      `x ${suite("[::1] .")} y`,
      `x ${suite("1.2.3.4/5 .")} y`,
      // #1040. Longues étiquettes, points initiaux et coupures, sans requête.
      suite("ａ.Ｂ2.３."),
      suite("ａ"),
      suite(".ａ.test/chemin "),
      suite(" .ａ.ｔｅｓｔ "),
      `.stockage.ｔｅｓｔ\n#jeton ${suite("ｂ.１. ")}`,
    ]) {
      const erreur = new TypeError(texte);
      for (const siAdresse of ["taire", "couper"] as const) {
        const ms = duree(() => messageDuReseau(erreur, siAdresse));
        expect({
          texte: texte.slice(0, 30),
          siAdresse,
          lent: ms >= 50,
        }).toEqual({ texte: texte.slice(0, 30), siAdresse, lent: false });
      }
    }
  });

  test("des sosies et des points encodés (#1037), et des noms après un caractère encodé (revue de la PR 1042)", () => {
    for (const texte of [
      // #1037 : des étiquettes suivies d'un sosie ou d'un point encodé, que la règle relirait depuis
      // chacune sans la garde de `DANS_UN_NOM`, des sosies seuls, des `%`, puis les formes d'avant
      // avec un sosie à la place du point.
      `a${suite("a\u3002")}b`,
      `a${suite("a\uFF0E")}b`,
      `a${suite("ab\uFF61")}b`,
      `a${suite("a%2E")}b`,
      `a${suite("a%E3%80%82")}b`,
      `a${suite("a%252E")}b`,
      `a${suite("\u3002")}b`,
      `a${suite("\u3002 ")}b`,
      `a${suite("%")}b`,
      `a${suite("1\u3002")}b`,
      `a${suite("a\u3002fr\u3002 \u3002")}b`,
      `x ${suite(" \u3002:99/\u000B")} y`,
      `${HOTE}\u3002\n#jeton-nu ${suite("a\u3002 \u000B ")}`,
      `x ${suite("a:99 \u3002")} y`,
      `x ${suite("1\u30022\u30023\u30024/5 \u3002")} y`,
      // #1037 et #1040 : un point initial encodé, devant un nom, un chemin, un compte et son port.
      `a${suite("(%2Ea%2E")}b`,
      `x ${suite(" %2Ea%2Efr ")} y`,
      `x ${suite(" a:b@%2Ea%2Eaa")} y`,
      `x ${suite("(%2E")} y`,
      // Le `%` du dernier octet d'un point encodé, avec ou sans `25` : un nom à point ne
      // commence pas derrière lui (`DANS_UN_NOM`).
      `a${suite("a%EF%BC%8E")}b`,
      `a${suite("a%EF%BD%A1")}b`,
      `a${suite("a%25E3%2580%2582")}b`,
      `a${suite("a%25EF%25BC%258E")}b`,
      `a${suite("a%25EF%25BD%25A1")}b`,
      // Un nom à point commence après le `%` d'un autre caractère encodé, ou après celui du
      // premier ou du deuxième octet d'un sosie encodé.
      `a${suite("%3Da%2E")}b`,
      `a${suite("%3Da%E3%80%82")}b`,
      `a${suite("%22a\u3002")}b`,
      `a${suite("%E3%81%82a\u3002")}b`,
      `a${suite("%E3%80a%2E")}b`,
      `a${suite("%E3%80%E3%80%82a")}b`,
    ]) {
      const erreur = new TypeError(texte);
      for (const siAdresse of ["taire", "couper"] as const) {
        const ms = duree(() => messageDuReseau(erreur, siAdresse));
        expect({
          texte: texte.slice(0, 30),
          siAdresse,
          lent: ms >= 50,
        }).toEqual({ texte: texte.slice(0, 30), siAdresse, lent: false });
      }
    }
  });
});

describe("une valeur longue sans adresse se lit vite (#476, #514)", () => {
  test("des milliers d'étiquettes, de nombres ou de pourcentages, sans retour en arrière qui s'emballe", () => {
    for (const texte of [
      "a.".repeat(10_000),
      "1.".repeat(10_000),
      "a".repeat(20_000),
      "%25".repeat(7_000),
      "10.0.0.0/8 ".repeat(2_000),
      // #514 : des débuts de chemin, de compte, de crochet, de requête, de nom avec son port.
      "(/".repeat(10_000),
      "=/".repeat(10_000),
      "(a:".repeat(7_000),
      "(a:b@a".repeat(3_400),
      "[a".repeat(10_000),
      "[0:0".repeat(5_000),
      "?".repeat(20_000),
      "(?".repeat(10_000),
      "#a".repeat(10_000),
      " a:99".repeat(4_000),
      // #558 : des paramètres de SQL, des colonnes, des contrôles devant un chemin et un `?`.
      "a=?,b=? ".repeat(2_500),
      " a:99/col:1".repeat(2_000),
      " a:99/col:1 a=?,b=? ?,c=?".repeat(650),
      // Revue de la PR 995 : des `?` suivis de ponctuations, des `=?`, des `%` sans code, des
      // caractères voisins des sosies.
      "?.".repeat(10_000),
      "=?".repeat(10_000),
      "%2".repeat(10_000),
      ` a:99/col:1 ${"\uFF10\uFE50".repeat(9_000)}`,
      "\uFFFD/?".repeat(7_000),
      "\u000B:99/?".repeat(4_000),
      // #1002 : des hôtes, des chemins, des ports et des clés, chacun suivi d'un blanc ou d'un
      // contrôle, sans rien qui les continue.
      "a .a".repeat(5_000),
      "a. a".repeat(5_000),
      "a.fr /".repeat(3_400),
      "/a?a ".repeat(4_000),
      "/ ".repeat(10_000),
      "a:9 9".repeat(4_000),
      "[0: 0".repeat(4_000),
      "a\uFFFD.a/".repeat(3_400),
      "/a\u000B".repeat(7_000),
      `a.fr /${"a".repeat(3_000)} `.repeat(6),
      "a.fr% ".repeat(3_400),
      "a.fr? x".repeat(2_800),
      "1.2.3.4 ".repeat(2_500),
      "[::1 ".repeat(4_000),
      ":99 ".repeat(5_000),
      // #1031 : des noms, des adresses IPv4 et des noms sans point suivis de leur point final, puis
      // un blanc, un point ou un port, sans rien qui les continue.
      "a.fr. .".repeat(2_900),
      "a.fr .".repeat(3_400),
      "1.2.3.4. ".repeat(2_200),
      " .:99/".repeat(3_400),
      "a.:9 ".repeat(4_000),
      // Revue de la PR 1036 : un point au début d'un mot après un port, une adresse IPv6 ou un
      // segment, sans rien qui le continue.
      "a:99 .".repeat(3_400),
      "[::1] .".repeat(2_900),
      "1.2.3.4/5 .".repeat(1_900),
      // #1037 : des étiquettes suivies d'un sosie ou d'un point encodé, des sosies seuls, des `%`,
      // et les formes d'avant avec un sosie à la place du point.
      "a\u3002".repeat(10_000),
      "a\uFF61".repeat(10_000),
      "1\uFF0E".repeat(10_000),
      "a%2E".repeat(5_000),
      "a%E3%80%82".repeat(2_000),
      "\u3002".repeat(20_000),
      "%".repeat(20_000),
      "a\u3002fr\u3002 \u3002".repeat(2_900),
      "1\u30022\u30023\u30024\u3002 ".repeat(2_200),
      "a\u3002:9 ".repeat(4_000),
      // #1037 et #1040 : un point initial encodé, puis un nom, un chemin sans requête, ou un compte
      // sans port.
      "(%2Ea%2Ebb/".repeat(1_800),
      " %2Ea%2Efr ".repeat(1_800),
      " a:b@%2Ea%2Eaa:".repeat(1_300),
      // #1040. Ne pas essayer chaque lettre pleine chasse comme un nouveau début de nom.
      "aｂ.１.".repeat(4_000),
      ".ａ.test/chemin ".repeat(1_500),
      "ａ".repeat(20_000),
      // Plus long que la coupe : seul le début est lu.
      "(/".repeat(1_500_000),
    ]) {
      expect(porte(texte)).toBe(false);
      // 300 unités, dont chacune prend au plus une barre d'échappement (`[` devient `\[`).
      expect(failureForTheTrail(new TypeError(texte)).length).toBeLessThan(610);
    }
  });
});

describe("messages de panne protégés avant copie (#1038)", () => {
  test("barre inverse après un hôte, même encodée ou après un port", () => {
    for (const hote of [
      HOTE,
      `${HOTE}.`,
      "10.0.0.5.",
      "[fd00::1]",
      "minio.:9000",
    ]) {
      for (const barre of ["\\", "%5c", "%255C"]) {
        nonRecopie("fetch failed:", `${hote}${barre}x?${SIGNATURE}`);
      }
    }
    nonRecopie("fetch failed:", `${HOTE}:443\\partage`);
    recopie("file missing C:\\Users\\x");
  });

  test("port vide suivi du chemin, de la requête ou de l’ancre", () => {
    for (const hote of [HOTE, `${HOTE}.`, "10.0.0.5", "[fd00::1]"]) {
      for (const suite of ["/x#fragment", "#fragment", "?q=v", "%5Cx", "\\x"]) {
        nonRecopie("fetch failed:", `${hote}:${suite}`);
      }
    }
    recopie("fetch failed: stockage.ministere.test: timeout");
  });

  test("chemin relatif au début du mot avec une clé et une valeur", () => {
    for (const base of ["./", "../"]) {
      nonRecopie("fetch failed:", `${base}x?${SIGNATURE}`);
      nonRecopie("fetch failed:", `${base}x#code=valeur`);
      recopie(`file missing ${base}src/x.ts#L12`);
    }
    recopie("Done./x?y=1");
  });

  test("une coupure laisse au registre au plus la cause et le premier morceau", () => {
    for (const [avant, apres] of [
      [HOTE, "\\x#fragment"],
      [HOTE, ".\\x#fragment"],
      [`${HOTE}.%`, "5Cx"],
      [`${HOTE}%5`, "Cx"],
      [`${HOTE}.`, ":/x#fragment"],
      [`${HOTE}:`, "#fragment"],
      ["stockage", ".ministere.test.\\x#fragment"],
      ["./de", "pot?sig=valeur"],
      ["../x?si", "g=valeur"],
    ] as const) {
      const message = `fetch failed: ${avant}\n${apres}`;
      expect({
        message,
        modele: messageDuReseau(new TypeError(message)),
      }).toEqual({ message, modele: "" });
      expect(failureForTheTrail(new TypeError(message))).toBe(
        `fetch failed: ${markdownText(avant)} ${ADRESSE_RETIREE}`,
      );
    }
  });

  test("un segment numérique séparé par une barre inverse ne laisse pas passer l’ancre à la ligne suivante", () => {
    for (const hote of ["10.0.0.1", "10.0.0.1.", "minio:9000"]) {
      for (const suite of ["#fragment", "./x#fragment"]) {
        for (const barre of ["/", "\\"]) {
          const debut = `fetch failed: ${hote}${barre}12`;
          const erreur = new TypeError(`${debut}\n${suite}`);
          expect(messageDuReseau(erreur)).toBe("");
          expect(failureForTheTrail(erreur)).toBe(
            `${markdownText(debut)} ${ADRESSE_RETIREE}`,
          );
        }
      }
    }
  });

  test("coût accepté pour les chemins locaux ou les noms de fichier ambigus", () => {
    for (const texte of [
      "module.ts\\export",
      "module.ts:/tmp/x",
      "./guide.md?mode=texte",
    ])
      nonRecopie("error:", texte);
  });
});

describe("lettres et chiffres pleine chasse, point initial du nom (#1040)", () => {
  test("URL lit les mêmes lettres et chiffres et garde le point initial", () => {
    expect(
      new URL("http://ｓｔｏｃｋａｇｅ.ministere.ｔｅｓｔ/x").hostname,
    ).toBe(HOTE);
    expect(new URL("http://.Ｓto９.test/x").hostname).toBe(".sto9.test");
  });

  test("une étiquette, la terminaison ou un chiffre du nom en pleine chasse", () => {
    for (const nom of [
      "ｓｔｏｃｋａｇｅ.ministere.test",
      "stockage.ministere.ｔｅｓｔ",
      "stockage.ＭＩＮＩＳＴＥＲＥ.test",
      "sto１.ministere.test",
      "１０.0.0.５",
      "ｍｉｎｉｏ:9000",
    ])
      nonRecopie("fetch failed:", `${nom}/x?${SIGNATURE}`);
    nonRecopie("fetch failed:", "stockage.ｔｅｓｔ.:\\partage");
    nonRecopie("fetch failed:", "nom:secret@proxy.ｔｅｓｔ:3128");
  });

  test("un point devant le nom à plusieurs étiquettes, y compris devant un port vide", () => {
    for (const adresse of [
      `.${HOTE}/x?${SIGNATURE}`,
      ".stockage.test#jeton",
      ".stockage.test.:/x#jeton",
      ".stockage.ｔｅｓｔ:8443%2Fx%3Fsig%3Dvaleur",
      "nom:secret@.proxy.test:3128",
    ])
      nonRecopie("fetch failed:", adresse);
  });

  test("le registre garde les caractères d’origine avant la coupure", () => {
    for (const [avant, apres] of [
      [".stockage.ｔｅｓｔ", "#jeton"],
      ["stockage.ｍｉ", "ｎｉｓｔｅｒｅ.test/x#jeton"],
      ["１０.0.0.５", "/x#jeton"],
    ] as const) {
      const message = `fetch failed: ${avant}\n${apres}`;
      expect(messageDuReseau(message)).toBe("");
      expect(failureForTheTrail(new TypeError(message))).toBe(
        `fetch failed: ${avant} ${ADRESSE_RETIREE}`,
      );
    }
    nonRecopie("échec Ａ１", ".stockage.ｔｅｓｔ/x?sig=valeur");
  });

  test("une lettre devant une adresse déjà lue ne la cache pas", () => {
    nonRecopie("fetch failed:", "/ａstockage.test/x?sig=valeur");
    nonRecopie("fetch failed:", "ａhttps:secret");
    nonRecopie("fetch failed:", "ｍｉｎｉｏ:9000/col:5 ?=jeton");
    nonRecopie("fetch failed:", "?=jeton ｍｉｎｉｏ:9000/col:5");
  });

  test("les erreurs de Docs et de Fichiers gardent les autres champs tels quels", () => {
    expect(
      laSuiteErrorDetail({
        detail: "fetch failed: ｓｔｏｃｋａｇｅ.ministere.test/x?sig=valeur",
        value: [".stockage.test/x?sig=valeur"],
        title: ["Échec Ａ１"],
      }),
    ).toBe("title: Échec Ａ１");
  });

  test("limites acceptées, un nom seul et un chemin caché sans requête restent lisibles", () => {
    for (const message of [
      "getaddrinfo ENOTFOUND ｓｔｏｃｋａｇｅ.ministere.ｔｅｓｔ",
      "connect ECONNREFUSED .stockage.test:8443",
      "file missing .github/workflows/ci.yml",
      "file missing .config.local/build",
      "fetch failed: .stockage/x?sig=valeur",
      "file missing /tmp/.config.local/build#L12",
      "retry:１０/２０",
      "version ｖ１.２.３/x64",
    ])
      recopie(message);
  });

  test("après le point initial, le chemin est lu jusqu'à 2 048 caractères après la barre", () => {
    const debut = ".stockage.test/";
    nonRecopie("fetch failed:", `${debut}${"x".repeat(2048)}?sig=valeur`);
    expect(porte(`${debut}${"x".repeat(2049)}?sig=valeur`)).toBe(false);
  });

  test("coût accepté pour les fichiers, versions, codes d’erreur et préfixes ambigus", () => {
    for (const texte of [
      "module.ｔｓ/export",
      "４.２.１.０/x64",
      "Ｅｒｒｏｒ:５００/Internal",
      "ｗｗｗ.test",
      "ｈｔｔｐｓ:",
      ".config.local/build#L12",
    ])
      nonRecopie("error:", texte);
  });
});

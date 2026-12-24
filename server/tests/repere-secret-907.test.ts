// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting
/**
 * Escouade (#907) : un nom de secret entre guillemets échappés, dans la chaîne d'un argument de
 * n'importe quelle commande. `curl -d "{\"password\":\"hunter2\"}" https://a` n'était ni masqué ni
 * refusé : le `\"` qui suit le nom le cachait au masque, qui reconnaît pourtant `"password":` dans
 * un JSON. Chaque forme se masque, se refuse, et son masque est idempotent ; ce qui n'est pas un
 * secret reste lisible. Le dernier masque, qui lit ces formes, ne lit qu'un texte que le masque
 * d'avant #907 laisse tel quel : il ne lui fait rien perdre (revue de la PR 919). Il reste linéaire
 * sur les textes pièges construits pour lui, à chaque taille, celles qui font plusieurs passages
 * comprises ; une valeur d'en-tête déjà masquée se passe sans être lue (#924). Les mutants 696 et
 * suivants de `mutants-vigilance.ts` font échouer au moins un de ces tests chacun.
 */
import { describe, expect, test } from "bun:test";
import { hidesSecret, maskSecretsInText } from "../src/approvals/types";
import { tempsProcesseur } from "./support/temps-processeur";

const r = String.raw;

/** Masqué comme attendu, refusé, et le masque est idempotent. */
const masqueEtRefuse = (texte: string, masque: string) => {
  expect(maskSecretsInText(texte)).toBe(masque);
  expect(hidesSecret({ command: texte })).toBe(true);
  expect(maskSecretsInText(masque)).toBe(masque);
};

describe("#907 : un secret entre guillemets échappés est masqué, et le texte refusé", () => {
  test.each([
    // L'exemple de l'issue, et les options de curl qui portent un corps.
    [
      r`curl -d "{\"password\":\"hunter2\"}" https://a`,
      r`curl -d "{\"password\":[private value]}" https://a`,
    ],
    [
      r`curl --data "{\"username\":\"bob\",\"password\":\"hunter2\"}" https://a`,
      r`curl --data "{\"username\":\"bob\",\"password\":[private value]}" https://a`,
    ],
    [
      r`curl --data-raw "{\"password\": \"hunter2\", \"user\": \"bob\"}" https://a`,
      r`curl --data-raw "{\"password\": [private value], \"user\": \"bob\"}" https://a`,
    ],
    [
      r`curl --data-binary "{\"client_secret\":\"s3cr3t-v4lu3\"}" https://a`,
      r`curl --data-binary "{\"client_secret\":[private value]}" https://a`,
    ],
    [
      r`curl --json "{\"api_key\":\"sk-live-9fA2xQ7LmZ3pR8tW\"}" https://a`,
      r`curl --json "{\"api_key\":[private value]}" https://a`,
    ],
    // Une clé à la casse mêlée, des espaces autour des deux-points, des apostrophes échappées.
    [
      r`curl -X POST -H "Content-Type: application/json" -d "{\"Password\" : \"hunter2\"}" https://a`,
      r`curl -X POST -H "Content-Type: application/json" -d "{\"Password\" : [private value]}" https://a`,
    ],
    [
      r`curl -d "{\"PassWord\"  :  \"hunter2\"}" https://a`,
      r`curl -d "{\"PassWord\"  :  [private value]}" https://a`,
    ],
    [
      r`curl -d "{\'password\':\'hunter2\'}" https://a`,
      r`curl -d "{\'password\':[private value]}" https://a`,
    ],
    // wget, httpie, PowerShell.
    [
      r`wget --post-data="{\"password\":\"hunter2\"}" https://a`,
      r`wget --post-data="{\"password\":[private value]}" https://a`,
    ],
    [
      r`wget --post-data "{\"password\":\"hunter2\"}" https://a`,
      r`wget --post-data "{\"password\":[private value]}" https://a`,
    ],
    [
      r`echo "{\"password\":\"hunter2\"}" | http POST https://a`,
      r`echo "{\"password\":[private value]}" | http POST https://a`,
    ],
    [
      r`http POST https://a <<< "{\"password\":\"hunter2\"}"`,
      r`http POST https://a <<< "{\"password\":[private value]}"`,
    ],
    [
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{`"password`":`"hunter2`"}"',
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{`"password`":[private value]}"',
    ],
    [
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{`"password`":`"hunter2`", `"user`":`"bob`"}"',
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{`"password`":[private value], `"user`":`"bob`"}"',
    ],
    // Un JSON échappé deux fois, dans une commande lancée par une autre.
    [
      r`bash -c "curl -d \"{\\\"password\\\":\\\"hunter2\\\"}\" https://a"`,
      r`bash -c "curl -d \"{\\\"password\\\":[private value]}\" https://a"`,
    ],
    [
      r`ssh deploy@hote "curl -s -d \"{\\\"token\\\": \\\"s3cr3t-v4lu3\\\"}\" https://a"`,
      r`ssh deploy@hote "curl -s -d \"{\\\"token\\\": [private value]}\" https://a"`,
    ],
    [
      r`kubectl patch secret app -p "{\"data\":{\"db_password\":\"aHVudGVyMg==\"}}"`,
      r`kubectl patch secret app -p "{\"data\":{\"db_password\":[private value]}}"`,
    ],
    [
      r`docker exec app sh -c "curl -d '{\"webhook_secret\": \"zz907abc\"}' https://a"`,
      r`docker exec app sh -c "curl -d '{\"webhook_secret\": [private value]}' https://a"`,
    ],
    [
      r`{"body":"{\"password\":\"hunter2\"}"}`,
      r`{"body":"{\"password\":[private value]}"}`,
    ],
    // La valeur : un guillemet échappé deux fois de plus ne la ferme pas, un espace non plus ; jamais
    // fermée, elle va jusqu'à la fin de sa ligne ; une variable se masque comme dans un JSON.
    [
      r`curl -d "{\"password\":\"hun\\\"ter2\"}" https://a`,
      r`curl -d "{\"password\":[private value]}" https://a`,
    ],
    [
      r`curl -d "{\"password\":\"correct horse battery staple\"}" https://a`,
      r`curl -d "{\"password\":[private value]}" https://a`,
    ],
    [
      r`curl -d "{\"password\":\"hunter2" https://a`,
      r`curl -d "{\"password\":[private value]`,
    ],
    [
      r`curl -d "{\"password\":\"$DB_PASSWORD\"}" https://a`,
      r`curl -d "{\"password\":[private value]}" https://a`,
    ],
    // La chaîne shell finit avant le guillemet échappé qui ferme la valeur : la concaténation de Java.
    [
      r`String corps = "{\"password\":\"" + "hunter2" + "\"}";`,
      r`String corps = "{\"password\":[private value]}";`,
    ],
    // `,` finit une valeur échappée : la clé qui suit se lit.
    [
      r`curl -d "{\"jeton\":\"zz907mdp\",\"PassWord\":\"Basic zz907mdp\"}" https://a`,
      r`curl -d "{\"jeton\":[private value],\"PassWord\":[private value]}" https://a`,
    ],
    // Les en-têtes : leur valeur va jusqu'à son guillemet échappé, espaces compris, et l'en-tête
    // suivant se lit.
    [
      r`curl -d "{\"Authorization\":\"Basic aHVudGVyMg==\"}" https://a`,
      r`curl -d "{\"Authorization\":\"Basic [private value]\"}" https://a`,
    ],
    [
      r`curl -d "{\"Authorization\": \"correct horse battery staple\"}" https://a`,
      r`curl -d "{\"Authorization\": \"[private value]\"}" https://a`,
    ],
    [
      r`curl -d "{\"authorization\":\"Basic hunter2\",\"Authorization\":\"token ghp_R4nd0mT0k3nAbC123\"}" https://a`,
      r`curl -d "{\"authorization\":\"Basic [private value]\",\"Authorization\":\"token [private value]\"}" https://a`,
    ],
    [
      r`curl -d "{\"Cookie\":\"session=hunter2; theme=dark\"}" https://a`,
      r`curl -d "{\"Cookie\":\"[private value]\"}" https://a`,
    ],
    [
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{`"Authorization`":`"Basic hunter2`"}"',
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{`"Authorization`":`"Basic [private value]`"}"',
    ],
    // Un guillemet échappé autrement que celui qui ouvre la valeur ne la ferme pas : `\\\"` du JSON
    // échappé une fois de plus, `` \`" `` d'un JSON dans une chaîne PowerShell.
    [
      r`curl -d "{\"Authorization\":\"Basic hun\\\"ter 2\"}" https://a`,
      r`curl -d "{\"Authorization\":\"Basic [private value]\"}" https://a`,
    ],
    [
      r`curl -d "{\"Cookie\":\"session=hun\\\"ter 2\"}" https://a`,
      r`curl -d "{\"Cookie\":\"[private value]\"}" https://a`,
    ],
    [
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{`"Authorization`":`"Basic hun\\`"ter 2`"}"',
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{`"Authorization`":`"Basic [private value]"}"',
    ],
    // Les guillemets doublés de PowerShell.
    [
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{""Authorization"":""Basic hunter2""}"',
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{""Authorization"":""Basic [private value]""}"',
    ],
    [
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{""Set-Cookie"":""session=hunter2""}"',
      'Invoke-RestMethod -Uri https://a -Method Post -Body "{""Set-Cookie"":""[private value]""}"',
    ],
    // Un attribut XML, un appel.
    [
      r`ssh hote "echo \"<add key=\\\"DbPassword\\\" value=\\\"hunter2\\\" />\" >> web.config"`,
      r`ssh hote "echo \"<add key=\\\"DbPassword\\\" value=\\\"[private value]\\\" />\" >> web.config"`,
    ],
    [
      r`echo "<add key=\"DbPassword\" value=\"hunter2\" />" >> web.config`,
      r`echo "<add key=\"DbPassword\" value=\"[private value]\" />" >> web.config`,
    ],
    [
      r`php -r "define(\"DB_PASSWORD\", \"hunter2\"); echo 1;"`,
      r`php -r "define(\"DB_PASSWORD\", [private value]); echo 1;"`,
    ],
    [
      r`python -c "import os; print(os.getenv(\"API_KEY\", \"hunter2\"))"`,
      r`python -c "import os; print(os.getenv(\"API_KEY\", [private value]))"`,
    ],
  ])("%s", masqueEtRefuse);
});

describe("#907 : ce qui n'est pas un secret reste lisible", () => {
  test.each([
    // Des noms qui ne sont pas des secrets.
    r`curl -d "{\"max_tokens\":\"1024\",\"next_page_token\":\"abc\",\"key\":\"name\"}" https://a`,
    // Un en-tête vide.
    r`curl -d "{\"Authorization\": \"\"}" https://a`,
    // `,` après un nom échappé hors d'un appel : une liste, pas une valeur.
    r`echo "{\"password\", \"user\"}"`,
  ])("%s", (texte) => {
    expect(maskSecretsInText(texte)).toBe(texte);
    expect(hidesSecret({ command: texte })).toBe(false);
  });
});

describe("#907 : un nom échappé ne cache rien aux autres masques", () => {
  test("la valeur d'un nom échappé prise à la ligne suivante n'y cache pas l'option -u", () => {
    // Trouvé par le banc de hasard : lu avec les autres masques, le nom échappé prenait `curl` pour
    // sa valeur, et le masque des options ne voyait plus `-u` ; il passe désormais après eux.
    const texte = `pw${"\\".repeat(10)}":\ncurl -u admin:s3cr3t-v4lu3 x`;
    const masque = maskSecretsInText(texte);
    expect(masque).toContain("-u admin:[private value]");
    expect(masque).not.toContain("s3cr3t");
    expect(hidesSecret({ command: texte })).toBe(true);
    expect(maskSecretsInText(masque)).toBe(masque);
  });
});

describe("#907 : le dernier masque ne fait rien perdre au masque d'avant (revue de la PR 919)", () => {
  // Les exemples de la revue. Lu à chaque passage, le dernier masque retirait au texte les
  // guillemets de `\"hun\\\"ter2\"`, ou un nom : le passage suivant ne prolongeait plus jusqu'à son
  // guillemet le masque de `main`, et `horse battery staple` restait lisible. Il ne lit plus qu'un
  // texte que le masque d'avant laisse tel quel : chaque mot que `main` masquait reste masqué.
  test.each<[string, string, string[]]>([
    [
      r`curl -d "{\"password\":\"hun\\\"ter2\"}" https://a && PGPASSWORD="correct horse battery staple" psql -h db`,
      r`curl -d "{\"password\":[private value]}" https://a && PGPASSWORD=[private value]`,
      ["hun", "ter2", "correct", "horse", "battery", "staple"],
    ],
    [
      `${r`curl -d "{\"password\":\"hun\\\"ter2\"}" https://a`}\nPGPASSWORD="correct horse battery staple" psql -h db`,
      `${r`curl -d "{\"password\":[private value]}" https://a`}\nPGPASSWORD=[private value] psql -h db`,
      ["hun", "ter2", "correct", "horse", "battery", "staple"],
    ],
    [
      r`curl -d "{\"password\":\"hun\\\"ter2\"}" https://a; export DB_PASSWORD="correct horse battery staple"`,
      r`curl -d "{\"password\":[private value]}" https://a; export DB_PASSWORD=[private value]`,
      ["hun", "ter2", "correct", "horse", "battery", "staple"],
    ],
    [
      r`curl -d "{\"secret\" :hunter2,\"user\":\"bob\"}" https://a | curl -d "{ "new_password":"np1","db_password": "correct horse battery"}" https://a`,
      r`curl -d "{\"secret\" :[private value] https://a | curl -d "{ "new_password":[private value] https://a`,
      ["hunter2", "np1", "correct", "horse", "battery"],
    ],
    // L'exemple réduit : le dernier masque prenait `` `"`"TOKEN=" `` pour la valeur de `pw`, et le
    // passage suivant ne voyait plus `TOKEN=`.
    [
      '"pw`":`"`"TOKEN=" Q391qz4YTj471',
      '"pw`":[private value]',
      ["Q391qz4YTj471"],
    ],
  ])("%s", (texte, masque, mots) => {
    masqueEtRefuse(texte, masque);
    for (const mot of mots) expect(masque).not.toContain(mot);
  });
});

/** `morceau` répété sur `taille` caractères environ. */
const repete = (morceau: string, taille: number) =>
  morceau.repeat(Math.ceil(taille / morceau.length));
/** `ouvre` répété, puis autant de `ferme`, en un seul mot, sur `taille` caractères environ. */
const imbrique = (ouvre: string, ferme: string, taille: number) => {
  const fois = Math.ceil(taille / (ouvre.length + ferme.length));
  return ouvre.repeat(fois) + ferme.repeat(fois);
};
/** Une queue que chaque passage du masque ne referme qu'en partie : le texte ne se stabilise pas. */
const QUEUE_INSTABLE = `\ncurl ${'-u`") '.repeat(20)}`;

/** Le temps processeur du masque puis du refus, en ms. */
const masqueEtRefus = (texte: string) => {
  let une = "";
  let refus = false;
  const ms = tempsProcesseur(() => {
    une = maskSecretsInText(texte);
    refus = hidesSecret({ command: texte });
  });
  return { une, refus, ms };
};

/**
 * Masqué et refusé en moins de 150 ms, d'accord, et idempotent, à chaque taille : 50 000 caractères
 * (six passages), 100 000 (trois), 150 000 (deux) et 200 000 (un). Un piège qui ne pèse qu'à
 * plusieurs passages ne se voit pas à 200 000 (revue de la PR 919). Chaque taille se mesure deux
 * fois, et compte la meilleure.
 */
const lineaire = (fabrique: (taille: number) => string) => {
  for (const taille of [50_000, 100_000, 150_000, 200_000]) {
    const texte = fabrique(taille);
    expect(texte.length).toBeGreaterThanOrEqual(taille - 100);
    const { une, refus, ms } = masqueEtRefus(texte);
    expect(Math.min(ms, masqueEtRefus(texte).ms)).toBeLessThan(150);
    expect(refus).toBe(une !== texte);
    expect(maskSecretsInText(une)).toBe(une);
  }
};

describe("#924 : une valeur d'en-tête déjà masquée se passe sans être lue", () => {
  // Lue jusqu'au premier blanc, que `[private value]` ne finit pas, puis passée, elle se relisait
  // jusqu'à la fin du texte à chaque en-tête : 6,7 s sur 200 000 caractères, sur `main` aussi. Le
  // `[private value]` peut venir du texte, ou d'un masque d'avant (une clé d'AWS).
  test.each<[string, (taille: number) => string]>([
    [
      "Authorization:[private value] répété",
      (n) => repete("Authorization:[private value]", n),
    ],
    [
      "Proxy-Authorization=[private value] répété",
      (n) => repete("Proxy-Authorization=[private value]", n),
    ],
    [
      r`\"Authorization\":[private value]\\ répété`,
      (n) => repete(r`\"Authorization\":[private value]\\`, n),
    ],
    [
      r`\"Authorization\":\"[private value]\\ répété`,
      (n) => repete(r`\"Authorization\":\"[private value]\\`, n),
    ],
    [
      r`\"Authorization\":\"AKIAIOSFODNN7EXAMPLE\\ répété`,
      (n) => repete(r`\"Authorization\":\"AKIAIOSFODNN7EXAMPLE\\`, n),
    ],
    [
      r`""Authorization"":""[private value]\\ répété`,
      (n) => repete(r`""Authorization"":""[private value]\\`, n),
    ],
    [
      '`"Authorization`":`"[private value]\\\\ répété',
      (n) => repete('`"Authorization`":`"[private value]\\\\', n),
    ],
    [
      r`\'Authorization\'=\"[private value] répété`,
      (n) => repete(r`\'Authorization\'=\"[private value]`, n),
    ],
  ])(
    "%s : masqué et refusé en moins de 150 ms à chaque taille",
    (_piege, fabrique) => lineaire(fabrique),
  );
});

describe("#907 : le masque reste linéaire sur les textes pièges des guillemets échappés", () => {
  test.each<[string, (taille: number) => string]>([
    // Des valeurs échappées jamais fermées : chacune se lit jusqu'à la fin de sa ligne, une fois.
    [r`\"password\":\" répété`, (n) => repete(r`\"password\":\"`, n)],
    [
      r`\"password\":\" puis \\\" répété`,
      (n) => r`\"password\":\"` + repete(r`\\\"`, n - 16),
    ],
    ['`"password`":`" répété', (n) => repete('`"password`":`"', n)],
    [
      '`"password`":`" puis a\\`" répété',
      (n) => `\`"password\`":\`"${repete('a\\`"', n - 16)}`,
    ],
    [
      r`\"password\":\" répété puis une queue instable`,
      (n) =>
        repete(r`\"password\":\"`, n - QUEUE_INSTABLE.length) + QUEUE_INSTABLE,
    ],
    // Des suites de barres obliques : chaque guillemet échappé se lit en un temps borné.
    ['pw, dix \\ puis ": répété', (n) => repete(`pw${"\\".repeat(10)}":`, n)],
    [
      'pw, vingt \\ puis ": répété',
      (n) => repete(`pw${"\\".repeat(20)}": `, n),
    ],
    ["des \\ puis un nom", (n) => `${"\\".repeat(n - 30)}"password\\":\\"x\\"`],
    [r`\" répété`, (n) => repete(r`\"`, n)],
    ['`" répété', (n) => repete('`"', n)],
    // Des valeurs déjà masquées, permises, ou des noms sans valeur.
    [
      r`\"password\":[private value] répété`,
      (n) => repete(r`\"password\":[private value]`, n),
    ],
    [
      r`\"password\":\"$PASS répété`,
      (n) => repete(r`\"password\":\"$PASS `, n),
    ],
    [r`\"password\":   répété`, (n) => repete(r`\"password\":  `, n)],
    [r`\"password\",  répété`, (n) => repete(r`\"password\", `, n)],
    [
      r`define(\"DB_PASSWORD\",  répété`,
      (n) => repete(r`define(\"DB_PASSWORD\", `, n),
    ],
    // Les en-têtes : une valeur ne se lit pas au-delà de son guillemet échappé, même vide
    // (`""Authorization"":""` répété : 17 s sans cette borne).
    [r`\"Authorization\":\" répété`, (n) => repete(r`\"Authorization\":\"`, n)],
    [
      r`\"Authorization\":\\\"x répété`,
      (n) => repete(r`\"Authorization\":\\\"x`, n),
    ],
    ['""Authorization"":"" répété', (n) => repete('""Authorization"":""', n)],
    [
      '""Authorization"":""$X répété',
      (n) => repete('""Authorization"":""$X', n),
    ],
    [
      r`\"Authorization\":\"Basic  répété`,
      (n) => repete(r`\"Authorization\":\"Basic `, n),
    ],
    [
      r`\"Authorization\":\"x\\\" répété`,
      (n) => r`\"Authorization\":\"` + repete(r`x\\\"`, n - 20),
    ],
    [r`\"Cookie\":\"a= répété`, (n) => repete(r`\"Cookie\":\"a=`, n)],
    ['""Cookie"":""a= répété', (n) => repete('""Cookie"":""a=', n)],
    [
      r`Authorization: \"Basic  répété`,
      (n) => repete(r`Authorization: \"Basic `, n),
    ],
    [r`\"Bearer \" + \" répété`, (n) => repete(r`\"Bearer \" + \"`, n)],
    // Revue de la PR 919 : le masque du mot qui suivait `\"Basic` prenait l'en-tête suivant, dont
    // la valeur, relue, commençait par `[private value]` : 1,4 s à 150 000 caractères (deux
    // passages), mais 8 ms à 200 000 (un seul).
    [
      'Authorization:\\"Basic \\` répété',
      (n) => repete('Authorization:\\"Basic \\`', n),
    ],
    // Un attribut XML échappé jamais fermé, une substitution imbriquée dans un JSON échappé.
    [
      r`<add key=\"DbPassword\" value=\" répété`,
      (n) => repete(r`<add key=\"DbPassword\" value=\"`, n),
    ],
    [
      r`curl -d \"{\\\"password\\\":$(…)\"}`,
      (n) => `curl -d ${imbrique(r`\"{\\\"password\\\":$(`, r`)\"}`, n)}`,
    ],
  ])(
    "%s : masqué et refusé en moins de 150 ms à chaque taille",
    (_piege, fabrique) => lineaire(fabrique),
  );
});

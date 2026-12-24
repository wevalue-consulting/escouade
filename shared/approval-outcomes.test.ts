import { expect, test } from "bun:test";
import * as outcomes from "./approval-outcomes";

// Read off the module, so a sentence it is missing fails the case about it, not the whole file.
const {
  ALREADY_WAITING,
  DECLINED_BY_PERSON,
  doneByPerson,
  HANDLED_BY_PERSON,
  OUTCOME_UNKNOWN,
  outcomeForPerson,
  WITHDRAWN_APPROVALS_OFF,
  WITHDRAWN_RULE_ALLOWS,
} = outcomes;

/*
 * A step that was not carried out comes back with a sentence written to the Bot, and the app drew it
 * as it stood: a person read "Do not try this action ... again" about their own decision. These are
 * the sentences the server sends (server/src/approvals/service.ts re-exports these constants), each
 * with what the person reads instead.
 */

test.each([
  [DECLINED_BY_PERSON, "You declined it."],
  [ALREADY_WAITING, "It's already waiting for your answer."],
  [WITHDRAWN_APPROVALS_OFF, "Withdrawn. You turned off asking before changes."],
  [WITHDRAWN_RULE_ALLOWS, "Withdrawn. A rule you saved now allows it."],
])("the server's sentence %#: the person reads their own", (sent, read) => {
  expect(outcomeForPerson(sent)).toBe(read);
});

test("a request already waiting, as conversations saved before #24 hold it, still reads as the person's own", () => {
  // Escouade (#24) : la phrase ne nomme plus OpenBot, mais l'historique garde l'ancienne.
  const saved =
    "An identical request is already waiting for the person's decision on the Bot's page in OpenBot, so this was not done and no second request was made. Do not repeat it; wait for their answer.";
  expect(saved).not.toBe(ALREADY_WAITING);
  expect(outcomeForPerson(saved)).toBe("It's already waiting for your answer.");
  expect(outcomeForPerson(saved, "fr")).toBe(
    "Cette demande attend déjà votre réponse.",
  );
});

test("a step the person did themselves reads as theirs, and as done", () => {
  // Word for word what the server answers after "I did it myself". It was drawn as a red refusal
  // reading "Do not repeat it; continue from what they have done."
  const sent =
    "The person did this themselves. Do not repeat it; continue from what they have done.";
  expect(outcomeForPerson(sent)).toBe("You did it yourself.");
  expect(sent).toBe(HANDLED_BY_PERSON);
  expect(doneByPerson(sent)).toBe(true);
  expect(doneByPerson(DECLINED_BY_PERSON)).toBe(false);
});

test("a step whose outcome is unknown says so without telling the person what the Bot should do next", () => {
  // Word for word what the server answers when the process running an approved step stopped before
  // saving what happened. Its ending, "before asking the person again", is the Bot's next step.
  const sent =
    "This action was started but its outcome is unknown. It was not repeated. Check whether it happened before asking the person again.";
  expect(outcomeForPerson(sent)).toBe(
    "It started, but there's no telling whether it finished. It wasn't run again.",
  );
  expect(sent).toBe(OUTCOME_UNKNOWN);
});

test("any other step not done keeps why, and loses the Bot's next step", () => {
  expect(
    outcomeForPerson(
      "Not done: The rule that allowed this was removed before it ran. Ask the person again if it is still needed.",
    ),
  ).toBe("Not done: The rule that allowed this was removed before it ran.");
  // A reason in parentheses can hold its own full stops; the sentence ends after them.
  expect(
    outcomeForPerson(
      "Not done: this action could not be carried out (the computer said: disk full. try later). Check whether it happened before asking the person again.",
    ),
  ).toBe(
    "Not done: this action could not be carried out (the computer said: disk full. try later).",
  );
});

test("a boundary's or the computer's own sentence is already for a person, and is left as it is", () => {
  const boundary = "Commands that delete files are not allowed here.";
  expect(outcomeForPerson(boundary)).toBe(boundary);
  expect(outcomeForPerson("")).toBe("");
});

test("nothing a person reads tells them what the Bot should do next", () => {
  for (const sent of [
    DECLINED_BY_PERSON,
    ALREADY_WAITING,
    WITHDRAWN_APPROVALS_OFF,
    WITHDRAWN_RULE_ALLOWS,
    HANDLED_BY_PERSON,
    OUTCOME_UNKNOWN,
  ]) {
    const read = outcomeForPerson(sent);
    expect(read).not.toMatch(
      /\b(Do not|Try the action|Ask the person|wait for their answer)\b/,
    );
    expect(read).not.toMatch(/\byou asked\b/);
  }
});

test("every step that did not run says what happened, then the same two ways on", async () => {
  // These used to point three ways: "do not assume it succeeded", "run it again if it is still
  // needed" and "carry on without it", and a Bot told only the first did nothing with the gap.
  const { NO_ANSWER_CAME } = await import("./bot-prompt");
  const notRun = [
    NO_ANSWER_CAME,
    outcomes.NOT_RUN_WHILE_WAITING,
    // Escouade (#603) : une étape du pas que l'arrêt du tour lui-même a trouvée pas encore lancée.
    outcomes.NOT_RUN_AFTER_TURN_STOPPED,
    WITHDRAWN_APPROVALS_OFF,
    WITHDRAWN_RULE_ALLOWS,
  ];
  for (const sentence of notRun) {
    expect(sentence?.startsWith("Not run: ")).toBe(true);
    expect(
      sentence?.endsWith(
        " Run it again if you still need it, or say in your answer that you could not get it.",
      ),
    ).toBe(true);
    // A person reads only what happened, never the Bot's next step.
    expect(outcomeForPerson(sentence ?? "")).not.toContain("Run it again");
  }
});

test("Escouade (#603) : une étape qu'une personne a arrêtée le dit, et le modèle ne la refait que si elle la redemande", () => {
  const { NOT_RUN_AFTER_STOP, NOT_RUN_AFTER_TURN_STOPPED } = outcomes;
  // Le modèle lit qui a arrêté, et qu'il ne refait l'étape que si la personne la redemande.
  expect(NOT_RUN_AFTER_STOP.startsWith("Not run: ")).toBe(true);
  expect(NOT_RUN_AFTER_STOP).toContain("the person stopped the turn");
  expect(NOT_RUN_AFTER_STOP).toContain("only if they ask for it again");
  // Pas la voix commune, qui l'invitait à refaire l'étape au tour suivant.
  expect(NOT_RUN_AFTER_STOP).not.toContain("Run it again if you still need it");
  // Le tour arrêté par lui-même (son délai, une pause) n'en accuse pas la personne.
  expect(NOT_RUN_AFTER_TURN_STOPPED).not.toContain("person");
  // La personne lit la même chose dans les deux cas, dans sa langue.
  for (const sentence of [NOT_RUN_AFTER_STOP, NOT_RUN_AFTER_TURN_STOPPED]) {
    expect(outcomeForPerson(sentence)).toBe(
      "Not done. The turn was stopped before this step.",
    );
    expect(outcomeForPerson(sentence, "fr")).toBe(
      "Non fait. Le tour a été arrêté avant cette étape.",
    );
  }
});

test("Escouade (#423) : une action peut-être faite le dit, sans dire au collègue IA quoi faire", () => {
  const { MAYBE_RUN } = outcomes;
  // Le collègue IA lit qu'elle a pu avoir lieu, et qu'il vérifie avant de la refaire.
  expect(MAYBE_RUN.startsWith("Not run")).toBe(false);
  expect(MAYBE_RUN).toContain("may have been carried out");
  expect(MAYBE_RUN).toContain(
    "Check whether it happened before running it again",
  );
  // La personne lit la même chose, dans ses mots et dans sa langue.
  expect(outcomeForPerson(MAYBE_RUN)).toBe(
    "Maybe done. No result came back, but it may have happened: check before doing it again.",
  );
  expect(outcomeForPerson(MAYBE_RUN, "fr")).toBe(
    "Peut-être exécuté. Aucun résultat n'est revenu, mais l'action a pu avoir lieu : vérifiez avant de la refaire.",
  );
});

test("Escouade (#454) : un « peut-être exécuté » se lit à sa marque, même réécrit", () => {
  const { MAYBE_RUN_HEAD, maybeRun, isMaybeRun } = outcomes;
  // La marque est celle des réponses déjà gardées en base : elle ne change pas.
  expect(MAYBE_RUN_HEAD).toBe("Maybe run: ");
  const reecrite = maybeRun("the call left, and nothing came back.");
  expect(reecrite.startsWith(MAYBE_RUN_HEAD)).toBe(true);
  expect(isMaybeRun(reecrite)).toBe(true);
  expect(isMaybeRun(outcomes.UNANSWERED)).toBe(false);
  // La personne lit « peut-être exécuté » et la raison, jamais la suite écrite pour le collègue IA.
  expect(outcomeForPerson(reecrite, "fr")).toBe(
    "Peut-être exécuté : the call left, and nothing came back.",
  );
  expect(outcomeForPerson(reecrite)).toBe(
    "Maybe done: the call left, and nothing came back.",
  );
  // Une raison connue est dite en français, même si la phrase qui la porte a changé.
  expect(
    outcomeForPerson(
      `${MAYBE_RUN_HEAD}no result came back for this call, but it may have been carried out, for instance if the turn was stopped after the call was sent. Check it first.`,
      "fr",
    ),
  ).toBe(
    "Peut-être exécuté : aucun résultat n'est revenu pour cet appel, mais l'action a pu avoir lieu, par exemple si le tour a été arrêté après son envoi.",
  );
});

test("Escouade (#454) : la phrase de la v0.2.12, gardée en base, se lit encore en français", () => {
  // Copiée en toutes lettres : c'est ce que les conversations de la v0.2.12 portent (#423).
  const v0212 =
    "Maybe run: no result came back for this call, but it may have been carried out, for instance if the turn was stopped after the call was sent. Check whether it happened before running it again, or say in your answer that you do not know whether it was done.";
  expect(outcomes.isMaybeRun(v0212)).toBe(true);
  expect(outcomeForPerson(v0212, "fr")).toStartWith("Peut-être exécuté");
  expect(outcomeForPerson(v0212, "fr")).not.toContain("Check whether");
});

test("Escouade (#454) : une action d'ordinateur arrêtée en route est peut-être faite", () => {
  const { COMPUTER_MAYBE_RUN } = outcomes;
  expect(outcomes.isMaybeRun(COMPUTER_MAYBE_RUN)).toBe(true);
  expect(COMPUTER_MAYBE_RUN).toContain(
    "Check whether it happened before running it again",
  );
  expect(outcomeForPerson(COMPUTER_MAYBE_RUN, "fr")).toBe(
    "Peut-être exécuté. Le tour a été arrêté pendant que l'action partait vers l'ordinateur : vérifiez avant de la refaire.",
  );
  expect(outcomeForPerson(COMPUTER_MAYBE_RUN)).toBe(
    "Maybe done. The turn was stopped while this action was on its way to the computer: check before doing it again.",
  );
});

/*
 * Escouade (#454) : dans un tour sans navigateur, une action d'ordinateur restée sans réponse est
 * peut-être faite, ou encore en cours (le navigateur l'exécute peut-être encore). Vérifier ne voit
 * pas encore son effet. Le collègue IA a pour consigne de ne pas la refaire dans ce tour, et de dire
 * qu'il ne sait pas : une consigne qu'il lit, pas un contrôle. La personne lit la même chose, sans
 * qu'on lui promette que l'action ne sera pas refaite.
 */
test("Escouade (#454) : une action d'ordinateur relue par un tour sans navigateur porte la consigne de ne pas la refaire", () => {
  const { COMPUTER_MAYBE_IN_FLIGHT } = outcomes;
  expect(COMPUTER_MAYBE_IN_FLIGHT).toStartWith("Maybe run: ");
  expect(outcomes.isMaybeRun(COMPUTER_MAYBE_IN_FLIGHT)).toBe(true);
  expect(COMPUTER_MAYBE_IN_FLIGHT).toContain("may still be in progress");
  expect(COMPUTER_MAYBE_IN_FLIGHT).toContain(
    "Do not run it again in this turn; say in your answer that you do not know whether it happened.",
  );
  expect(COMPUTER_MAYBE_IN_FLIGHT).not.toContain("before running it again");
  expect(outcomeForPerson(COMPUTER_MAYBE_IN_FLIGHT, "fr")).toBe(
    "Peut-être exécuté, ou encore en cours. Aucun résultat n'est revenu pour cette action d'ordinateur : le collègue IA a pour consigne de ne pas la refaire.",
  );
  expect(outcomeForPerson(COMPUTER_MAYBE_IN_FLIGHT)).toBe(
    "Maybe done, or still in progress. No result came back for this computer action: the Bot is told not to run it again.",
  );
});

/*
 * Escouade (#516) : la même consigne pour un relais ou un sous-agent relu par un tour sans
 * navigateur, dont le travail peut continuer après l'arrêt du tour. Une phrase à elle : « this
 * computer action » serait faux d'un relais. La personne lit une consigne, pas une promesse.
 */
test("Escouade (#516) : un relais ou un sous-agent relu par un tour sans navigateur porte la consigne de ne pas le refaire", () => {
  const { MAYBE_STILL_RUNNING, COMPUTER_MAYBE_IN_FLIGHT } = outcomes;
  expect(MAYBE_STILL_RUNNING).toStartWith("Maybe run: ");
  expect(outcomes.isMaybeRun(MAYBE_STILL_RUNNING)).toBe(true);
  expect(MAYBE_STILL_RUNNING).toContain("may still be in progress");
  expect(MAYBE_STILL_RUNNING).toContain("a handoff or a subagent");
  expect(MAYBE_STILL_RUNNING).not.toContain("computer");
  expect(MAYBE_STILL_RUNNING).toEndWith(
    "Do not run it again in this turn; say in your answer that you do not know whether it happened.",
  );
  expect(MAYBE_STILL_RUNNING).not.toContain("before running it again");
  expect(MAYBE_STILL_RUNNING).not.toBe(COMPUTER_MAYBE_IN_FLIGHT);
  expect(outcomeForPerson(MAYBE_STILL_RUNNING, "fr")).toBe(
    "Peut-être exécuté, ou encore en cours. Aucun résultat n'est revenu, et un relais ou un sous-agent peut continuer après l'arrêt du tour : le collègue IA a pour consigne de ne pas le refaire.",
  );
  expect(outcomeForPerson(MAYBE_STILL_RUNNING)).toBe(
    "Maybe done, or still in progress. No result came back, and a handoff or a subagent can go on after the turn stopped: the Bot is told not to run it again.",
  );
});

test("Escouade (#454) : un appel resté sans réponse se lit en français, raison comprise", () => {
  expect(outcomeForPerson(outcomes.UNANSWERED, "fr")).toBe(
    "Non exécuté : aucun résultat n'est revenu pour cet appel avant que la conversation ne continue.",
  );
  expect(outcomeForPerson(outcomes.UNANSWERED)).toBe(
    "Not run: no result came back for this call before the conversation moved on.",
  );
});

test("Escouade (#482) : un envoi refusé avant sa carte, qui aurait masqué un secret, se lit pour la personne", () => {
  // La phrase écrite pour le collègue IA, que la ligne de l'ordinateur garde pour raison au registre.
  expect(outcomes.SECRET_HIDDEN_ON_CARD).toStartWith(
    "Refused before asking the person",
  );
  expect(outcomeForPerson(outcomes.SECRET_HIDDEN_ON_CARD)).toBe(
    "Refused without an approval card: it would have hidden something that looks like a password or a key. Nothing was sent.",
  );
  expect(outcomeForPerson(outcomes.SECRET_HIDDEN_ON_CARD, "fr")).toBe(
    "Refusé sans carte de validation : elle aurait masqué ce qui ressemble à un mot de passe ou à une clé. Rien n'a été envoyé.",
  );
});

test("Escouade (#485) : un envoi refusé avant sa carte, qui n'en aurait pas tout montré, se lit pour la personne, avec les limites de la carte", () => {
  expect(outcomes.CUT_ON_CARD).toStartWith("Refused before asking the person");
  expect(outcomeForPerson(outcomes.CUT_ON_CARD)).toBe(
    "Refused without an approval card: it had too many items, or too much formatting, for the card to show all of it. The card shows at most 20 items per list, 20 recipients for example. Nothing was sent. Send it yourself, or ask the Bot to send it in several parts.",
  );
  expect(outcomeForPerson(outcomes.CUT_ON_CARD, "fr")).toBe(
    "Refusé sans carte de validation : l'envoi avait trop d'éléments, ou une mise en forme trop riche, pour qu'elle le montre en entier. Elle montre au plus 20 éléments par liste, 20 destinataires par exemple. Rien n'a été envoyé. Envoyez-le vous-même, ou demandez au collègue IA de l'envoyer en plusieurs fois.",
  );
});

test("Escouade (#722) : un refus de la porte des validations se reconnaît à sa phrase, et rien d'autre", () => {
  const { refusedByGate } = outcomes;
  // Les refus de la porte, tels que la route des validations les rend (la phrase entière, espaces autour compris).
  for (const refusal of [
    DECLINED_BY_PERSON,
    ALREADY_WAITING,
    outcomes.SECRET_HIDDEN_ON_CARD,
    outcomes.CUT_ON_CARD,
  ]) {
    expect(refusedByGate(refusal)).toBe(true);
    expect(refusedByGate(` ${refusal}\n`)).toBe(true);
    // Chacun a sa phrase pour la personne : c'est elle qu'elle lit.
    expect(outcomeForPerson(refusal)).not.toBe(refusal);
  }
  // Une étape non faite, faite par la personne ou peut-être faite n'est pas un refus de la porte.
  for (const other of [
    HANDLED_BY_PERSON,
    OUTCOME_UNKNOWN,
    WITHDRAWN_APPROVALS_OFF,
    outcomes.NOT_RUN_WHILE_WAITING,
    outcomes.NOT_DONE,
    outcomes.COMPUTER_MAYBE_RUN,
    "That did not work.",
    "The action does not match an unanswered tool call in this conversation.",
    // Une phrase qui ne fait que commencer comme un refus de la porte n'en est pas un.
    outcomes.SECRET_HIDDEN_ON_CARD.slice(0, 60),
    // Ni un texte qui cite une phrase de la porte, au milieu ou au début : l'action a pu avoir lieu.
    `Error: ${DECLINED_BY_PERSON}`,
    `${outcomes.SECRET_HIDDEN_ON_CARD} From the page.`,
    "",
  ])
    expect(refusedByGate(other)).toBe(false);
});

// Escouade (#1414) : une création Docs arrêtée avant sa carte, dite à la personne dans sa langue.
test("#1414, les refus de Docs avant la carte se disent à la personne, sans le message de Docs", async () => {
  const docs = await import("./lasuite-docs");
  const illisible = `${docs.PARENT_ILLISIBLE.debut}Docs has no document with this id.${docs.PARENT_ILLISIBLE.fin}`;
  for (const [phrase, debut] of [
    [docs.PARENT_INVALIDE, "Le document parent n'est pas reconnu"],
    [docs.SOUS_PARENT_INTERDIT, "Vous pouvez ouvrir le document parent"],
    [illisible, "Le document parent n'a pas pu être ouvert avec votre compte"],
  ] as const) {
    const fr = outcomes.outcomeForPerson(phrase, "fr");
    expect(fr.startsWith(debut)).toBe(true);
    expect(fr).toContain("rien n'a été demandé ni créé");
    const en = outcomes.outcomeForPerson(phrase, "en");
    expect(en).toContain("nothing was asked or created");
    expect(en).not.toContain("parentId");
    expect(en).not.toContain("Ask the person");
  }
  expect(outcomes.outcomeForPerson(illisible, "fr")).not.toContain(
    "no document",
  );
  // Les phrases fixes restent lisibles au registre ; celle qui porte le message de Docs, non.
  expect(outcomes.isFixedOutcome(docs.PARENT_INVALIDE)).toBe(true);
  expect(outcomes.isFixedOutcome(docs.SOUS_PARENT_INTERDIT)).toBe(true);
  expect(outcomes.isFixedOutcome(illisible)).toBe(false);
  // Le début et la fin seuls, sans message entre les deux, ne sont pas cette phrase.
  const vide = `${docs.PARENT_ILLISIBLE.debut}${docs.PARENT_ILLISIBLE.fin}`;
  expect(outcomes.outcomeForPerson(vide, "fr")).toBe(vide);
});

test("#1416, le partage du parent changé à la reprise se dit à la personne, avec quoi faire", async () => {
  const { PARTAGE_PARENT_CHANGE } = await import("./lasuite-docs");
  const refus = outcomes.notDoneOnRecheck(PARTAGE_PARENT_CHANGE);
  // Le collègue IA reçoit la même raison que la personne.
  expect(refus).toContain(PARTAGE_PARENT_CHANGE);
  expect(outcomes.outcomeForPerson(refus, "fr")).toBe(
    "Non fait : qui peut lire le document parent a changé depuis la carte. Aucun document créé. Relisez le partage du document parent dans Docs, puis redemandez la création si elle est toujours voulue.",
  );
  expect(outcomes.outcomeForPerson(refus, "en")).toContain(
    "who can read the parent document has changed since the card",
  );
  // Une phrase fixe, sans rien de l'action : lisible au registre.
  expect(outcomes.isFixedOutcome(refus)).toBe(true);
});

// Escouade (#1439) : deux refus d'avant la carte et deux échecs de la création Docs, dits à la
// personne dans sa langue, sans changer la phrase écrite pour le collègue IA.
test("#1439, les refus de contenu non montré et les échecs de la création Docs se disent à la personne", async () => {
  const docs = await import("./lasuite-docs");
  const drive = await import("./lasuite-drive");
  const sousParent = `${docs.CONTENU_NON_MONTRE.debut}65536${docs.CONTENU_NON_MONTRE.fin}`;
  const dossier = `${drive.DOSSIER_NON_MONTRE.debut}2000${drive.DOSSIER_NON_MONTRE.fin}`;
  for (const [phrase, fr, en] of [
    [
      sousParent,
      "Sous un document parent, la carte doit montrer tout le contenu",
      "Under a parent document, the card must show all of the content",
    ],
    [
      dossier,
      "Dans un dossier, le fichier est aussitôt lisible par d'autres personnes",
      "In a folder, the file is readable by other people at once",
    ],
    [
      docs.CREATION_SANS_CONTENU,
      "Cette instance de Docs n'accepte pas de contenu à la création d'un document",
      "This Docs instance does not accept content when a document is created. No document was created.",
    ],
    [
      docs.CREATION_SANS_IDENTIFIANT,
      "Docs n'a pas rendu l'identifiant du nouveau document : il a peut-être été créé",
      "Docs did not return the new document's id: it may have been created",
    ],
  ] as const) {
    const pourElle = outcomes.outcomeForPerson(phrase, "fr");
    expect(pourElle.startsWith(fr)).toBe(true);
    expect(pourElle).not.toMatch(
      /Refused before|Ask the person|UTF-16|folderId|CONVERSION_UPLOAD_ENABLED/,
    );
    const inEnglish = outcomes.outcomeForPerson(phrase, "en");
    expect(inEnglish.startsWith(en)).toBe(true);
    expect(inEnglish).not.toMatch(
      /Refused before|Ask the person|UTF-16|folderId|CONVERSION_UPLOAD_ENABLED/,
    );
  }
  // Entre le début et la fin, un nombre seul : un autre texte n'est pas cette phrase.
  for (const milieu of ["", "65536 code units) or a note (", "six"]) {
    const autre = `${docs.CONTENU_NON_MONTRE.debut}${milieu}${docs.CONTENU_NON_MONTRE.fin}`;
    expect(outcomes.outcomeForPerson(autre, "fr")).toBe(autre);
  }
  const autreDossier = `${drive.DOSSIER_NON_MONTRE.debut}beaucoup de${drive.DOSSIER_NON_MONTRE.fin}`;
  expect(outcomes.outcomeForPerson(autreDossier, "fr")).toBe(autreDossier);
  // Les deux échecs sont des phrases fixes, lisibles au registre.
  expect(outcomes.isFixedOutcome(docs.CREATION_SANS_CONTENU)).toBe(true);
  expect(outcomes.isFixedOutcome(docs.CREATION_SANS_IDENTIFIANT)).toBe(true);
});

// Escouade (#1993) : le dossier d'un dépôt que Fichiers n'a pas laissé lire, dit à la personne.
test("#1993, un dossier illisible avant un dépôt se dit sans le message de Fichiers", async () => {
  const {
    CONNEXION_FICHIERS_REFUSEE,
    CONTENU_DU_DOSSIER_ILLISIBLE: contenu,
    DOSSIER_ILLISIBLE,
    PANNE_PASSAGERE_DE_FICHIERS,
  } = await import("./lasuite-drive");
  const message = `${PANNE_PASSAGERE_DE_FICHIERS} Drive refused this request (503): Upstream overloaded.`;
  for (const phrase of [
    `${DOSSIER_ILLISIBLE} ${message}`,
    `${contenu} ${message}`,
    outcomes.notDoneOnRecheck(`${DOSSIER_ILLISIBLE} ${message}`),
  ]) {
    expect(outcomes.outcomeForPerson(phrase, "fr")).toBe(
      "Fichiers n'a pas permis de vérifier le dossier avec votre compte. Aucun fichier déposé. Attendez quelques minutes, puis redemandez.",
    );
    expect(outcomes.outcomeForPerson(phrase, "en")).not.toContain("overloaded");
    expect(outcomes.isFixedOutcome(phrase)).toBe(false);
  }
  // Un droit ou un réglage ne s'attend pas : rien ne dit d'attendre.
  for (const debut of [DOSSIER_ILLISIBLE, contenu]) {
    const refus = `${debut} Drive refused this request (403).`;
    expect(outcomes.outcomeForPerson(refus, "fr")).toBe(
      "Fichiers n'a pas permis de vérifier le dossier avec votre compte. Aucun fichier déposé. Vérifiez dans Fichiers que vous pouvez ouvrir ce dossier ; si c'est le cas, prévenez l'administrateur.",
    );
    expect(outcomes.outcomeForPerson(refus, "en")).not.toContain("Wait");
  }
  // Une connexion refusée ne s'attend pas : elle se répare.
  expect(
    outcomes.outcomeForPerson(
      `${DOSSIER_ILLISIBLE} ${CONNEXION_FICHIERS_REFUSEE} If they have never opened Drive…`,
      "fr",
    ),
  ).toContain("reconnectez-le dans Connexions");
  // Le début seul compte : la même phrase citée ailleurs reste ce qu'elle est.
  const citee = `Le modèle a dit : ${DOSSIER_ILLISIBLE}`;
  expect(outcomes.outcomeForPerson(citee, "fr")).toBe(citee);
});

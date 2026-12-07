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

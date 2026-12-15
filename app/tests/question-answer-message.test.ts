import { expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  answerMessage,
  shownAnswer,
  shownAnswers,
} from "@/components/approvals/question-notice";

/**
 * An answer typed in the conversation is drawn at once, under the id and in the words the server
 * stores it as, so the stored copy read back later is the same message rather than a second one. The
 * person sees only what they wrote: the question it quotes is for the Bot.
 */

const question = {
  id: "q1",
  botId: "assistant",
  threadId: "thread",
  channelId: "c1",
  question: "Which launch date should I use?",
  createdAt: "2026-11-04T10:00:00Z",
};

test("an answer is drawn under the id the server stores it as", () => {
  const message = answerMessage(question, "Nov 5");
  expect(message.id).toBe("person-response:q1");
  expect(message.content).toBe(
    "In response to your question: Which launch date should I use?\n\nNov 5",
  );
});

test("an answer shows only what the person wrote", () => {
  const shown = shownAnswer(answerMessage(question, "Nov 5\n\nand ship it"));
  expect(shown.content).toBe("Nov 5\n\nand ship it");
});

test("a message that merely reads like an answer is left alone", () => {
  const typed = {
    id: "m1",
    role: "user" as const,
    content: "In response to your question: yes\n\nNov 5",
  };
  expect(shownAnswer(typed)).toBe(typed);
});

/*
 * Escouade (#1464) : une réponse que la file d'attente du serveur a portée (#1113, #1131) est
 * gardée sous l'identifiant du message mis en file, pas sous `person-response:`. Elle se reconnaît à
 * sa place : le premier message de la personne après la question du collègue IA (`ask_person`).
 */
const demande = (question: string, id = "appel-1"): Message => ({
  id: `assistant-${id}`,
  role: "assistant",
  content: "",
  toolCalls: [
    {
      id,
      type: "function",
      function: { name: "ask_person", arguments: JSON.stringify({ question }) },
    },
  ],
});
const portee = (id: string, question: string, reponse: string): Message => ({
  id,
  role: "user",
  content: `In response to your question: ${question}\n\n${reponse}`,
});

test("une réponse portée par la file du serveur ne montre que ce que la personne a écrit", () => {
  const question = "Quel texte dois-je recopier ?";
  const fil: Message[] = [
    { id: "m0", role: "user", content: "Prépare la note." },
    demande(question),
    { id: "t1", role: "tool", toolCallId: "appel-1", content: "{}" },
    portee("file-42", question, "Ne crée rien."),
  ];
  const montres = shownAnswers(fil);
  expect(montres.at(-1)?.content).toBe("Ne crée rien.");
  expect(montres.at(-1)?.id).toBe("file-42");
  // Le reste du fil est inchangé, objet pour objet.
  expect(montres.slice(0, 3)).toEqual(fil.slice(0, 3));
  expect(montres[0]).toBe(fil[0]);
});

test("une question qui contient une ligne vide est retirée en entier", () => {
  const question = "Deux points :\n\n1. le titre ;\n2. le dossier.";
  const montres = shownAnswers([
    demande(question),
    portee("file-7", question, "Titre : Atlas\n\nDossier : Culture"),
  ]);
  expect(montres.at(-1)?.content).toBe("Titre : Atlas\n\nDossier : Culture");
});

test("un message qui ressemble à une réponse, sans question avant lui, reste tel quel", () => {
  const question = "Quel texte ?";
  const tape = portee("m9", "oui", "plus tard");
  const fil: Message[] = [
    demande(question),
    portee("file-1", question, "Ne crée rien."),
    { id: "a2", role: "assistant", content: "C'est noté." },
    tape,
  ];
  const montres = shownAnswers(fil);
  expect(montres.at(1)?.content).toBe("Ne crée rien.");
  // La question a déjà sa réponse : le message suivant de la personne n'en est pas une.
  expect(montres.at(-1)).toBe(tape);
});

test("la réponse écrite sous person-response: le reste, même sans la question dans le fil", () => {
  const montres = shownAnswers([
    answerMessage(question, "Nov 5\n\nand ship it"),
  ]);
  expect(montres[0]?.content).toBe("Nov 5\n\nand ship it");
});

test("de deux questions posées dans un même pas, la réponse retire la dernière", () => {
  const premiere = "Quel titre ?";
  const derniere = "Quel dossier ?\n\nCulture ou Sport ?";
  const pas: Message = {
    id: "assistant-2",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "appel-a",
        type: "function",
        function: {
          name: "ask_person",
          arguments: JSON.stringify({ question: premiere }),
        },
      },
      {
        id: "appel-b",
        type: "function",
        function: {
          name: "ask_person",
          arguments: JSON.stringify({ question: derniere }),
        },
      },
    ],
  };
  const montres = shownAnswers([pas, portee("file-3", derniere, "Culture")]);
  expect(montres.at(-1)?.content).toBe("Culture");
});

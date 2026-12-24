import { readConnectPrompt } from "@openbot/shared/connect-prompt";
import { t } from "@/lib/i18n";
import { personMessage } from "@/lib/i18n/person-messages";

/**
 * Escouade (#692) : ce qu'une personne qui n'administre pas lit d'une application dont la liste
 * d'outils n'a pas pu être lue, ou null.
 *
 * Seulement quand le serveur a remplacé le diagnostic par un code du catalogue des messages
 * (`lastErrorCode`) : le diagnostic brut est écrit pour l'administrateur, qui le lit sur la page de
 * l'application. Le texte du code dans la langue de l'interface ; pour un code que cette interface
 * ne connaît pas encore, la phrase de repli du serveur, qui ne reprend pas le diagnostic.
 */
export function unreadableToolsNotice(server: {
  lastError: string | null;
  lastErrorCode?: string;
}): string | null {
  if (!server.lastErrorCode) return null;
  return (
    personMessage({ code: server.lastErrorCode, params: {} }) ??
    server.lastError
  );
}

/**
 * Escouade (#939) : une application ajoutée, sans outils, dont la dernière lecture de la liste a échoué.
 * Ce qu'elle propose est inconnu : ce n'est ni une application qui manque, ni une qui ne propose rien.
 */
export function toolsUnread(server: {
  tools: readonly unknown[];
  lastError: string | null;
}): boolean {
  return server.tools.length === 0 && Boolean(server.lastError);
}

/**
 * What an app's empty tool list says about the last time its tools were asked for.
 *
 * `lastError` is the server's record of why the last refresh listed nothing, and the refresh runs as
 * the person who pressed it. When that person had not connected the app, the record is the refusal
 * a Bot gets, which opens with the `[connect-app]{...}` marker the chat draws as a card. A page has
 * no card to draw there, so the marker never reaches the screen: the team edition shows the
 * refusal's own sentence, and the personal edition points its one person at the Connect above,
 * because "ask again" is about a conversation and this is a page.
 *
 * Any other record is the server's own sentence, shown as it is.
 *
 * Escouade (#692) : un record que le serveur a remplacé par un code du catalogue des messages
 * (`lastErrorCode`) se lit par {@link unreadableToolsNotice}, dans la langue de l'interface.
 */
export function toolsListError(
  lastError: string | null,
  reader: { title: string; personal: boolean },
  lastErrorCode?: string,
): string | null {
  if (lastError === null) return null;
  if (lastErrorCode) return unreadableToolsNotice({ lastError, lastErrorCode });
  const prompt = readConnectPrompt(lastError);
  if (!prompt) return lastError;
  if (!reader.personal) return prompt.message || null;
  return prompt.reason === "reconnect"
    ? t(
        `Votre accès à ${reader.title} a été retiré. Reconnectez-le ci-dessus pour lister ses outils.`,
        `Your ${reader.title} access was withdrawn. Reconnect it above to list its tools.`,
      )
    : t(
        `Connectez votre compte ${reader.title} ci-dessus pour lister ses outils.`,
        `Connect your ${reader.title} account above to list its tools.`,
      );
}

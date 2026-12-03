// SPDX-License-Identifier: EUPL-1.2
// Copyright (c) 2026 WeValue Consulting

import type { CopilotChatConfigurationProviderProps } from "@copilotkit/react-core/v2";
import { t } from "@/lib/i18n";

/**
 * Les libellés du composant de conversation du SDK (champ de saisie, boutons copier, régénérer…),
 * qu'il écrit en anglais par défaut. Passés à `CopilotChatConfigurationProvider` par `labels`.
 * L'anglais reprend mot pour mot les valeurs par défaut du SDK, sauf les deux qui le nomment.
 */
export function chatLabels(): NonNullable<
  CopilotChatConfigurationProviderProps["labels"]
> {
  return {
    chatInputPlaceholder: t("Écrivez un message…", "Type a message..."),
    chatInputToolbarStartTranscribeButtonLabel: t("Dicter", "Transcribe"),
    chatInputToolbarCancelTranscribeButtonLabel: t("Annuler", "Cancel"),
    chatInputToolbarFinishTranscribeButtonLabel: t("Terminer", "Finish"),
    chatInputToolbarAddButtonLabel: t(
      "Ajouter des pièces jointes",
      "Add attachments",
    ),
    chatInputToolbarToolsButtonLabel: t("Outils", "Tools"),
    chatInputToolbarSendButtonLabel: t("Envoyer le message", "Send message"),
    chatInputToolbarStopButtonLabel: t("Arrêter", "Stop"),
    assistantMessageToolbarCopyCodeLabel: t("Copier", "Copy"),
    assistantMessageToolbarCopyCodeCopiedLabel: t("Copié", "Copied"),
    assistantMessageToolbarCopyMessageLabel: t("Copier", "Copy"),
    assistantMessageToolbarThumbsUpLabel: t("Bonne réponse", "Good response"),
    assistantMessageToolbarThumbsDownLabel: t(
      "Mauvaise réponse",
      "Bad response",
    ),
    assistantMessageFeedbackCommentPlaceholder: t(
      "Ajouter un commentaire (facultatif)",
      "Add a comment (optional)",
    ),
    assistantMessageFeedbackCommentSubmitLabel: t(
      "Envoyer le commentaire",
      "Send comment",
    ),
    assistantMessageToolbarReadAloudLabel: t("Lire à voix haute", "Read aloud"),
    assistantMessageToolbarRegenerateLabel: t("Régénérer", "Regenerate"),
    userMessageToolbarCopyMessageLabel: t("Copier", "Copy"),
    userMessageToolbarEditMessageLabel: t("Modifier", "Edit"),
    userMessageToolbarPreviousBranchLabel: t(
      "Version précédente",
      "Previous branch",
    ),
    userMessageToolbarNextBranchLabel: t("Version suivante", "Next branch"),
    chatDisclaimerText: t(
      "L'IA peut se tromper. Vérifiez les informations importantes.",
      "AI can make mistakes. Please verify important information.",
    ),
    chatToggleOpenLabel: t("Ouvrir la conversation", "Open chat"),
    chatToggleCloseLabel: t("Fermer la conversation", "Close chat"),
    chatScrollToBottomLabel: t("Aller en bas", "Scroll to bottom"),
    chatConnectingLabel: t(
      "Chargement de la conversation",
      "Loading conversation",
    ),
    // Le SDK écrit « CopilotKit Chat » : aucun nom de marque dans l'interface.
    modalHeaderTitle: t("Conversation", "Chat"),
    welcomeMessageText: t(
      "Que puis-je faire pour vous ?",
      "How can I help you today?",
    ),
    reasoningMessageThinkingLabel: t("Réflexion…", "Thinking…"),
    chatInputSlashMenuLabel: t("Compétences", "Slash commands"),
    chatInputSlashMenuEmptyText: t(
      "Aucune compétence trouvée",
      "No commands found",
    ),
    attachmentRemoveButtonLabel: t(
      "Retirer la pièce jointe",
      "Remove attachment",
    ),
    attachmentPlayVideoButtonLabel: t("Lire la vidéo", "Play video"),
    attachmentPreviewCloseButtonLabel: t("Fermer l'aperçu", "Close preview"),
    modalHeaderCloseButtonLabel: t("Fermer", "Close"),
    modalHeaderThreadsButtonLabel: t(
      "Ouvrir les conversations",
      "Open threads",
    ),
    sidebarLabel: t("Panneau de conversation", "Chat sidebar"),
  };
}

import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { i18n } from "@/i18n/i18next";

export type AgentInputSubmitResult = "noop" | "queued" | "submitted" | "failed";

function collectManagedAttachmentIds(attachments: readonly unknown[]): string[] {
  const ids: string[] = [];
  for (const attachment of attachments) {
    if (typeof attachment !== "object" || attachment === null || !("kind" in attachment)) {
      continue;
    }
    if (
      attachment.kind === "image" &&
      "metadata" in attachment &&
      typeof attachment.metadata === "object" &&
      attachment.metadata !== null &&
      "id" in attachment.metadata &&
      typeof attachment.metadata.id === "string"
    ) {
      ids.push(attachment.metadata.id);
      continue;
    }
    if (
      attachment.kind === "browser_element" &&
      "attachment" in attachment &&
      typeof attachment.attachment === "object" &&
      attachment.attachment !== null &&
      "screenshot" in attachment.attachment &&
      typeof attachment.attachment.screenshot === "object" &&
      attachment.attachment.screenshot !== null &&
      "id" in attachment.attachment.screenshot &&
      typeof attachment.attachment.screenshot.id === "string"
    ) {
      ids.push(attachment.attachment.screenshot.id);
    }
  }
  return ids;
}

/**
 * Keeps the local files of `attachments` from attachment garbage collection until the returned
 * release runs, for a submit that holds them while they may leave the draft.
 */
export function retainSubmittedAttachments(attachments: readonly unknown[]): () => void {
  const releases = collectManagedAttachmentIds(attachments).map((id) =>
    retainAttachmentForGarbageCollection(id),
  );
  return () => {
    for (const release of releases) release();
  };
}

export interface AgentInputSubmitActionInput<TAttachment> {
  message: string;
  attachments: TAttachment[];
  hasExternalContent?: boolean;
  allowEmptySubmit?: boolean;
  submitBehavior?: "clear" | "preserve-and-lock";
  forceSend?: boolean;
  /** Leaves the input, attachments and draft as they are: they hold what the user typed since. */
  preserveInput?: boolean;
  isAgentRunning: boolean;
  canSubmit: boolean;
  /** Resolves once the host has the message in its queue. */
  queueMessage: (input: { message: string; attachments: TAttachment[] }) => Promise<void>;
  submitMessage: (input: { message: string; attachments: TAttachment[] }) => Promise<void>;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  setUserInput: (text: string) => void;
  setAttachments: (attachments: TAttachment[]) => void;
  getDraftRevision: () => number;
  setSendError: (message: string | null) => void;
  setIsProcessing: (isProcessing: boolean) => void;
  onSubmitError?: (error: unknown) => void;
  failedToSendMessage?: string;
}

/** A send that left the input alone must leave the draft alone too: it holds newer edits. */
function shouldClearDraftAfterSend(
  input: { preserveInput?: boolean; getDraftRevision: () => number },
  clearedInput: boolean,
  submittedRevision: number | null,
): boolean {
  if (input.preserveInput === true) return false;
  return !clearedInput || input.getDraftRevision() === submittedRevision;
}

export async function submitAgentInput<TAttachment>(
  input: AgentInputSubmitActionInput<TAttachment>,
): Promise<AgentInputSubmitResult> {
  const trimmedMessage = input.message.trim();
  const attachments = input.attachments;
  const shouldClearOnSubmit =
    input.submitBehavior !== "preserve-and-lock" && input.preserveInput !== true;

  if (
    !trimmedMessage &&
    attachments.length === 0 &&
    !input.hasExternalContent &&
    !input.allowEmptySubmit
  ) {
    return "noop";
  }

  if (!input.canSubmit) {
    return "noop";
  }

  const shouldQueue = input.isAgentRunning && !input.forceSend;

  // Retain local attachment files before clearing the draft so scheduled GC cannot
  // delete them while delivery is in flight (especially queued sends that add no
  // timeline row) or before a failed send restores them to the composer.
  const releaseAttachments = retainSubmittedAttachments(attachments);

  try {
    // Clear immediately so the submitted timeline row and composer state stay in sync.
    if (shouldClearOnSubmit) {
      input.setUserInput("");
      input.setAttachments([]);
    }
    const submittedRevision = shouldClearOnSubmit ? input.getDraftRevision() : null;
    input.setSendError(null);
    input.setIsProcessing(true);

    try {
      const deliver = shouldQueue ? input.queueMessage : input.submitMessage;
      await deliver({ message: trimmedMessage, attachments });
      if (shouldClearDraftAfterSend(input, shouldClearOnSubmit, submittedRevision)) {
        input.clearDraft("sent");
      }
      input.setIsProcessing(false);
      return shouldQueue ? "queued" : "submitted";
    } catch (error) {
      input.onSubmitError?.(error);
      if (shouldClearOnSubmit && input.getDraftRevision() === submittedRevision) {
        input.setUserInput(trimmedMessage);
        input.setAttachments(attachments);
      }
      input.setSendError(
        error instanceof Error
          ? error.message
          : (input.failedToSendMessage ?? i18n.t("composer.errors.failedToSend")),
      );
      input.setIsProcessing(false);
      return "failed";
    }
  } finally {
    releaseAttachments();
  }
}

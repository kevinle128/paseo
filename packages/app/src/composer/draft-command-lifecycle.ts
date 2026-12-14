import { canApplyDraftCommandResult } from "@/plugins/client-slash-commands/model";

export interface DraftCommandOwner {
  mounted: boolean;
  draftKey: string;
  revision: number;
  agentCreated: boolean;
}

/**
 * What happens to a draft command after its callback ran: the result check, the delivery and the
 * way back when delivery fails. One awaited promise, so a composer can keep ignoring submits until
 * all of it is over. A result is applied, and the input restored, only while the composer and
 * draft revision that started the command still own them.
 */
export async function finishDraftCommand<Result>(input: {
  settled: Promise<Result | undefined>;
  failed(): boolean;
  started: { draftKey: string; revision: number };
  /** The input exactly as it was when the command was submitted. */
  typedInput: string;
  current(): DraftCommandOwner;
  /** Lets React commit what the command wrote to the draft. */
  settleRender(): Promise<void>;
  clearInput(): void;
  deliver(result: NonNullable<Result>): Promise<void>;
  clearDraft(): void;
  restoreInput(text: string): void;
  onDeliveryError(error: unknown): void;
  onDropped(): void;
}): Promise<void> {
  const result = await input.settled;
  if (input.failed()) return;
  await input.settleRender();
  const before = input.current();
  if (
    !canApplyDraftCommandResult({
      mounted: before.mounted,
      startedDraftKey: input.started.draftKey,
      currentDraftKey: before.draftKey,
      startedRevision: input.started.revision,
      currentRevision: before.revision,
      agentCreated: before.agentCreated,
    })
  ) {
    input.onDropped();
    return;
  }
  input.clearInput();
  if (!result) return;
  const message: NonNullable<Result> = result;
  const sentRevision = input.current().revision;
  const owns = (state: DraftCommandOwner) =>
    state.mounted && state.draftKey === input.started.draftKey && state.revision === sentRevision;
  try {
    await input.deliver(message);
    // Cleared after delivery, as a typed message is: clearing the draft also drops the metadata
    // the agent is created with.
    if (owns(input.current())) input.clearDraft();
  } catch (error) {
    input.onDeliveryError(error);
    if (owns(input.current())) input.restoreInput(input.typedInput);
  }
}

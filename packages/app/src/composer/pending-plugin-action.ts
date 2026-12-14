export type PendingSubmitOutcome = "sent" | "ignored";

/**
 * What a composer is waiting for before it may send, and what happens to a submit meanwhile.
 *
 * - An action (`trackAction`) is something a plugin does to the composer, such as linking a pane.
 *   A submit during any pending action waits for all of them and then sends with the composer as
 *   the actions left it.
 * - A command (`trackCommand`) is a plugin command that decides what is sent. The tracked work
 *   covers the whole command, result delivery included. A submit during it is ignored: the
 *   command's own result is the message.
 *
 * Neither rejects: the owner reports the failure and the store only tracks when the work is over.
 */
async function settled(work: Promise<unknown>): Promise<void> {
  try {
    await work;
  } catch {
    // The owner reports the failure; here only the end of the work matters.
  }
}

export class PendingPluginAction {
  private readonly actions = new Set<Promise<void>>();
  private readonly commands = new Set<Promise<void>>();
  private waiting = false;

  trackAction(action: Promise<unknown>): void {
    this.track(this.actions, action);
  }

  trackCommand(command: Promise<unknown>): void {
    this.track(this.commands, command);
  }

  private track(slot: Set<Promise<void>>, work: Promise<unknown>): void {
    const holder: { promise?: Promise<void> } = {};
    holder.promise = (async () => {
      await settled(work);
      if (holder.promise) slot.delete(holder.promise);
    })();
    slot.add(holder.promise);
  }

  isCommandPending(): boolean {
    return this.commands.size > 0;
  }

  /** False while a command or an earlier waiting submit makes a new submit pointless. */
  canAccept(): boolean {
    return this.commands.size === 0 && !this.waiting;
  }

  /** True when a submit made now would wait for an action, so the composer can show it is busy. */
  willWait(): boolean {
    return this.actions.size > 0 && !this.waiting && this.commands.size === 0;
  }

  /**
   * Runs `send` now, or after every pending action. The submit is ignored while a command or an
   * earlier waiting submit is pending, and dropped when `owns` says the composer no longer owns
   * it once the wait is over.
   */
  async submit(
    send: () => void | Promise<void>,
    owns: () => boolean = () => true,
  ): Promise<PendingSubmitOutcome> {
    if (this.commands.size > 0 || this.waiting) return "ignored";
    if (this.actions.size === 0) {
      await send();
      return "sent";
    }
    this.waiting = true;
    try {
      // An action started while waiting is waited for too.
      while (this.actions.size > 0) await Promise.all(this.actions);
    } finally {
      this.waiting = false;
    }
    if (!owns()) return "ignored";
    await send();
    return "sent";
  }
}

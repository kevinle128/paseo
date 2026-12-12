/**
 * The error an aborted signal stands for. React Native's AbortSignal has no throwIfAborted() and
 * may carry no reason, so callers check `signal.aborted` and throw this.
 */
export function abortReason(signal: AbortSignal): unknown {
  if (signal.reason !== undefined) return signal.reason;
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

/** `signal.throwIfAborted()` for signals that lack it. */
export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw abortReason(signal);
}

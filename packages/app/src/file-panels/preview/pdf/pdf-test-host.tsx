// What the PDF browser tests mount a viewer in: the providers the panel reads and a real file
// handle over an in-memory session.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PortalProvider } from "@gorhom/portal";
import { type ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { expect, vi } from "vitest";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { createPaneFocusContextValue, PaneFocusProvider } from "@/panels/pane-context";
import type { RecordedRequests } from "../../../../test-stubs/browser-request-recording";
import { FileHandle } from "../../file/handle";
import type { InMemoryFileSession } from "../../file/testing";

declare module "vitest/browser" {
  interface BrowserCommands {
    startRequestRecording(origin: string): Promise<void>;
    stopRequestRecording(): Promise<RecordedRequests>;
    blockRequests(fragment: string): Promise<void>;
    unblockRequests(): Promise<void>;
  }
}

const paneFocus = createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: true });

export function newQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { retry: false } } });
}

export function PdfTestHost({ client, children }: { client: QueryClient; children: ReactNode }) {
  return (
    <QueryClientProvider client={client}>
      <I18nextProvider i18n={i18n}>
        <CoreRegistriesProvider>
          <PortalProvider>
            <PaneFocusProvider value={paneFocus}>{children}</PaneFocusProvider>
          </PortalProvider>
        </CoreRegistriesProvider>
      </I18nextProvider>
    </QueryClientProvider>
  );
}

/** An observing handle on a file of the session, ready once its stat is known. */
export async function openHandle(session: InMemoryFileSession, name: string): Promise<FileHandle> {
  const handle = new FileHandle(session, { cwd: "/repo", path: name }, `/repo/${name}`);
  handle.setObserving(true);
  await vi.waitFor(() => expect(handle.getSnapshot().status).toBe("ready"));
  return handle;
}

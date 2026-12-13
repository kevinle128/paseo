import type { BrowserContext, CDPSession, Page } from "playwright";

// A browser command that moves the test page to another time zone. Playwright fixes a time zone
// when it makes a context, so a test that needs one zone for a single case changes it through the
// protocol, and changes it back when the case ends.

const sessions = new WeakMap<Page, CDPSession>();

export const timezoneCommands = {
  /** Sets the page's time zone to an IANA name; an empty name restores the browser's own zone. */
  async setTimezone(
    { context, page }: { context: BrowserContext; page: Page },
    timezoneId: string,
  ): Promise<void> {
    let session = sessions.get(page);
    if (!session) {
      session = await context.newCDPSession(page);
      sessions.set(page, session);
    }
    await session.send("Emulation.setTimezoneOverride", { timezoneId });
  },
};

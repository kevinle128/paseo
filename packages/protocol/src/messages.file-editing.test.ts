import { describe, expect, test } from "vitest";
import {
  FileReadRangeRequestSchema,
  FileReadRangeResponseSchema,
  FileSubscribeRequestSchema,
  FileSubscribeResponseSchema,
  FileUnsubscribeRequestSchema,
  FileUpdateSchema,
  FileWriteRequestSchema,
  FileWriteResponseSchema,
  ServerInfoStatusPayloadSchema,
} from "./messages.js";

describe("workspace file editing messages", () => {
  test("keeps the capability optional for older server info payloads", () => {
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-1",
        features: {},
      }).features?.workspaceFileEditing,
    ).toBeUndefined();
  });

  test("parses subscribe, unsubscribe, and version update messages", () => {
    expect(
      FileSubscribeRequestSchema.parse({
        type: "fs.file.subscribe.request",
        cwd: "/workspace",
        path: "file.ts",
        subscriptionId: "subscription-1",
        requestId: "request-1",
      }).subscriptionId,
    ).toBe("subscription-1");
    expect(
      FileSubscribeResponseSchema.parse({
        type: "fs.file.subscribe.response",
        payload: {
          subscriptionId: "subscription-1",
          initial: {
            status: "ready",
            cwd: "/workspace",
            path: "file.ts",
            size: 12,
            modifiedAt: "2026-07-18T00:00:00.000Z",
          },
          requestId: "request-1",
        },
      }).payload.initial.status,
    ).toBe("ready");
    expect(
      FileUnsubscribeRequestSchema.parse({
        type: "fs.file.unsubscribe.request",
        subscriptionId: "subscription-1",
        requestId: "request-2",
      }).subscriptionId,
    ).toBe("subscription-1");
    expect(
      FileUpdateSchema.parse({
        type: "fs.file.update",
        payload: {
          subscriptionId: "subscription-1",
          version: { status: "missing", cwd: "/workspace", path: "file.ts" },
        },
      }).payload.version.status,
    ).toBe("missing");
  });

  test("parses optimistic write requests and conflict responses", () => {
    expect(
      FileWriteRequestSchema.parse({
        type: "fs.file.write.request",
        cwd: "/workspace",
        path: "file.ts",
        content: "const value = 1;\n",
        expectedModifiedAt: "2026-07-18T00:00:00.000Z",
        requestId: "request-1",
      }).content,
    ).toBe("const value = 1;\n");
    expect(
      FileWriteResponseSchema.parse({
        type: "fs.file.write.response",
        payload: {
          result: {
            status: "conflict",
            version: {
              status: "ready",
              cwd: "/workspace",
              path: "file.ts",
              size: 20,
              modifiedAt: "2026-07-18T00:00:01.000Z",
            },
          },
          requestId: "request-1",
        },
      }).payload.result.status,
    ).toBe("conflict");
  });

  test("parses range requests and responses, with the capability optional", () => {
    expect(
      FileReadRangeRequestSchema.parse({
        type: "fs.file.read_range.request",
        cwd: "/workspace",
        path: "big.log",
        offset: 1024,
        length: 4096,
        requestId: "request-1",
      }).expectedRevision,
    ).toBeUndefined();
    expect(
      FileReadRangeRequestSchema.parse({
        type: "fs.file.read_range.request",
        cwd: "/workspace",
        path: "big.log",
        offset: 0,
        length: 1,
        expectedRevision: "1:2:3:4",
        requestId: "request-2",
      }).expectedRevision,
    ).toBe("1:2:3:4");
    expect(
      FileReadRangeResponseSchema.parse({
        type: "fs.file.read_range.response",
        payload: {
          requestId: "request-1",
          size: 9000,
          modifiedAt: "2026-12-12T00:00:00.000Z",
          revision: "1:2:3:4",
          error: null,
        },
      }).payload.error,
    ).toBeNull();
    // A code this app does not know still parses, so a later daemon can add codes.
    expect(
      FileReadRangeResponseSchema.parse({
        type: "fs.file.read_range.response",
        payload: { requestId: "request-1", error: { code: "a_later_code" } },
      }).payload.error?.code,
    ).toBe("a_later_code");
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-1",
        features: { fileReadRange: true },
      }).features?.fileReadRange,
    ).toBe(true);
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "server-1",
        features: {},
      }).features?.fileReadRange,
    ).toBeUndefined();
  });
});

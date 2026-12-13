import {
  FileRangeError,
  FileTooLargeError,
  type DaemonClient,
  type FileReadResult,
} from "@getpaseo/client/internal/daemon-client";
import {
  PluginFileConflictError,
  PluginFileDeletedError,
  PluginFileTooLargeError,
} from "@getpaseo/plugin/client";
import type { FileVersion } from "@getpaseo/protocol/messages";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import {
  persistAttachmentFromBytes,
  releaseAttachmentPreviewUrl,
  resolveAttachmentPreviewUrl,
} from "@/attachments/service";
import { createPreviewAttachmentId, getFileNameFromPath } from "@/attachments/utils";
import type { FileKind, FileObservation, FileSession } from "./handle";

export interface DaemonFileFeatures {
  // COMPAT(workspaceFileEditing): added in v0.2.0, remove after 2027-01-18 once daemon floor >= v0.2.0.
  workspaceFileEditing: boolean;
  // COMPAT(fileByteWrites): added in v0.13.0, remove gate after 2027-04-20.
  fileByteWrites: boolean;
  // COMPAT(fileReadRange): added in v0.21.0, remove gate after 2027-06-12.
  fileReadRange: boolean;
}

/** A file session over a daemon connection. */
export function createDaemonFileSession(
  client: DaemonClient,
  features: DaemonFileFeatures,
): FileSession {
  return {
    async observe(target, onObservation) {
      if (!features.workspaceFileEditing) {
        // COMPAT(workspaceFileEditing): the host cannot observe files; its read is the stat.
        return {
          initial: statFromRead(await client.statFile(target.cwd, target.path)),
          unsubscribe() {},
        };
      }
      let kind: { kind: FileKind; mimeType: string } | null = null;
      const classify = (version: FileVersion): FileObservation => {
        if (version.status !== "ready") return version;
        if (version.kind && version.mimeType) {
          kind = { kind: version.kind, mimeType: version.mimeType };
        }
        // COMPAT(fileVersionKind): added in v0.13.0, remove after 2027-04-20. Older daemons
        // classify a file only when reading it; the first read's kind stands for later versions.
        if (!kind) return { ...version, status: "error", error: "The file has no kind." };
        return { ...version, ...kind };
      };
      const subscription = await client.subscribeFile(target, (version) =>
        onObservation(classify(version)),
      );
      const initial = subscription.initial;
      if (initial.status === "ready" && !initial.kind) {
        // COMPAT(fileVersionKind): see above.
        const read = statFromRead(await client.statFile(target.cwd, target.path));
        kind = { kind: read.kind, mimeType: read.mimeType };
      }
      return {
        initial: classify(initial),
        unsubscribe() {
          void subscription.unsubscribe();
        },
      };
    },
    async read(target, { maxBytes, signal, defaultTimeout } = {}) {
      const cap = maxBytes === Infinity ? undefined : maxBytes;
      // A read with a cap, or with the cap lifted, has no request time limit: the cap bounds
      // memory, the caller's signal ends the read, and a disconnect still rejects. A read without
      // `maxBytes`, and the handle's own deletion check, keep the default limit.
      const timeout = maxBytes !== undefined && !defaultTimeout ? 0 : undefined;
      try {
        return await client.readFile(target.cwd, target.path, undefined, cap, timeout, signal);
      } catch (error) {
        if (error instanceof FileTooLargeError && cap !== undefined) {
          throw new PluginFileTooLargeError(error.size, cap);
        }
        throw error;
      }
    },
    async readRange({ target, offset, length, expectedRevision, signal }) {
      if (!features.fileReadRange) throw new Error("Update the host to read large files.");
      try {
        return await client.readFileRange({
          cwd: target.cwd,
          path: target.path,
          offset,
          length,
          expectedRevision,
          signal,
        });
      } catch (error) {
        if (error instanceof FileRangeError && error.code === "file_changed") {
          throw new PluginFileConflictError();
        }
        if (error instanceof FileRangeError && error.code === "not_found") {
          throw new PluginFileDeletedError();
        }
        throw error;
      }
    },
    async write({ target, content, ...expected }) {
      if (!features.workspaceFileEditing) throw new Error("Update the host to edit files.");
      if (typeof content === "string") {
        return client.writeFile({ ...target, content, ...expected });
      }
      if (!features.fileByteWrites) throw new Error("Update the host to write binary files.");
      return client.writeFile({
        ...target,
        content: bytesToBase64(content),
        contentEncoding: "base64",
        ...expected,
      });
    },
    async createUrl({ target, bytes, mimeType }) {
      const attachment = await persistAttachmentFromBytes({
        id: createPreviewAttachmentId({
          mimeType,
          path: `${target.cwd}/${target.path}`,
          contentLength: bytes.byteLength,
          contentKey: String(Date.now()),
        }),
        bytes,
        mimeType,
        fileName: getFileNameFromPath(target.path),
      });
      const releaseRetention = retainAttachmentForGarbageCollection(attachment.id);
      let url: string;
      try {
        url = await resolveAttachmentPreviewUrl(attachment);
      } catch (error) {
        releaseRetention();
        throw error;
      }
      return {
        url,
        release() {
          releaseRetention();
          void releaseAttachmentPreviewUrl({ attachment, url });
        },
      };
    },
  };
}

function statFromRead(file: FileReadResult): Extract<FileObservation, { status: "ready" }> {
  return {
    status: "ready",
    size: file.size,
    modifiedAt: file.modifiedAt,
    revision: file.revision,
    kind: file.kind,
    mimeType: file.mime,
  };
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

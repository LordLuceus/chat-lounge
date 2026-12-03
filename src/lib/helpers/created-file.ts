import type { UIDataTypes, UIMessagePart, UITools } from "ai";

/** A file the `createFile` tool wrote, as read back from a message part. */
export interface CreatedFile {
  filename: string;
  content: string;
  /** `writing` while the model is still streaming the content. */
  status: "writing" | "ready";
}

export const CREATE_FILE_PART_TYPE = "tool-createFile";

const DEFAULT_FILENAME = "file.txt";
const MAX_FILENAME_LENGTH = 100;

/** Media types for the text formats the model is likely to write. */
const MEDIA_TYPES: Record<string, string> = {
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  tsv: "text/tab-separated-values",
  json: "application/json",
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  xml: "application/xml",
  svg: "image/svg+xml",
  yaml: "application/yaml",
  yml: "application/yaml",
  js: "text/javascript",
  mjs: "text/javascript"
};

/**
 * Turns a model-supplied name into one that is safe to save under: no
 * directories, no characters a filesystem rejects, a bounded length, and
 * always an extension so the saved file opens in something sensible.
 */
export function sanitizeFilename(name: unknown): string {
  if (typeof name !== "string") return DEFAULT_FILENAME;

  const base = (name.split(/[/\\]/).pop() ?? "")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "_")
    .trim()
    .replace(/^\.+/, "")
    .replace(/[. ]+$/, "");
  if (!base) return DEFAULT_FILENAME;

  const dot = base.lastIndexOf(".");
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const extension = dot > 0 ? base.slice(dot) : ".txt";

  return stem.slice(0, Math.max(1, MAX_FILENAME_LENGTH - extension.length)) + extension;
}

/** The media type to save a file under, judged by its extension. */
export function getFileMediaType(filename: string): string {
  const extension = filename.slice(filename.lastIndexOf(".") + 1).toLowerCase();
  return MEDIA_TYPES[extension] ?? "text/plain";
}

/**
 * Returns the file a `createFile` tool part holds, or null if the part is
 * something else, the call failed, or no content has streamed in yet. The
 * file lives in the tool's input, so it is available (partially) while the
 * model is still writing it.
 */
export function getCreatedFile(part: UIMessagePart<UIDataTypes, UITools>): CreatedFile | null {
  if (part.type !== CREATE_FILE_PART_TYPE) return null;

  const { state, input, output } = part as {
    state?: string;
    input?: { filename?: unknown; content?: unknown };
    output?: { success?: boolean };
  };
  if (state === "output-error" || (state === "output-available" && !output?.success)) return null;
  if (typeof input?.content !== "string" || !input.content) return null;

  return {
    filename: sanitizeFilename(input.filename),
    content: input.content,
    status: state === "input-available" || state === "output-available" ? "ready" : "writing"
  };
}

/** True while a `createFile` call has started but has no content to show yet. */
export function isCreatingFile(part: UIMessagePart<UIDataTypes, UITools>): boolean {
  if (part.type !== CREATE_FILE_PART_TYPE) return false;
  const { state } = part as { state?: string };
  return state === "input-streaming" && !getCreatedFile(part);
}

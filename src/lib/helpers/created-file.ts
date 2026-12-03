import type { UIDataTypes, UIMessagePart, UITools } from "ai";

/**
 * A file the `createFile` tool wrote, or the new version of one the
 * `editFile` tool changed, as read back from a message part.
 */
export interface CreatedFile {
  filename: string;
  content: string;
  /** `writing` while the model is still streaming the content. */
  status: "writing" | "ready";
  /** True when this is an edited version of an earlier file. */
  edited: boolean;
}

/** One replacement the `editFile` tool makes. */
export interface FileEdit {
  oldText: string;
  newText: string;
}

export type FileEditResult =
  | { success: true; content: string }
  | { success: false; message: string };

export const CREATE_FILE_PART_TYPE = "tool-createFile";
export const EDIT_FILE_PART_TYPE = "tool-editFile";

/** True for the parts of the tools that produce a file. */
export function isFilePartType(type: string): boolean {
  return type === CREATE_FILE_PART_TYPE || type === EDIT_FILE_PART_TYPE;
}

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
 * Applies the edits in order. Each `oldText` must match exactly one place in
 * the file as it stands when its turn comes; otherwise nothing is changed
 * and the message says which edit failed and why, for the model to correct.
 */
export function applyFileEdits(content: string, edits: FileEdit[]): FileEditResult {
  let current = content;

  for (const [index, { oldText, newText }] of edits.entries()) {
    const label = edits.length > 1 ? `Edit ${index + 1}: oldText` : "oldText";
    if (!oldText) return { success: false, message: `${label} is empty.` };

    const start = current.indexOf(oldText);
    if (start === -1) {
      return {
        success: false,
        message: `${label} was not found in the file. It must match the file's current text exactly, including whitespace and line breaks. No changes were made.`
      };
    }
    if (current.indexOf(oldText, start + 1) !== -1) {
      const count = current.split(oldText).length - 1;
      return {
        success: false,
        message: `${label} matches ${count} places in the file. Include more of the surrounding text so it matches only one. No changes were made.`
      };
    }

    current = current.slice(0, start) + newText + current.slice(start + oldText.length);
  }

  if (!current) {
    return {
      success: false,
      message: "The edits would leave the file empty. No changes were made."
    };
  }
  return { success: true, content: current };
}

/**
 * Returns the file a `createFile` or `editFile` tool part holds, or null if
 * the part is something else, the call failed, or there is no content yet.
 * A created file lives in the tool's input, so it is available (partially)
 * while the model is still writing it; an edited file is the tool's output.
 */
export function getCreatedFile(part: UIMessagePart<UIDataTypes, UITools>): CreatedFile | null {
  if (part.type === EDIT_FILE_PART_TYPE) {
    const { state, output } = part as {
      state?: string;
      output?: { success?: boolean; filename?: unknown; content?: unknown };
    };
    if (state !== "output-available" || !output?.success) return null;
    if (typeof output.content !== "string" || !output.content) return null;

    return {
      filename: sanitizeFilename(output.filename),
      content: output.content,
      status: "ready",
      edited: true
    };
  }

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
    status: state === "input-available" || state === "output-available" ? "ready" : "writing",
    edited: false
  };
}

/**
 * The latest content of every file in a conversation, keyed by filename.
 * Later versions replace earlier ones, so this is what an edit applies to.
 */
export function collectFiles(
  messages: Array<{ parts?: Array<UIMessagePart<UIDataTypes, UITools>> }>
): Map<string, string> {
  const files = new Map<string, string>();
  for (const message of messages) {
    for (const part of message.parts ?? []) {
      const file = getCreatedFile(part);
      if (file?.status === "ready") files.set(file.filename, file.content);
    }
  }
  return files;
}

/** True while a `createFile` call has started but has no content to show yet. */
export function isCreatingFile(part: UIMessagePart<UIDataTypes, UITools>): boolean {
  if (part.type !== CREATE_FILE_PART_TYPE) return false;
  const { state } = part as { state?: string };
  return state === "input-streaming" && !getCreatedFile(part);
}

/** True while an `editFile` call is being written or applied. */
export function isEditingFile(part: UIMessagePart<UIDataTypes, UITools>): boolean {
  if (part.type !== EDIT_FILE_PART_TYPE) return false;
  const { state } = part as { state?: string };
  return state === "input-streaming" || state === "input-available";
}

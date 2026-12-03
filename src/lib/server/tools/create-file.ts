import { applyFileEdits, sanitizeFilename } from "$lib/helpers/created-file";
import { tool } from "ai";
import { z } from "zod";

export type CreateFileOutput = { success: true; filename: string; size: number };

export type EditFileOutput =
  | { success: true; filename: string; content: string; replacements: number }
  | { success: false; message: string };

const byteLength = (text: string) => new TextEncoder().encode(text).length;

/**
 * Tools that let the model hand the user text files to download.
 *
 * Nothing is uploaded or kept on the server. A created file is the
 * `createFile` call's input and an edited one is the `editFile` call's
 * output, both stored with the message like any other tool call, and the UI
 * reads them from there.
 *
 * `files` holds the latest content of each file in the conversation
 * (`collectFiles`), which is what `editFile` changes. Both tools write their
 * result back to it, so several calls in one response build on each other.
 */
export function createFileTools(files: Map<string, string> = new Map()) {
  const createFile = tool({
    description:
      "Create a text file the user can download, such as a Markdown document, CSV, JSON, HTML page or source file. The file is shown to the user with a download button.",
    inputSchema: z.object({
      filename: z
        .string()
        .min(1)
        .describe(
          "The file's name with its extension and no directories, e.g. 'project-spec.md' or 'contacts.csv'."
        ),
      content: z.string().min(1).describe("The complete text content of the file.")
    }),
    execute: async ({ filename, content }): Promise<CreateFileOutput> => {
      const name = sanitizeFilename(filename);
      files.set(name, content);
      return { success: true, filename: name, size: byteLength(content) };
    }
  });

  const editFile = tool({
    description:
      "Change a file created earlier in this conversation by replacing exact pieces of its text. The updated file is shown to the user with a download button.",
    inputSchema: z.object({
      filename: z.string().min(1).describe("The name of the file to edit, as it was created."),
      edits: z
        .array(
          z.object({
            oldText: z
              .string()
              .min(1)
              .describe(
                "Text to replace. It must match the file's current text exactly and occur only once."
              ),
            newText: z.string().describe("The replacement text; empty to delete oldText.")
          })
        )
        .min(1)
        .describe("Replacements, applied in order. Either all are applied or none.")
    }),
    execute: async ({ filename, edits }): Promise<EditFileOutput> => {
      const name = sanitizeFilename(filename);
      const current = files.get(name);
      if (current === undefined) {
        const known = [...files.keys()];
        return {
          success: false,
          message:
            `There is no file named "${name}" in this conversation. ` +
            (known.length > 0
              ? `The files are: ${known.join(", ")}.`
              : "Create it with createFile first.")
        };
      }

      const result = applyFileEdits(current, edits);
      if (!result.success) return result;

      files.set(name, result.content);
      return {
        success: true,
        filename: name,
        content: result.content,
        replacements: edits.length
      };
    },
    // The full content is for the UI; the model made the edits and only
    // needs to know they were applied.
    toModelOutput: ({ output }) => ({
      type: "json",
      value: output.success
        ? {
            success: true,
            filename: output.filename,
            replacements: output.replacements,
            size: byteLength(output.content)
          }
        : output
    })
  });

  return { createFile, editFile };
}

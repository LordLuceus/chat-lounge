import { sanitizeFilename } from "$lib/helpers/created-file";
import { tool } from "ai";
import { z } from "zod";

export type CreateFileOutput = { success: true; filename: string; size: number };

/**
 * Lets the model hand the user a text file to download. The file is the
 * tool's input: it is stored with the message like any other tool call, and
 * the UI reads it from there, so there is nothing to upload or keep here.
 */
export const createFile = tool({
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
  execute: async ({ filename, content }): Promise<CreateFileOutput> => ({
    success: true,
    filename: sanitizeFilename(filename),
    size: new TextEncoder().encode(content).length
  })
});

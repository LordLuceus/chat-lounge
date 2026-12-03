<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import { getFileMediaType, type CreatedFile } from "$lib/helpers";
  import { Download, FileText } from "@lucide/svelte";

  interface Props {
    file: CreatedFile;
  }

  const { file }: Props = $props();

  const writing = $derived(file.status === "writing");

  const size = $derived.by(() => {
    const bytes = new TextEncoder().encode(file.content).length;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  });

  // The content is already in the page, so the download is a local Blob
  // rather than a round trip to the server.
  function download() {
    const blob = new Blob([file.content], {
      type: `${getFileMediaType(file.filename)};charset=utf-8`
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }
</script>

<div
  role="group"
  aria-label="File: {file.filename}"
  class="my-2 block w-full max-w-2xl rounded-lg border border-border bg-muted/30 p-3"
>
  <p class="flex items-center gap-2">
    <FileText aria-hidden="true" class="size-4 shrink-0" />
    <strong class="break-all">{file.filename}</strong>
    {#if writing}
      <span class="animate-pulse text-sm opacity-80" role="status">Writing…</span>
    {:else}
      <span class="text-sm opacity-80">{size}{file.edited ? ", updated" : ""}</span>
    {/if}
  </p>

  <details class="mt-2">
    <summary class="cursor-pointer select-none text-sm opacity-80 hover:opacity-100">
      Preview
    </summary>
    <pre
      class="mt-2 max-h-96 overflow-auto whitespace-pre-wrap break-words rounded bg-background p-2 text-sm">{file.content}</pre>
  </details>

  {#if !writing}
    <div class="mt-2">
      <Button variant="outline" size="sm" onclick={download}>
        <Download aria-hidden="true" />
        Download {file.filename}
      </Button>
    </div>
  {/if}
</div>

import type { MermaidConfig } from "mermaid";

// Mermaid stores initialization options globally. Serialize each configuration
// and render together so an export cannot change a live preview's theme.
let renderQueue: Promise<void> = Promise.resolve();
let mermaidModule: Promise<typeof import("mermaid")> | undefined;

export function renderMermaidDiagram(id: string, source: string, config: MermaidConfig) {
  const result = renderQueue.then(async () => {
    mermaidModule ??= import("../tauri-compat/mermaid-runtime").then(() => import("mermaid"));
    const { default: mermaid } = await mermaidModule;
    mermaid.initialize({ startOnLoad: false, ...config });
    return mermaid.render(id, source);
  });
  renderQueue = result.then(() => {}, () => {});
  return result;
}

import { invoke } from "@tauri-apps/api/core";
import { highlightCodeBlockToHtml } from "../editor/extensions/code-highlighter";
import { fetchTransclusionSectionContent } from "../editor/extensions/wiki-link";
import { renderMarkdownDocumentToHtml } from "../editor/markdown-ast-renderer";
import { quillaPluginRegistry } from "../editor/plugin-system";
import { themeLoader } from "../themes/theme-loader";
import { getPreferences } from "./preferences";
import { showToast } from "./save-dialog";
import { buildThemeStudioExportVariablesCss } from "./theme-studio";
import {
  copyForWeChatOrZhihu,
  exportWordDocument,
  openPdfExportModal,
  openSharePosterModal,
} from "./publisher-export";

export type ExportFormat = "wechat" | "word" | "poster" | "pdf" | "html";

interface ExportSnapshot {
  text: string;
  path: string | null;
  title: string;
  words: number;
}

export async function publishDocument(format: ExportFormat, snapshot: ExportSnapshot) {
  const { text, path, title, words } = snapshot;
  const bodyHtml = await renderBody(text, path);
  switch (format) {
    case "wechat": return copyForWeChatOrZhihu(bodyHtml, title);
    case "word": return exportWordDocument(bodyHtml, title);
    case "poster": return openSharePosterModal({ bodyHtml, title, wordCount: words, charCount: text.length });
    case "pdf": return printDocument(title, bodyHtml, words);
    case "html": return exportHtml(title, bodyHtml);
  }
}

async function renderBody(md: string, effectiveDocPath: string | null) {
  const inlineImages = getPreferences().inlineExportImages !== false;
  const resolveImgSrc = async (rawSrc: string): Promise<string> => {
    if (
      !inlineImages ||
      rawSrc.startsWith("http://") ||
      rawSrc.startsWith("https://") ||
      rawSrc.startsWith("data:")
    ) {
      return rawSrc;
    }
    try {
      return await invoke<string>("read_image_base64", {
        docPath: effectiveDocPath,
        relPath: rawSrc,
      });
    } catch {
      return rawSrc;
    }
  };

  const showLineNumbers = getPreferences().showCodeLineNumbers;
  const isDarkTheme = document.body.classList.contains("theme-night");

  return renderMarkdownDocumentToHtml(md, {
    fullMarkdown: md,
    showLineNumbers,
    isDarkTheme,
    resolveImageSrc: resolveImgSrc,
    highlightCodeBlockToHtml,
    fetchTransclusionContent: fetchTransclusionSectionContent,
  });
}

function printDocument(title: string, rawBodyHtml: string, words: number) {
  const bodyHtml = quillaPluginRegistry.runExportHtmlTransformers(rawBodyHtml, "pdf");
  const themeMeta = themeLoader.getThemeMeta();

  openPdfExportModal({
    title,
    bodyHtml,
    wordCount: words,
    themeCss: themeMeta.css,
    isDark: themeMeta.isDark,
    onSystemPrintFallback: (compiledBodyHtml, pageCss) => {
      let printStyle = document.getElementById("quilla-print-page-style") as HTMLStyleElement | null;
      if (!printStyle) {
        printStyle = document.createElement("style");
        printStyle.id = "quilla-print-page-style";
        document.head.appendChild(printStyle);
      }
      printStyle.textContent = pageCss;

      let printMount = document.getElementById("quilla-print-mount");
      if (!printMount) {
        printMount = document.createElement("div");
        printMount.id = "quilla-print-mount";
        document.body.appendChild(printMount);
      }
      printMount.innerHTML = compiledBodyHtml;

      const cleanup = () => {
        if (printMount) printMount.innerHTML = "";
        window.removeEventListener("afterprint", cleanup);
      };
      window.addEventListener("afterprint", cleanup);

      setTimeout(() => {
        window.print();
      }, 60);
    },
  });
}

async function exportHtml(title: string, bodyHtml: string) {
  const themeMeta = themeLoader.getThemeMeta();
  const themeCss = themeMeta.css;
  const studioCss = buildThemeStudioExportVariablesCss();
  const isNight = themeMeta.isDark;
  const bodyClass = isNight ? `theme-${themeMeta.id} theme-night` : `theme-${themeMeta.id}`;


  const fullHtml = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>${title.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")}</title>
<style>
  ${themeCss}
  ${studioCss}
  body { max-width: 860px; margin: 40px auto; padding: 0 24px; line-height: var(--editor-line-height, 1.75); background-color: var(--surface-canvas, #ffffff); color: var(--text-color, #24292f); font-family: var(--font-sans, sans-serif); }
  table.md-table { border-collapse: collapse; width: 100%; max-width: 100%; table-layout: fixed; margin: 1.2rem 0; }
  table.md-table th, table.md-table td { border: 1px solid var(--border-color, #dfe2e5); padding: 8px 12px; min-width: 0 !important; word-break: break-word; overflow-wrap: anywhere; vertical-align: top; }
  table.md-table.md-table-dense th, table.md-table.md-table-dense td { font-size: 12.5px; padding: 6px 8px; }
  table.md-table.md-table-ultra-dense th, table.md-table.md-table-ultra-dense td { font-size: 11.5px; padding: 4px 6px; }
  table.md-table th { background-color: var(--table-header-bg); font-weight: 600; border-bottom: 1px solid var(--border-strong); }
  table.md-table th code, table.md-table td code { white-space: pre-wrap; word-break: break-all; }
  .exported-code-card { margin: 1.2rem 0; border-radius: 8px; background: var(--code-bg); border: 1px solid var(--border-color); overflow: hidden; }
  .exported-code-header { display: flex; align-items: center; justify-content: space-between; padding: 6px 14px; background: var(--code-header-bg); border-bottom: 1px solid var(--border-color); font-family: -apple-system, BlinkMacSystemFont, Consolas, sans-serif; font-size: 12px; color: var(--control-text-color, #57606a); }
  .exported-code-dots { display: inline-flex; align-items: center; gap: 5px; margin-right: 8px; }
  .exported-code-dots i { display: inline-block; width: 9px; height: 9px; border-radius: 50%; }
  .exported-code-dots i.dot-red { background: #ff5f56; }
  .exported-code-dots i.dot-amber { background: #ffbd2e; }
  .exported-code-dots i.dot-green { background: #27c93f; }
  .exported-code-lang { font-weight: 700; letter-spacing: 0.05em; color: var(--primary-color); background: var(--action-soft); padding: 1px 7px; border-radius: 999px; font-size: 11px; }
  .exported-code-meta { margin-left: auto; font-size: 11px; opacity: 0.72; }
  pre { margin: 0; padding: 12px 16px; background: transparent; border: none; white-space: pre-wrap; word-break: break-word; overflow-wrap: anywhere; font-family: Consolas, "JetBrains Mono", monospace; font-size: 13px; line-height: 1.65; }
  pre > code { background: transparent !important; border: none !important; padding: 0 !important; font-size: inherit !important; }
  :not(pre) > code { font-family: Consolas, "JetBrains Mono", monospace; font-size: 87%; background-color: var(--code-inline-bg); padding: 2px 5px; border-radius: 4px; border: 1px solid var(--border-color, #dfe2e5); }
  .exported-code-line {
    position: relative;
    display: block;
    min-height: 1.65em;
    line-height: 1.65;
    white-space: pre-wrap !important;
    word-break: break-word !important;
    overflow-wrap: anywhere !important;
  }
  .exported-code-line[data-code-line] {
    padding-left: 44px !important;
  }
  .exported-code-line[data-code-line]::before {
    content: attr(data-code-line);
    position: absolute;
    left: 0;
    top: 0;
    bottom: 0;
    width: 30px;
    padding-right: 8px;
    margin: 0;
    text-align: right;
    color: var(--control-text-color, #8c959f);
    border-right: 1px solid var(--border-color, #d0d7de);
    opacity: 0.68;
    user-select: none;
    box-sizing: border-box;
  }
  .cm-syn-keyword { color: var(--syn-keyword); font-weight: 600; }
  .cm-syn-string { color: var(--syn-string); }
  .cm-syn-comment { color: var(--syn-comment); font-style: italic; }
  .cm-syn-number { color: var(--syn-number); }
  .cm-syn-type { color: var(--syn-type); }
  .cm-syn-function { color: var(--syn-function); }
  .cm-syn-attr { color: var(--syn-attr); }
  .cm-syn-operator { color: var(--syn-operator); }
  blockquote { border-left: 3.5px solid var(--quote-border-color); margin: 1rem 0; padding: 4px 16px; color: var(--text-secondary); background: var(--quote-bg); }
  .cm-callout-export { border: 1px solid var(--action-border); border-left: 4px solid var(--callout-note); border-radius: 6px; padding: 10px 16px; margin: 1rem 0; background: var(--callout-note-bg); }
  .cm-callout-export.cm-callout-tip { border-color: var(--action-border); border-left-color: var(--callout-tip); background: var(--callout-tip-bg); }
  .cm-callout-export.cm-callout-important { border-color: var(--action-border); border-left-color: var(--callout-important); background: var(--callout-important-bg); }
  .cm-callout-export.cm-callout-warning { border-color: var(--action-border); border-left-color: var(--callout-warning); background: var(--callout-warning-bg); }
  .cm-callout-export.cm-callout-caution { border-color: var(--action-border); border-left-color: var(--callout-caution); background: var(--callout-caution-bg); }
  .cm-callout-header-widget { font-weight: 700; margin-bottom: 4px; color: var(--callout-note); }
  .cm-callout-header-tip { color: var(--callout-tip); }
  .cm-callout-header-important { color: var(--callout-important); }
  .cm-callout-header-warning { color: var(--callout-warning); }
  .cm-callout-header-caution { color: var(--callout-caution); }
  .cm-wikilink, .cm-hashtag { color: var(--primary-color); background: var(--action-soft); padding: 1px 7px; border-radius: 10px; font-weight: 500; font-size: 0.92em; }
  li.task-list-item { list-style: none; }
  .md-mermaid-card { text-align: center; margin: 1.4rem 0; }
  .cm-footnote-def { margin: 6px 0; padding-left: 12px; border-left: 2px solid var(--border-color, #d0d7de); font-size: 0.92em; color: var(--control-text-color, #57606a); }
  .fn-backref { text-decoration: none; margin-left: 4px; color: var(--primary-color, #0969da); }
  s, del { text-decoration: line-through; opacity: 0.75; }
  .katex-mathml { display: none; }
</style>
</head>
<body id="write" class="${bodyClass}">
${bodyHtml}
</body>
</html>`;

  if ("__TAURI__" in window || "__TAURI_IPC__" in window || "__TAURI_INTERNALS__" in window) {
    const path = await invoke<string | null>("select_export_html_path", { defaultName: title + ".html" });
    if (!path) return;
    await invoke("save_file_content", { path, content: fullHtml });
    showToast("HTML 导出成功", "success");
    return;
  }
  const url = URL.createObjectURL(new Blob([fullHtml], { type: "text/html;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = title + ".html";
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

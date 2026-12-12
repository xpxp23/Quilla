function normalizeEol(text: string): string {
  return text.replace(/\r\n?|\n/g, "\n");
}

// CodeMirror uses LF internally, even when the on-disk file uses Windows CRLF.
export function documentTextMatches(editorText: string, savedText: string): boolean {
  return editorText === savedText || (savedText.includes("\r") && editorText === normalizeEol(savedText));
}

export function preserveDocumentEol(editorText: string, savedText: string): string {
  if (savedText.includes("\r\n") && !/[\r\n]/.test(savedText.replace(/\r\n/g, ""))) {
    return editorText.replace(/\n/g, "\r\n");
  }
  return editorText;
}

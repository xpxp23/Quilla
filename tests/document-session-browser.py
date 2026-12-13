"""App-entry regression tests with a deterministic Tauri IPC stub.

Start Vite first, install Python Playwright and Chromium, then run:
  QUILLA_TEST_URL=http://127.0.0.1:1420 python tests/document-session-browser.py
Optionally set CHROMIUM_EXECUTABLE to override Playwright's Chromium binary.
"""
import os
from playwright.sync_api import expect, sync_playwright

STUB = r"""
() => {
  // This fixture contains two different Linux files (Note.md and note.md).
  // Use the same path semantics when running the suite on Windows CI.
  Object.defineProperty(navigator, "userAgent", {
    value: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15", configurable: true,
  });
  window.fixture = {
    contents: {"/home/k/Note.md": "First\r\nFirst", "/home/k/note.md": "Second"},
    nextOpen: "", picker: null, writes: [], pending: [], spawns: [],
    events: {},
  };
  const f = window.fixture;
  window.__TAURI__ = {
    event: { listen: async (name, cb) => { f.events[name] = cb; return () => {}; } },
    invoke: async (command, args) => {
      switch (command) {
        case "is_blank_new_window": return false;
        case "select_workspace_folder": return "/home/k";
        case "select_open_file_path": return f.nextOpen;
        case "select_save_file_path": return new Promise(resolve => f.picker = resolve);
        case "get_cli_open_files": return f.cliFiles ?? [];
        case "check_is_directory": return false;
        case "read_file_content":
          if (f.cliFiles && args.path === f.cliFiles[0]) {
            await new Promise(resolve => f.releaseFirstRead = resolve);
          }
          return f.contents[args.path] ?? "";
        case "read_heading_section": return "source: " + args.path;
        case "get_runtime_platform_info": return {
          platform: "linux", arch: "x86_64", distro_name: "Kylin", logical_cores: 2,
        };
        case "save_file_content":
          f.writes.push(args);
          return new Promise((resolve, reject) => f.pending.push((failure) => {
            if (failure) reject(failure);
            else { f.contents[args.path] = args.content; resolve(); }
          }));
        case "create_new_window":
          f.spawns.push(args);
          throw new Error("test: window creation failed");
        case "search_workspace_content":
          return new Promise(resolve => f.search = resolve);
        default: return [];
      }
    },
  };
}
"""


def press(page, key):
    page.keyboard.press(key)


def open_file(page, path):
    page.evaluate("(path) => fixture.nextOpen = path", path)
    press(page, "Control+o")
    expect(page.locator(".doc-tab-item.active .doc-tab-title")).to_have_text(path.split("/")[-1])


def test_desktop_open_queue(page):
    page.add_init_script(f"({STUB})(); " + """
      fixture.cliFiles = ["/home/k/Note.md", "/home/k/note.md"];
      fixture.contents["/home/k/中文 空格.md"] = "Chinese";
      fixture.contents["/home/k/%20.md"] = "Literal %20";
    """)
    page.goto(os.environ.get("QUILLA_TEST_URL", "http://127.0.0.1:1420"))
    page.wait_for_function("typeof fixture.releaseFirstRead === 'function'")
    page.evaluate("""() => {
      fixture.events["quilla-open-external-file"]({
        payload: ["/home/k/中文 空格.md", "/home/k/%20.md"]
      });
      fixture.releaseFirstRead();
    }""")
    expect(page.locator(".doc-tab-title")).to_have_text(
        ["Note.md", "note.md", "中文 空格.md", "%20.md"]
    )
    expect(page.locator("#write .cm-content")).to_contain_text("Literal %20")
    page.close()


def test_app(page):
    page.add_init_script(f"({STUB})()")
    page.goto(os.environ.get("QUILLA_TEST_URL", "http://127.0.0.1:1420"))
    expect(page.locator("#write .cm-content")).to_be_visible()
    open_file(page, "/home/k/Note.md")
    expect(page.locator("#footer-save-status")).to_have_text("已保存")
    open_file(page, "/home/k/note.md")
    expect(page.locator(".doc-tab-item")).to_have_count(2)
    page.locator(".doc-tab-title").get_by_text("Note.md", exact=True).click()
    write = page.locator("#write .cm-content")
    write.click()
    press(page, "Control+End")
    page.keyboard.insert_text(" alpha")
    press(page, "Control+s")
    page.wait_for_function("fixture.pending.length === 1")
    payload = page.evaluate("fixture.writes[0]")
    assert payload == {
        "path": "/home/k/Note.md", "content": "First\r\nFirst alpha",
        "expectedContent": "First\r\nFirst",
    }, payload

    page.keyboard.insert_text(" later")
    page.locator(".doc-tab-title").get_by_text("note.md", exact=True).click()
    page.evaluate("fixture.pending.shift()()")
    expect(page.locator(".doc-tab-item.active .doc-tab-title")).to_have_text("note.md")
    expect(page.locator("#footer-save-status")).to_have_text("已保存")
    page.locator(".doc-tab-title").get_by_text("Note.md", exact=True).click()
    expect(write).to_contain_text("First alpha later")
    expect(page.locator("#footer-save-status")).to_have_text("● 未保存")
    press(page, "Control+s")
    page.wait_for_function("fixture.pending.length === 1")
    assert page.evaluate("fixture.writes[1].expectedContent") == "First\r\nFirst alpha"
    page.evaluate("fixture.pending.shift()('QUILLA_FILE_CHANGED')")
    expect(page.get_by_text("磁盘文件已改变", exact=False)).to_be_visible()
    expect(page.locator("#conflict-compare")).to_be_focused()
    press(page, "Escape")
    expect(page.locator("#ty-save-conflict-modal")).to_have_count(0)
    expect(page.locator("#footer-save-status")).to_have_text("保存冲突 · 对比")
    expect(write).to_contain_text("First alpha later")

    page.locator(".doc-tab-title").get_by_text("Note.md", exact=True).click(button="right")
    page.get_by_text("在独立新窗口中打开", exact=False).first.click()
    page.wait_for_function("fixture.spawns.length === 1")
    expect(page.locator(".doc-tab-item")).to_have_count(2)
    expect(write).to_contain_text("First alpha later")

    page.locator("#open-folder-empty-btn").click()
    expect(page.locator("#workspace-folder-name")).to_have_text("k")
    page.locator("#tab-search").click()
    field = page.locator("#workspace-search-input")
    field.fill("anything")
    page.wait_for_function("typeof fixture.search === 'function'")
    field.clear()
    page.evaluate("fixture.search([{file: '/home/k/late.md', line: 1, text: 'anything'}])")
    expect(page.locator("#workspace-search-results .search-result-item")).to_have_count(0)

    page.locator(".doc-tab-title").get_by_text("Note.md", exact=True).click()
    press(page, "Control+Shift+s")
    page.wait_for_function("typeof fixture.picker === 'function'")
    page.locator(".doc-tab-title").get_by_text("note.md", exact=True).click()
    page.evaluate("fixture.picker('/home/k/Copied.md')")
    page.wait_for_function("fixture.pending.length === 1")
    assert page.evaluate("fixture.writes[2].content") == "First\r\nFirst alpha later"
    assert page.evaluate("fixture.writes[2].createNew") is True
    page.evaluate("fixture.pending.shift()()")
    expect(page.locator(".doc-tab-title").get_by_text("Copied.md", exact=True)).to_be_visible()
    expect(page.locator(".doc-tab-item.active .doc-tab-title")).to_have_text("note.md")

    # Edit the other tab in the right pane and then activate it on the left:
    # the right pane's callbacks must not bleed into the primary editor.
    page.locator(".doc-tab-item", has_text="Copied.md").locator(".doc-tab-split-open").click()
    secondary = page.locator("#write-secondary .cm-content")
    expect(secondary).to_contain_text("First alpha later")
    secondary.click()
    press(page, "Control+End")
    page.keyboard.insert_text(" split")
    page.locator(".doc-tab-title").get_by_text("Copied.md", exact=True).click()
    expect(write).to_contain_text("First alpha later split")
    expect(page.locator("#footer-save-status")).to_have_text("● 未保存")
    press(page, "Control+End")
    page.keyboard.insert_text(" left")
    expect(page.locator("#footer-save-status")).to_have_text("● 未保存")
    expect(write).to_contain_text("split left")

    diagrams = page.evaluate("""async () => {
      const { renderMermaidDiagram } = await import('/src/editor/mermaid-renderer.ts');
      const source = 'graph LR; A[Start] --> B[Finish]';
      const [dark, light] = await Promise.all([
        renderMermaidDiagram('test-dark', source, { theme: 'dark' }),
        renderMermaidDiagram('test-light', source, { theme: 'default' }),
      ]);
      try { await renderMermaidDiagram('test-invalid', 'not a diagram', {}); } catch {}
      const after = await renderMermaidDiagram('test-after-error', source, {});
      return [dark.svg.includes('Finish'), light.svg.includes('Finish'),
              dark.svg.includes('test-dark'), light.svg.includes('test-light'),
              after.svg.includes('test-after-error')];
    }""")
    assert all(diagrams), diagrams
    wiki = page.evaluate("""async () => {
      const { registerWikiWorkspaceProvider, fetchTransclusionSectionContent,
        updateTransclusionSectionContent } = await import('/src/editor/extensions/wiki-link.ts');
      const files = [
        {path: '/notes/Note.md', stem: 'Note', name: 'Note.md'},
        {path: '/notes/note.md', stem: 'note', name: 'note.md'},
        {path: '/second/Note.md', stem: 'Note', name: 'Note.md'}
      ];
      registerWikiWorkspaceProvider({
        getActiveFilePath: () => '/notes/active.md',
        getWorkspaceRoot: () => '/notes',
        getWorkspaceMarkdownFiles: async () => files,
        onOpenWikiTarget: () => {},
      });
      return [
        await fetchTransclusionSectionContent('note', 'H'),
        await fetchTransclusionSectionContent('Note', 'H'),
        await updateTransclusionSectionContent('Note', 'H', 'changed', undefined, null,
          { filePath: '/notes/Note.md', content: 'source before editing' }),
      ];
    }""")
    assert wiki[0]["filePath"] == "/notes/note.md", wiki
    assert not wiki[1]["found"] and not wiki[2], wiki


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_EXECUTABLE"), headless=True
        )
        try:
            test_desktop_open_queue(browser.new_page())
            test_app(browser.new_page())
            print("Document session browser regressions passed.")
        finally:
            browser.close()

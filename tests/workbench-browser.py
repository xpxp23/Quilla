"""Run inside tests/run-browser.py. Uses the real application and isolated IPC."""
import os
import re
import runpy
from pathlib import Path

from playwright.sync_api import expect

session = runpy.run_path(str(Path(__file__).with_name("document-session-browser.py")))
open_file = session["open_file"]
URL = os.environ.get("QUILLA_TEST_URL", "http://127.0.0.1:1420")
STUB = session["STUB"]
EXTRA = r"""
const f = window.fixture;
f.titles = [];
window.__TAURI__.window = { appWindow: { setTitle: async text => f.titles.push(text) } };
f.listings = [];
f.reads = [];
f.queries = [];
f.delayed = [];
const invoke = window.__TAURI__.invoke;
window.__TAURI__.invoke = async (cmd, args) => {
  if (cmd === "list_workspace_files") {
    f.listings.push(args);
    return Object.keys(f.contents).map(path => ({
      path, name: path.split("/").pop(), is_dir: false, modified_ms: 1
    }));
  }
  if (cmd === "read_file_content" && args.readOnly) {
    f.reads.push(args.path);
    if (f.delay) return new Promise(resolve => f.delayed.push(resolve));
    if (!(args.path in f.contents)) throw "QUILLA_FILE_MISSING";
  }
  if (cmd === "search_workspace_content") f.queries.push(args.keyword);
  return invoke(cmd, args);
};
f.change = (paths, tree_changed=false, root=undefined) =>
  f.events["workspace-fs-changed"]({payload:{paths, tree_changed, root, kind:"modify"}});
"""


def start(page, extra=""):
    page.add_init_script(f"({STUB})();\n{EXTRA}\n{extra}")
    page.goto(URL)
    expect(page.locator("#start-page")).to_be_visible()


def test_start(page):
    start(page, 'localStorage.setItem("typora_theme", "night");')
    expect(page.locator("body")).to_have_class(re.compile("theme-night"))
    assert not page.evaluate("performance.getEntriesByType('resource').some(x => /mermaid.core|publisher-export/.test(x.name))")
    page.keyboard.insert_text("第一行，直接输入")
    expect(page.locator("#start-page")).to_be_hidden()
    expect(page.locator("#write .cm-content")).to_have_text("第一行，直接输入")
    expect(page.locator("#footer-save-status")).to_have_text("● 未保存")
    assert page.evaluate("fixture.titles.at(-1)") == "● 未命名.md - Quilla"
    count = page.evaluate("fixture.titles.length")
    page.keyboard.insert_text("继续")
    expect(page.locator("#write .cm-content")).to_contain_text("继续")
    assert page.evaluate("fixture.titles.length") == count
    assert not page.evaluate("fixture.writes.length")
    page.close()


def test_template(page):
    start(page)
    page.locator(".starter-template").nth(1).click()
    expect(page.locator("#start-page")).to_be_hidden()
    expect(page.locator("#write .cm-content")).to_contain_text("会议纪要")
    expect(page.locator(".doc-tab-item.is-dirty")).to_have_count(1)
    page.keyboard.press("Control+s")
    page.wait_for_function("typeof fixture.picker === 'function'")
    page.evaluate("fixture.picker('/home/k/会议纪要.md')")
    page.wait_for_function("fixture.pending.length === 1")
    body = page.evaluate("fixture.writes[0].content")
    assert body.startswith("# 会议纪要") and "模板" not in body and "后续行动" in body
    page.evaluate("fixture.pending.shift()()")
    expect(page.locator(".recent-entry")).to_have_count(1)
    page.locator("#recent-clear").click()
    expect(page.locator(".recent-entry")).to_have_count(0)
    assert page.evaluate("fixture.contents['/home/k/会议纪要.md']") == body
    page.close()


def test_new_from_menu(page):
    start(page)
    page.keyboard.insert_text("保留我的笔记")
    page.locator("#w-menu-btn").click()
    page.locator('[data-action="new-template"]').click()
    expect(page.locator("#start-page")).to_be_visible()
    tabs = page.locator(".doc-tab-item")
    expect(tabs).to_have_count(2)
    expect(tabs.first).to_be_visible()
    page.locator(".starter-template").last.click()
    expect(page.locator("#write .cm-content")).to_contain_text("项目计划")
    expect(page.locator(".doc-tab-item.is-dirty")).to_have_count(2)
    tabs.first.click()
    expect(page.locator("#write .cm-content")).to_have_text("保留我的笔记")
    assert not page.evaluate("fixture.writes.length")


def test_export_snapshot(page):
    start(page, """
      const baseInvoke = window.__TAURI__.invoke;
      window.__TAURI__.invoke = async (cmd, args) => {
        if (cmd === "select_export_html_path") {
          fixture.exportName = args.defaultName;
          return new Promise(resolve => fixture.finishExport = resolve);
        }
        return baseInvoke(cmd, args);
      };
    """)
    open_file(page, "/home/k/Note.md")
    page.locator("#w-menu-btn").click()
    page.locator('[data-action="export-html"]').click()
    page.keyboard.press("Control+n")
    page.keyboard.insert_text("另一篇未保存的记录")
    page.wait_for_function("typeof fixture.finishExport === 'function'")
    assert page.evaluate("fixture.exportName") == "Note.html"
    page.evaluate("fixture.finishExport('/home/k/Note.html')")
    page.wait_for_function("fixture.pending.length === 1")
    exported = page.evaluate("fixture.writes[0]")
    assert exported["path"] == "/home/k/Note.html"
    assert "<title>Note</title>" in exported["content"]
    assert "First" in exported["content"] and "另一篇未保存的记录" not in exported["content"]
    page.evaluate("fixture.pending.shift()()")
    expect(page.locator("#write .cm-content")).to_have_text("另一篇未保存的记录")
    expect(page.locator(".doc-tab-item.is-dirty")).to_have_count(1)


def test_search(page):
    start(page)
    page.keyboard.press("Control+n")
    expect(page.locator("#start-page")).to_be_hidden()
    expect(page.locator(".doc-tab-item")).to_have_count(1)
    page.keyboard.insert_text("ABC.def\nabc.def\n中文记录")
    page.locator("#tab-search").click()
    field = page.locator("#workspace-search-input")
    scope = page.locator("#search-scope")
    rows = page.locator(".search-result-item")
    expect(scope).to_have_value("document")
    field.fill("abc.")
    expect(rows).to_have_count(2)
    page.locator("#workspace-search-case-btn").click()
    expect(rows).to_have_count(1)
    field.focus()
    field.press("ArrowDown")
    expect(rows.first).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.locator("#write .cm-content")).to_be_focused()
    expect(page.locator(".cm-search-match-pulse")).to_have_text("abc.")
    assert page.evaluate("fixture.queries") == []
    field.clear()
    page.locator("#tab-files").click()
    page.locator("#open-folder-empty-btn").click()
    expect(scope).to_have_value("workspace")
    page.locator("#w-quick-open").click()
    expect(page.locator("#quick-open-input")).to_be_focused()
    page.keyboard.press("Escape")
    assert len(page.evaluate("fixture.listings")) == 1
    page.locator("#tab-search").click()
    field.dispatch_event("compositionstart")
    field.fill("中文")
    field.press("Enter")
    page.wait_for_timeout(250)
    assert page.evaluate("fixture.queries") == []
    field.dispatch_event("compositionend")
    page.wait_for_function("fixture.queries.length === 1")
    page.evaluate("""fixture.search(Array.from({length: 90}, (_, i) => ({
      file:'/home/k/Note.md', line:i+1, text:'中文 <img src=x> '+i
    })))""")
    expect(rows).to_have_count(40)
    expect(rows.first.locator("img")).to_have_count(0)
    expect(rows.first).to_contain_text("<img src=x>")
    page.locator(".search-more").click()
    expect(rows).to_have_count(80)
    field.fill("stale")
    page.wait_for_function("fixture.queries.length === 2")
    scope.select_option("document")
    page.evaluate("fixture.search([{file:'/home/k/late.md',line:1,text:'stale'}])")
    expect(rows).to_have_count(0)
    expect(page.locator("#workspace-search-meta")).to_contain_text("没有找到")
    scope.select_option("workspace")
    page.wait_for_function("fixture.queries.length === 3")
    page.evaluate("fixture.search([])")
    page.locator("#tab-files").click()
    page.evaluate("fixture.change(['/home/k/Note.md'])")
    page.wait_for_timeout(270)
    assert len(page.evaluate("fixture.queries")) == 3
    page.locator("#tab-search").click()
    page.wait_for_function("fixture.queries.length === 4")
    page.evaluate("fixture.search([])")
    page.close()


def test_external(page):
    start(page)
    a, b = "/home/k/Note.md", "/home/k/note.md"
    page.locator("#open-folder-empty-btn").click()
    expect(page.locator("#workspace-folder-name")).to_have_text("k")
    open_file(page, a)
    page.evaluate("fixture.rowA = document.querySelector('.recent-entry[aria-current]')")
    open_file(page, b)
    assert page.evaluate("fixture.rowA.isConnected && !fixture.rowA.hasAttribute('aria-current')")
    page.evaluate("""([a,b]) => {
      fixture.contents[a] = '后台更新';
      fixture.contents[b] = '当前更新';
      fixture.change([a,b,'/home/k/not-open.md']);
    }""", [a,b])
    write = page.locator("#write .cm-content")
    expect(write).to_have_text("当前更新")
    page.locator(".doc-tab-title").get_by_text("Note.md", exact=True).click()
    expect(write).to_have_text("后台更新")
    assert page.evaluate("fixture.rowA === document.querySelector('.recent-entry[aria-current]')")
    expect(page.locator("#footer-save-status")).to_have_text("已保存")
    page.evaluate("""a => {
      fixture.change([a], true, "/old");
      fixture.delay = true;
      fixture.change([a]);
      fixture.change([a]);
      fixture.delayed[1]('新内容');
    }""", a)
    expect(write).to_have_text("新内容")
    page.evaluate("fixture.delayed[0]('过期内容')")
    page.wait_for_timeout(300)
    expect(write).to_have_text("新内容")
    assert len(page.evaluate("fixture.listings")) == 1
    assert len(page.evaluate("fixture.reads")) == 4
    page.keyboard.press("Control+End")
    page.keyboard.insert_text(" 我的记录")
    page.keyboard.press("Control+s")
    page.wait_for_function("fixture.pending.length === 1")
    page.evaluate("""a => {
      fixture.delay = false;
      fixture.change([a]);
      fixture.pending.shift()();
      fixture.contents[a] = '保存期间的外部更新';
    }""", a)
    expect(write).to_have_text("保存期间的外部更新")
    page.evaluate("a => { delete fixture.contents[a]; fixture.change([a],true); }", a)
    expect(page.locator("#footer-save-status")).to_have_text("● 未保存")
    page.locator(".doc-tab-title").get_by_text("note.md", exact=True).click()
    expect(page.locator(".doc-tab-item.is-dirty")).to_have_count(1)
    expect(write).to_have_text("当前更新")
    page.evaluate("b => { delete fixture.contents[b]; fixture.change(['/home/k'],true); }", b)
    expect(page.locator(".doc-tab-item.is-dirty")).to_have_count(2)
    expect(write).to_have_text("当前更新")
    page.close()


def test_windows_paths(page):
    start(page, r"""
      Object.defineProperty(navigator, "userAgent", {value:"Mozilla/5.0 (Windows NT 10.0; Win64; x64)"});
      fixture.contents["E:\\笔记\\Note.md"]="Windows";
    """)
    page.evaluate(r'fixture.nextOpen="E:\\笔记\\Note.md"')
    page.keyboard.press("Control+o")
    expect(page.locator("#write .cm-content")).to_have_text("Windows")
    page.evaluate('fixture.nextOpen="e:/笔记/note.md"')
    page.keyboard.press("Control+o")
    page.wait_for_timeout(100)
    expect(page.locator(".doc-tab-item")).to_have_count(1)
    expect(page.locator("#write .cm-content")).to_have_text("Windows")
    expect(page.locator("#quilla-window-resize-layer")).to_have_count(0)
    page.close()

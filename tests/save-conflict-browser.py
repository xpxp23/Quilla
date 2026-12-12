"""Conflict workflow through the actual editor (same setup as document-session-browser.py)."""

import os
from pathlib import Path
import runpy
from playwright.sync_api import expect, sync_playwright

session = runpy.run_path(str(Path(__file__).with_name("document-session-browser.py")))
open_file = session["open_file"]
ORIGINAL = "/home/k/Note.md"
EXTERNAL = "First\r\n<img src=x>外部修改"

SETUP = r"""
localStorage.setItem("quilla_preferences_v1", JSON.stringify({autoSaveMode: "onBlur"}));
const f = window.fixture;
const invoke = window.__TAURI__.invoke;
f.reads = [];
window.__TAURI__.invoke = async (cmd, args) => {
  if (cmd === "read_file_content" && args.readOnly) {
    f.reads.push(args);
    if (f.cannotRead) throw new Error("unavailable");
    if (f.holdComparison) await new Promise(resolve => f.continueReading = resolve);
  }
  if (cmd === "select_save_file_path") {
    f.defaultName = args.defaultName;
    return new Promise(resolve => { f.picker = path => { f.picker = null; resolve(path); }; });
  }
  return invoke(cmd, args);
};
"""


def start(page):
    page.set_default_timeout(5000)
    page.add_init_script("(" + session["STUB"] + ")();\n" + SETUP)
    page.goto(os.environ.get("QUILLA_TEST_URL", "http://127.0.0.1:1420"))
    expect(page.locator("#write .cm-content")).to_be_visible()
    open_file(page, ORIGINAL)
    page.locator("#write .cm-content").click()
    page.keyboard.press("Control+End")
    page.keyboard.insert_text(" 我的版本")
    expect(page.locator("#footer-save-status")).to_have_text("● 未保存")
    page.evaluate("([path, text]) => fixture.contents[path] = text", [ORIGINAL, EXTERNAL])


def reject_save(page):
    page.wait_for_function("fixture.pending.length === 1")
    page.evaluate("fixture.pending.shift()('QUILLA_FILE_CHANGED')")


def choose_copy(page, path):
    page.locator("#conflict-copy").click()
    page.wait_for_function("typeof fixture.picker === 'function'")
    assert page.evaluate("fixture.defaultName") == "Note - 副本.md"
    page.evaluate("(path) => fixture.picker(path)", path)
    expect(page.locator("#ty-save-conflict-modal")).to_have_count(0)


def check_intact(page):
    expect(page.locator(".doc-tab-item.active.is-dirty .doc-tab-title")).to_have_text("Note.md")
    expect(page.locator("#write .cm-content")).to_contain_text("我的版本")
    expect(page.locator("#footer-save-status")).to_have_text("保存冲突 · 对比")
    assert page.evaluate("fixture.contents['/home/k/Note.md']") == EXTERNAL


def test_autosave_and_compare(page):
    start(page)
    page.evaluate("window.dispatchEvent(new Event('blur'))")
    reject_save(page)
    check_intact(page)
    page.evaluate("window.dispatchEvent(new Event('blur'))")
    assert page.evaluate("fixture.writes.length") == 1
    expect(page.locator("#ty-save-conflict-modal")).to_have_count(0)
    status = page.locator("#footer-save-status")
    status.click()
    expect(page.locator("#conflict-path")).to_have_text(ORIGINAL)
    expect(page.locator("#conflict-preview .is-del")).to_contain_text("<img src=x>外部修改")
    expect(page.locator("#conflict-preview img")).to_have_count(0)
    expect(page.locator("#conflict-preview .is-add")).to_contain_text("First 我的版本")
    assert page.evaluate("fixture.reads") == [{"path": ORIGINAL, "readOnly": True}]
    assert page.evaluate("fixture.writes.length") == 1
    page.evaluate("fixture.cannotRead = true")
    page.locator("#conflict-compare").click()
    expect(page.locator("#conflict-summary")).to_contain_text("无法读取")
    expect(page.locator("#conflict-preview")).not_to_be_visible()
    page.evaluate("fixture.cannotRead = false; fixture.holdComparison = true")
    page.locator("#conflict-compare").click()
    page.wait_for_function("typeof fixture.continueReading === 'function'")
    page.keyboard.press("Escape")
    page.evaluate("fixture.continueReading()")
    expect(status).to_be_focused()
    check_intact(page)
    assert page.evaluate("fixture.writes.length") == 1
    page.evaluate("fixture.holdComparison = false")

    # The picker can be dismissed, but the editor remains dirty. No path
    # (even via Ctrl+Shift+S) may accidentally replace either original.
    for target in [None, ORIGINAL]:
        status.click()
        choose_copy(page, target)
        check_intact(page)
        assert page.evaluate("fixture.writes.length") == 1
    status.click()
    choose_copy(page, "/home/k/taken.md")
    page.wait_for_function("fixture.pending.length === 1")
    assert page.evaluate("fixture.writes[1].createNew") is True
    page.evaluate("fixture.pending.shift()('QUILLA_COPY_EXISTS')")
    expect(page.get_by_text("目标文件已存在", exact=False)).to_be_visible()
    check_intact(page)
    page.close()


def test_close_and_save_copy(page):
    start(page)
    page.locator(".doc-tab-item.active .doc-tab-close").click()
    page.locator("#save-dlg-btn-save").click()
    reject_save(page)
    expect(page.locator("#conflict-compare")).to_be_focused()
    page.keyboard.press("Enter")
    expect(page.locator("#conflict-preview")).to_be_visible()
    choose_copy(page, "/home/k/草稿.md")
    page.wait_for_function("fixture.pending.length === 1")
    assert page.evaluate("fixture.writes[1]") == {
        "path": "/home/k/草稿.md", "content": "First\r\nFirst 我的版本", "createNew": True,
    }

    # A later edit is not in that copy. Do not close the tab or mark it clean.
    page.locator("#write .cm-content").click()
    page.keyboard.press("Control+End")
    page.keyboard.insert_text(" 新修改")
    page.evaluate("fixture.pending.shift()()")
    expect(page.locator(".doc-tab-item.active.is-dirty .doc-tab-title")).to_have_text("草稿.md")
    expect(page.locator("#footer-save-status")).to_have_text("● 未保存")
    expect(page.locator("#write .cm-content")).to_contain_text("我的版本 新修改")
    assert page.evaluate("fixture.contents['/home/k/Note.md']") == EXTERNAL
    page.keyboard.press("Control+s")
    page.wait_for_function("fixture.pending.length === 1")
    assert page.evaluate("fixture.writes[2]") == {
        "path": "/home/k/草稿.md", "content": "First\r\nFirst 我的版本 新修改",
        "expectedContent": "First\r\nFirst 我的版本",
    }
    page.evaluate("fixture.pending.shift()()")
    expect(page.locator("#footer-save-status")).to_have_text("已保存")
    page.close()


def test_watcher_and_large_preview(page):
    start(page)
    page.evaluate("""() => fixture.events["workspace-fs-changed"]({
      payload: {paths: ["/home/k/Note.md"], kind: "modify"}
    })""")
    check_intact(page)
    assert page.evaluate("fixture.writes.length") == 0
    expect(page.locator("#ty-save-conflict-modal")).to_have_count(0)
    page.evaluate(r"""() => {
      fixture.contents["/home/k/Note.md"] = "First\r\nFirst";
      return fixture.events["workspace-fs-changed"]({
        payload: {paths: ["/home/k/Note.md"], kind: "modify"}
      });
    }""")
    expect(page.locator("#footer-save-status")).to_have_text("● 未保存")
    page.evaluate("""([path, text]) => {
      fixture.contents[path] = text;
      return fixture.events["quilla-cross-window-file-saved"]({
        payload: {path, sourceWindow: "other"}
      });
    }""", [ORIGINAL, EXTERNAL])
    check_intact(page)
    page.evaluate(r"""() => {
      fixture.contents["/home/k/Note.md"] = "First\r\nFirst 磁盘\r\n" + "文\n".repeat(50000);
    }""")
    page.locator("#footer-save-status").click()
    expect(page.locator("#conflict-summary")).to_contain_text("首处差异")
    expect(page.locator("#conflict-preview .save-conflict-row")).to_have_count(2)
    expect(page.locator("#conflict-preview .is-del")).to_contain_text("磁盘")
    expect(page.locator("#conflict-preview .is-add")).to_contain_text("我的版本")
    page.keyboard.press("Escape")
    assert page.evaluate("fixture.writes.length") == 0
    page.close()


def test_background_conflict(page):
    start(page)
    page.keyboard.press("Control+s")
    page.wait_for_function("fixture.pending.length === 1")
    open_file(page, "/home/k/note.md")
    reject_save(page)
    expect(page.locator("#ty-save-conflict-modal")).to_have_count(0)
    expect(page.locator("#footer-save-status")).to_have_text("已保存")
    page.locator(".doc-tab-title").get_by_text("Note.md", exact=True).click()
    check_intact(page)

    # Re-reading the original under the editor must not show stale comparison
    # data or accept a copy to a path owned by another tab.
    page.locator("#footer-save-status").click()
    choose_copy(page, "/home/k/note.md")
    check_intact(page)
    assert page.evaluate("fixture.writes.length") == 1
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(executable_path=os.environ.get("CHROMIUM_EXECUTABLE"))
        try:
            test_autosave_and_compare(browser.new_page(viewport={"width": 640, "height": 500}))
            test_close_and_save_copy(browser.new_page())
            test_background_conflict(browser.new_page())
            test_watcher_and_large_preview(browser.new_page())
            print("Save conflict browser regressions passed.")
        finally:
            browser.close()

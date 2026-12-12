"""App-entry review/restore regression; no real user files or network calls.

Run against a Vite dev server with Python Playwright:
  CHROMIUM_EXECUTABLE=/usr/bin/chromium QUILLA_TEST_URL=http://127.0.0.1:1420 \
      python tests/image-quarantine-browser.py
Rust unit tests cover the actual filesystem and collision behavior separately.
"""
from pathlib import Path
import os
import runpy
from playwright.sync_api import expect, sync_playwright

session = runpy.run_path(str(Path(__file__).with_name("document-session-browser.py")))
IMAGE_STUB = r"""
() => {
  const invoke = window.__TAURI__.invoke, f = window.fixture;
  f.images = Array.from({length: 43}, (_, i) => ({
    relativePath: "文档/笔记.assets/照片 " + i + ".png", size: 2048, modified: "1", batch: null
  }));
  f.images[0].relativePath = "assets/中文 %20 <b>abc.png";
  f.images[1].relativePath = "assets/drawing.svg";
  f.images[2].size = 3000000;
  f.stored = [{...f.images[1], batch: "images-old123"}];
  f.operations = [];
  window.__TAURI__.invoke = async (cmd, args) => {
    if (!["list_image_assets","preview_image_asset","cleanup_orphan_assets",
          "restore_quarantined_asset"].includes(cmd)) return invoke(cmd, args);
    f.operations.push({cmd, ...args});
    if (cmd === "list_image_assets") {
      if (f.delay) return new Promise(resolve => f.resolveList = resolve);
      return args.quarantined ? f.stored : f.images;
    }
    if (cmd === "preview_image_asset") {
      return "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
    }
    if (cmd === "cleanup_orphan_assets") {
      f.stored = [...args.selected.map(item => ({...item, batch: 'images-1780000000000000000'})),
          ...f.stored];
      return {moved: args.selected.length, skipped: 0, failed: 0, batch: f.stored[0].batch};
    }
    if (args.asset.batch === "images-old123") throw "原位置已有同名文件，未覆盖";
    f.stored = f.stored.filter(item => item !== args.asset);
  };
}
"""


def test_images(page):
    page.set_default_timeout(6000)
    page.add_init_script(f"({session['STUB']})(); ({IMAGE_STUB})();")
    page.goto(os.environ.get("QUILLA_TEST_URL", "http://127.0.0.1:1420"))
    expect(page.locator("#write .cm-content")).to_be_visible()
    session["open_file"](page, "/home/k/Note.md")
    page.keyboard.press("Control+,")
    review = page.locator("#pref-cleanup-assets-btn")
    view_history = page.locator("#pref-restore-assets-btn")
    review.click()
    manager = page.locator("#image-manager")
    rows = manager.locator(".image-item")
    primary = manager.locator("#image-main-action")
    search = manager.locator("input[type=search]")
    first = rows.first
    expect(rows).to_have_count(40)
    expect(first).to_contain_text("中文 %20 <b>abc.png")
    expect(first.locator("b")).to_have_count(0)
    expect(rows.nth(1).get_by_role("button", name="预览", exact=True)).to_have_count(0)
    expect(rows.nth(2).get_by_role("button", name="预览", exact=True)).to_have_count(0)
    expect(primary).to_be_disabled()
    first.get_by_role("button", name="预览", exact=True).click()
    expect(first.locator("img")).to_be_visible()
    first.get_by_text("收起").click()
    first.locator("input").check()
    manager.locator("#image-next").click()
    expect(rows).to_have_count(3)
    manager.locator("#image-select-page").check()
    expect(primary).to_have_text("移至隔离区（4）")
    manager.locator("#image-select-page").uncheck()
    search.fill("照片 41.png")
    expect(rows).to_have_count(1)
    first.locator("input").check()
    expect(primary).to_have_text("移至隔离区（2）")
    primary.click()
    expect(page.locator("#confirm-question")).to_contain_text("所选的 2 张")
    page.keyboard.press("Escape")
    expect(primary).to_be_focused()
    assert page.evaluate("fixture.operations.every(op => !op.cmd.startsWith('cleanup'))")
    primary.click()
    page.locator("#cleanup-confirm").click()
    expect(manager.locator("#image-manager-title")).to_have_text("图片隔离区")
    expect(manager.locator(".image-status")).to_contain_text("已隔离 2 张")
    expect(rows).to_have_count(3)
    request = page.evaluate("fixture.operations.find(op => op.cmd === 'cleanup_orphan_assets')")
    assert request["workspaceRoot"] is None and request["currentFilePath"] == "/home/k/Note.md", request
    assert [item["relativePath"] for item in request["selected"]] == [
        "assets/中文 %20 <b>abc.png", "文档/笔记.assets/照片 41.png",
    ]
    # In a small window, labels and buttons must still fit side by side.
    assert manager.evaluate("""el => !Array.from(el.querySelectorAll('.image-item,.ty-modal-footer,.image-toolbar'))
                          .some(node => node.scrollWidth > node.clientWidth + 1)""")
    first.locator(".image-restore").click()
    expect(rows).to_have_count(2)
    expect(manager.locator(".image-status")).to_contain_text("已恢复到原路径：assets/中文")
    rows.last.locator(".image-restore").click()
    expect(rows).to_have_count(2)
    expect(manager.locator(".image-status")).to_contain_text("同名文件，未覆盖")
    page.keyboard.press("Escape")
    expect(review).to_be_focused()

    # Closing an outstanding review cannot leak its data into the next dialog.
    page.evaluate("fixture.delay = true")
    review.click()
    page.wait_for_function("typeof fixture.resolveList === 'function'")
    page.keyboard.press("Escape")
    page.evaluate("fixture.delay = false")
    view_history.click()
    page.evaluate("fixture.resolveList(fixture.images)")
    expect(rows).to_have_count(2)
    expect(manager.locator("#image-manager-title")).to_have_text("图片隔离区")
    page.keyboard.press("Escape")
    page.keyboard.press("Escape")
    # Dirty documents block cleanup, but should not prevent a lossless restore.
    page.locator("#write .cm-content").click()
    page.keyboard.insert_text(" unsaved")
    page.keyboard.press("Control+,")
    review.click()
    expect(manager).to_have_count(0)
    expect(page.get_by_text("请先保存所有已修改的文档，再检查图片")).to_be_visible()
    view_history.click()
    expect(rows).to_have_count(2)


if __name__ == "__main__":
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(
            executable_path=os.environ.get("CHROMIUM_EXECUTABLE"), headless=True
        )
        try:
            test_images(browser.new_page(viewport={"width": 640, "height": 480}))
            print("Image review, selection, confirmation, restoration and retry checks passed.")
        finally:
            browser.close()

"""Interactive large-note benchmark using the production UI and fake Tauri IPC.

Build first (pnpm build), then with Python Playwright and Chromium installed:
    python tests/large-document-browser.py
    python tests/large-document-browser.py --lines 1000 50000 --samples 11

Set CHROMIUM_EXECUTABLE for an existing Chromium. Timings are keydown-to-DOM
updates in a headless Chromium page. They exclude file I/O and native IME and
do not represent paint latency, WebKitGTK or WebView2. Compare medians across
runs on the same host; no device-specific performance threshold is asserted.
"""
import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import runpy
from statistics import median
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
STUB = runpy.run_path(str(ROOT / "tests/document-session-browser.py"))["STUB"]
WORDS = re.compile(r"[\u4e00-\u9fa5\u3040-\u30ff]|[a-zA-Z0-9_\-]+")
SHORT = "# 短文\n\n日文とカナ English-text 2026 🍊"


class QuietHandler(SimpleHTTPRequestHandler):
    def log_message(self, *_):
        pass


def note(lines):
    """50k lines contain 500 headings, ordinary paragraphs and inline Markdown."""
    return "\n".join(
        f"## 第 {i // 100 + 1} 节" if i % 100 == 0 and i != lines - 1 else
        "" if i % 2 == 1 and i != lines - 1 else
        f"正文 {i}：这是羽墨笔记的中文段落，包含 **重点**、カナ与 English-text、`code`，继续编辑。"
        for i in range(lines)
    )


def check_stats(page, text):
    words = sum(1 for _ in WORDS.finditer(text))
    page.wait_for_function("""([words, chars]) =>
        document.querySelector('#footer-word-count').textContent === words + ' 词' &&
        document.querySelector('#footer-char-count').textContent === chars + ' 字符'
    """, arg=[words, len(text.encode("utf-16-le")) // 2], timeout=5000)


def measure(page, key, tab=None):
    # Start and stop in the browser clock. Wait for the desired tab title or
    # inserted z, not a generic DOM mutation (e.g. blinking cursor, tooltip).
    page.evaluate("""tab => {
        const root = document.querySelector('#write .cm-content');
        const previous = tab ? 0 : (root.textContent.match(/z/g) || []).length;
        window.sample = new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(Error('No matching DOM update')), 15000);
            function start(event) {
                if (event.key === 'Control') return;
                window.removeEventListener('keydown', start, true);
                const t = performance.now();
                const observer = new MutationObserver(() => {
                    const changed = tab
                        ? document.querySelector('.doc-tab-item.active .doc-tab-title')?.textContent === tab
                        : (root.textContent.match(/z/g) || []).length > previous;
                    if (!changed) return;
                    const elapsed = performance.now() - t;
                    clearTimeout(timeout);
                    observer.disconnect();
                    requestAnimationFrame(() => requestAnimationFrame(() => resolve(elapsed)));
                });
                observer.observe(tab ? document.body : root,
                    {childList: true, subtree: true, characterData: true});
            }
            window.addEventListener('keydown', start, true);
        });
    }""", tab)
    page.keyboard.press(key)
    return page.evaluate("window.sample")


def exercise(page, url, lines, samples):
    errors = []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script(f"({STUB})()")
    page.goto(url)
    page.locator("#write .cm-content").wait_for()
    text = note(lines)
    page.evaluate("""([short, note]) => {
        fixture.contents['/notes/short.md'] = short;
        fixture.contents['/notes/large.md'] = note;
        fixture.nextOpen = '/notes/short.md';
    }""", [SHORT, text])
    measure(page, "Control+o", "short.md")
    check_stats(page, SHORT)
    page.evaluate("fixture.nextOpen = '/notes/large.md'")
    opened = measure(page, "Control+o", "large.md")
    check_stats(page, text)

    back = []
    away = []
    for _ in range(samples):
        away.append(measure(page, "Control+Tab", "short.md"))
        back.append(measure(page, "Control+Tab", "large.md"))

    page.keyboard.press("Control+End")
    page.wait_for_function("""tail => document.querySelector('#write .cm-content')
        .textContent.includes(tail)""", arg=f"正文 {lines - 1}：")
    body = [measure(page, "z") for _ in range(samples)]
    edited = text + "z" * samples
    check_stats(page, edited)
    page.keyboard.press("Control+Home")
    page.keyboard.press("End")
    heading = [measure(page, "z") for _ in range(samples)]
    edited = edited.replace("\n", "z" * samples + "\n", 1)
    check_stats(page, edited)
    page.wait_for_function("""title => document.querySelector('#outline-content .outline-item')
        ?.textContent.includes(title)""", arg="第 1 节" + "z" * samples)
    measure(page, "Control+Tab", "short.md")
    check_stats(page, SHORT)
    measure(page, "Control+Tab", "large.md")
    check_stats(page, edited)
    page.keyboard.press("Control+s")
    page.wait_for_function("fixture.writes.length === 1")
    assert page.evaluate("""expected => fixture.writes[0].path === '/notes/large.md'
        && fixture.writes[0].content === expected""", edited), "saved text changed unexpectedly"
    page.evaluate("fixture.pending.shift()()")
    assert not errors, errors

    def summary(values):
        return {"median": round(median(values), 2), "ms": [round(v, 2) for v in values]}

    return {
        "lines": lines, "utf8_bytes": len(text.encode()), "open_ms": round(opened, 2),
        "switch_to_short": summary(away), "switch_to_large": summary(back),
        "type_body": summary(body), "type_heading": summary(heading),
    }


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--lines", nargs="+", type=int, default=[1000, 50000])
    cli.add_argument("--samples", type=int, default=9)
    cli.add_argument("--dist", type=Path, default=ROOT / "dist")
    args = cli.parse_args()
    if min(args.lines) < 3 or args.samples < 1 or not (args.dist / "index.html").is_file():
        cli.error("Use >=3 lines, >=1 sample and a built dist directory")
    handler = partial(QuietHandler, directory=str(args.dist))
    with ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, sync_playwright() as pw:
        Thread(target=server.serve_forever, daemon=True).start()
        browser = pw.chromium.launch(executable_path=os.getenv("CHROMIUM_EXECUTABLE"))
        try:
            url = f"http://127.0.0.1:{server.server_port}"
            results = []
            for lines in args.lines:
                page = browser.new_page(viewport={"width": 1440, "height": 900})
                results.append(exercise(page, url, lines, args.samples))
                page.close()
            print(json.dumps({"chromium": browser.version, "runs": results}, indent=2))
        finally:
            browser.close()
            server.shutdown()


if __name__ == "__main__":
    main()

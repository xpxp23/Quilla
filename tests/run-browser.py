"""Run application and CodeMirror tests on Chromium and WebKit against Vite."""
import argparse
import os
import runpy
import traceback
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).parent
URL = os.getenv("QUILLA_TEST_URL", "http://127.0.0.1:1420").rstrip("/")


def editor(page):
    page.goto(URL + "/tests/editor-browser.html")
    page.wait_for_function("document.documentElement.dataset.result")
    if page.locator("html").get_attribute("data-result") != "passed":
        raise AssertionError(page.locator("#log").inner_text())


def cases():
    yield "editor", editor
    for filename in ("document-session", "save-conflict", "image-quarantine", "workbench"):
        suite = runpy.run_path(str(ROOT / (filename + "-browser.py")))
        for name, fn in suite.items():
            if name.startswith("test_") and callable(fn):
                yield name, fn


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--engine", choices=("chromium", "webkit", "both"), default="both")
    parser.add_argument("--filter", default="")
    args = parser.parse_args()
    engines = ("chromium", "webkit") if args.engine == "both" else [args.engine]
    failures = []
    count = 0
    with sync_playwright() as pw:
        for engine in engines:
            exe = os.environ.get("CHROMIUM_EXECUTABLE") if engine == "chromium" else None
            browser = getattr(pw, engine).launch(executable_path=exe)
            try:
                for name, test in cases():
                    if args.filter not in name:
                        continue
                    count += 1
                    label = f"{engine} {name}"
                    small = name in ("test_template", "test_images", "test_autosave_and_compare")
                    page = browser.new_page(viewport=(
                        {"width": 640, "height": 480} if small else {"width": 1100, "height": 740}
                    ))
                    page.set_default_timeout(12000)
                    # The first navigation may compile the full Vite dependency graph.
                    page.set_default_navigation_timeout(60000)
                    errors = []
                    page.on("pageerror", lambda error: errors.append(str(error)))
                    try:
                        test(page)
                        if errors:
                            raise AssertionError(errors)
                        print("PASS", label, flush=True)
                    except Exception:
                        failures.append(label)
                        print("FAIL", label, flush=True)
                        traceback.print_exc()
                    finally:
                        if not page.is_closed():
                            page.close()
            finally:
                browser.close()
    print(f"{count - len(failures)}/{count} passed", flush=True)
    if not count or failures:
        raise SystemExit("Failed: " + ", ".join(failures or ["no tests selected"]))


if __name__ == "__main__":
    main()

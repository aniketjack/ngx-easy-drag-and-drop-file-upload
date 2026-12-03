"""
End-to-end tests for the demo app, run in real Chrome.

Start the demo first:   node demo/server.mjs      (port 4300)
Then run:               python3 e2e/test_demo.py

The server fails each file whose name contains "flaky" once, so restart the
server before a fresh run. Screenshots go to docs/screenshot-*.png and the
animated GIF to docs/demo.gif (needs ffmpeg on PATH).
"""
import os
import subprocess
import sys
import time
from pathlib import Path

from playwright.sync_api import Page, expect, sync_playwright

BASE = os.environ.get("DEMO_URL", "http://localhost:4300")
ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "e2e" / "fixtures"
DOCS = ROOT / "docs"
STORAGE = ROOT / "dist" / "demo-storage"
CHROME = os.environ.get("CHROME_PATH", "/usr/bin/google-chrome")
VIEWPORT = {"width": 1280, "height": 900}

results: list[tuple[str, bool, str]] = []


def make_fixtures() -> None:
    """Create test files with known sizes."""
    FIXTURES.mkdir(parents=True, exist_ok=True)
    sizes = {
        "report.pdf": 400 * 1024,
        "flaky-scan.pdf": 200 * 1024,
        "flaky-invoice.pdf": 150 * 1024,
        "contract.pdf": 500 * 1024,
        "huge.pdf": 6 * 1024 * 1024,
        "photo.png": 60 * 1024,
        "big-image.png": 3 * 1024 * 1024,
        "notes.exe": 2 * 1024,
    }
    for name, size in sizes.items():
        path = FIXTURES / name
        if not path.exists() or path.stat().st_size != size:
            path.write_bytes(os.urandom(size))


def check(name: str, condition: bool, detail: str = "") -> None:
    results.append((name, bool(condition), detail))
    mark = "PASS" if condition else "FAIL"
    print(f"[{mark}] {name}" + (f" — {detail}" if detail and not condition else ""))


def item(page: Page, card: str, file_name: str):
    return page.locator(f"{card} .edu-item", has_text=file_name)


def wait_for_state(page: Page, card: str, file_name: str, state: str, timeout: int = 30_000) -> bool:
    try:
        expect(item(page, card, file_name).locator(".edu-state")).to_contain_text(state, timeout=timeout)
        return True
    except AssertionError:
        return False


def drop_text_file(page: Page, card: str, name: str, content: str) -> None:
    """Simulates a real drop event with a DataTransfer that holds a text File."""
    page.evaluate(
        """([selector, name, content]) => {
            const target = document.querySelector(selector);
            const dt = new DataTransfer();
            dt.items.add(new File([content], name, { type: 'text/plain' }));
            target.dispatchEvent(new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
        }""",
        [f"{card} .edu-drop", name, content],
    )


def run_functional_tests(p) -> None:
    browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    page = browser.new_page(viewport=VIEWPORT)

    console_errors: list[str] = []
    page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: console_errors.append(str(e)))

    page.goto(BASE)
    expect(page.locator("#card-server .edu")).to_be_visible()
    check("page loads all four cards", page.locator(".edu").count() == 4, f"found {page.locator('.edu').count()}")

    # ---- 1. Browse + validation + upload to app server (with retry) -----
    server_input = page.locator("#card-server input[type=file]")
    server_input.set_input_files([
        str(FIXTURES / "report.pdf"),
        str(FIXTURES / "flaky-scan.pdf"),
        str(FIXTURES / "notes.exe"),
        str(FIXTURES / "huge.pdf"),
    ])
    rejected = page.locator("#card-server .edu-rejected")
    expect(rejected).to_be_visible()
    check("rejects a disallowed type", "notes.exe" in rejected.inner_text() and "allowed type" in rejected.inner_text(), rejected.inner_text())
    check("rejects a file over maxSizeMB", "huge.pdf" in rejected.inner_text() and "larger than 5 MB" in rejected.inner_text(), rejected.inner_text())
    check("accepted file uploads to app server", wait_for_state(page, "#card-server", "report.pdf", "Uploaded"))
    check("flaky file retries and then uploads", wait_for_state(page, "#card-server", "flaky-scan.pdf", "Uploaded"))
    check("server stored the uploaded file", (STORAGE / "server" / "report.pdf").exists())

    # ---- 2. Duplicates are rejected --------------------------------------
    server_input.set_input_files([str(FIXTURES / "report.pdf")])
    expect(rejected).to_contain_text("already in the list")
    check("duplicate file is rejected", "already in the list" in rejected.inner_text())

    # ---- 3. Drop event (dataTransfer fallback) ---------------------------
    drop_text_file(page, "#card-server", "dropped.txt", "hello from a drop")
    check("drop event adds a file", wait_for_state(page, "#card-server", "dropped.txt", "Uploaded"))

    # ---- 4. S3 target through the signing endpoint ----------------------
    page.locator("#card-s3 input[type=file]").set_input_files([str(FIXTURES / "contract.pdf")])
    check("s3: signed PUT uploads the file", wait_for_state(page, "#card-s3", "contract.pdf", "Uploaded"))
    s3_files = list((STORAGE / "uploads").rglob("contract.pdf")) if (STORAGE / "uploads").exists() else []
    check("s3: file lands under the signed key prefix", len(s3_files) >= 1, str(s3_files))
    check("s3: event log reports the location", "s3 uploaded" in page.locator("#demo-log-card").inner_text())

    # ---- 5. CDN: manual upload, cancel, retry ---------------------------
    cdn = "#card-cdn"
    page.locator(f"{cdn} input[type=file]").set_input_files([str(FIXTURES / "big-image.png")])
    upload_button = page.locator(f"{cdn} button.edu-upload")
    expect(upload_button).to_be_visible()
    check("manual mode: files wait until Upload is clicked", item(page, cdn, "big-image.png").locator(".edu-state").inner_text() == "Queued")
    upload_button.click()
    cancel = item(page, cdn, "big-image.png").get_by_role("button", name="Cancel")
    expect(cancel).to_be_visible()
    time.sleep(0.6)
    cancel.click()
    check("cancel marks the file as cancelled", wait_for_state(page, cdn, "big-image.png", "Cancelled", timeout=10_000))
    item(page, cdn, "big-image.png").get_by_role("button", name="Retry").click()
    check("retry after cancel uploads to CDN", wait_for_state(page, cdn, "big-image.png", "Uploaded"))
    check("cdn stored the file", (STORAGE / "cdn" / "big-image.png").exists())
    check(
        "cdn card uses dark theme and grid layout",
        page.locator(f"{cdn} .edu").get_attribute("data-layout") == "grid"
        and "dark" in (page.locator(f"{cdn} .edu").get_attribute("class") or ""),
    )

    # ---- 6. Live JSON editor: invalid config shows errors, valid recovers
    editor = page.locator("#card-editor textarea")
    editor.fill('{"target": {"type": "nope"}, "bulk": {"concurrency": 0}}')
    page.locator("#card-editor button.btn").click()
    error_box = page.locator("#card-editor .edu-config-error")
    expect(error_box).to_be_visible()
    check("invalid config shows a list of problems", "target.type" in error_box.inner_text() and "bulk.concurrency" in error_box.inner_text())
    editor.fill('{"target": {"type": "server", "endpoint": "/api/upload"}, "ui": {"title": "Live config"}}')
    page.locator("#card-editor button.btn").click()
    expect(error_box).to_have_count(0)
    check("valid config clears the error", page.locator("#card-editor .edu-config-error").count() == 0)

    editor.fill("{ not json")
    page.locator("#card-editor button.btn").click()
    check("malformed JSON is reported in the editor", "Not valid JSON" in page.locator("#card-editor .err").inner_text())

    # ---- 7. Event log and no runtime errors -----------------------------
    log_text = page.locator("#demo-log-card").inner_text()
    check("event log records uploaded and rejected events", "uploaded: report.pdf" in log_text and "rejected:" in log_text)
    # The 503 comes from the deliberate flaky-file failure, so it is expected.
    real_errors = [e for e in console_errors if "favicon" not in e.lower() and "status of 503" not in e]
    check("no console or page errors", len(real_errors) == 0, "; ".join(real_errors[:3]))

    # ---- 8. Screenshots for the README (cards still hold the uploads above)
    page.locator("#card-editor textarea").fill('{"target": {"type": "nope"}}')
    page.locator("#card-editor button.btn").click()
    expect(page.locator("#card-editor .edu-config-error")).to_be_visible()
    page.locator("#card-server").screenshot(path=str(DOCS / "screenshot-server.png"))
    page.locator("#card-cdn").screenshot(path=str(DOCS / "screenshot-dark-grid.png"))
    page.locator("#card-editor").screenshot(path=str(DOCS / "screenshot-config-error.png"))
    page.screenshot(path=str(DOCS / "screenshot-full.png"), full_page=True)

    browser.close()


def record_gif(p) -> bool:
    """Records a fresh page uploading several files, then converts the server card's area to a GIF."""
    video_dir = FIXTURES / "video"
    video_dir.mkdir(exist_ok=True)
    browser = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    context = browser.new_context(
        viewport=VIEWPORT,
        record_video_dir=str(video_dir),
        record_video_size=VIEWPORT,
    )
    page = context.new_page()
    page.goto(BASE)
    card = page.locator("#card-server")
    expect(card).to_be_visible()
    box = card.bounding_box()
    time.sleep(0.5)
    # flaky-invoice.pdf fails once on the server, so the GIF shows a retry.
    page.locator("#card-server input[type=file]").set_input_files([
        str(FIXTURES / "flaky-invoice.pdf"),
        str(FIXTURES / "report.pdf"),
        str(FIXTURES / "photo.png"),
        str(FIXTURES / "notes.exe"),
    ])
    for name in ["flaky-invoice.pdf", "report.pdf", "photo.png"]:
        expect(item(page, "#card-server", name).locator(".edu-state")).to_contain_text("Uploaded", timeout=40_000)
    time.sleep(1.2)
    end_box = card.bounding_box()  # the card grows as files are listed, so measure at the end
    video_path = page.video.path()
    context.close()
    browser.close()

    x, y = int(box["x"]), int(box["y"])
    w = int(box["width"])
    h = min(int(end_box["height"]) + 24, VIEWPORT["height"] - y)
    filters = (
        f"crop={w}:{h}:{x}:{y},fps=10,scale=560:-1:flags=lanczos,"
        "split[a][b];[a]palettegen=max_colors=96[p];[b][p]paletteuse=dither=bayer"
    )
    result = subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-i", str(video_path), "-vf", filters, str(DOCS / "demo.gif")],
        capture_output=True,
        text=True,
    )
    if result.returncode != 0:
        print(result.stderr)
        return False
    return True


def run() -> int:
    make_fixtures()
    DOCS.mkdir(exist_ok=True)
    with sync_playwright() as p:
        run_functional_tests(p)
        check("animated GIF saved", record_gif(p) and (DOCS / "demo.gif").exists(), str(DOCS / "demo.gif"))

    passed = sum(1 for _, ok, _ in results if ok)
    print(f"\n{passed}/{len(results)} checks passed")
    return 0 if passed == len(results) else 1


if __name__ == "__main__":
    sys.exit(run())

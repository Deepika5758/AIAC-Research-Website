"""Phase 7B.6 frontend <-> backend integration tests (mocked, headless browser).

Builds a temporary SANDBOX copy of the static site (no backend, no docs, no
git-ignored runtime-config.js), injects the TEST-ONLY tests/frontend/mock-env.js
into the login and Admin pages, and drives the real page scripts in a headless
Edge/Chrome via tests/frontend/integration-runner.js.

No real Supabase project, credentials, users or emails are involved; all
mutations hit the in-browser fake backend only.

    python tests/frontend/run_integration_tests.py
"""

import pathlib
import re
import shutil
import sys
import tempfile

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from run_browser_tests import copy_site, find_browser, run_browser  # noqa: E402

REPO_ROOT = pathlib.Path(__file__).resolve().parents[2]
HERE = pathlib.Path(__file__).resolve().parent
MOCKED_PAGES = ["auth/login.html", "auth/accept-invite.html", "admin/index.html", "admin/applications.html", "admin/users.html", "member/index.html"]


def build_sandbox(target: pathlib.Path) -> pathlib.Path:
    site = copy_site(target / "site")
    (site / "__test__").mkdir()
    shutil.copy(HERE / "mock-env.js", site / "__test__" / "mock-env.js")
    for page in MOCKED_PAGES:
        path = site / page
        html = path.read_text(encoding="utf-8")
        tag = '<head>\n  <script src="../__test__/mock-env.js"></script>'
        html, count = re.subn(r"<head>", tag, html, count=1)
        assert count == 1, page
        path.write_text(html, encoding="utf-8")
    return site


def main():
    browser = find_browser()
    temp = pathlib.Path(tempfile.mkdtemp(prefix="aiac-integration-"))
    try:
        site = build_sandbox(temp)
        shutil.copy(HERE / "integration-runner.js", temp / "integration-runner.js")
        runner = temp / "runner.html"
        runner.write_text(
            "<!DOCTYPE html><html><head><meta charset='utf-8'><title>AIAC 7B.6 integration</title></head><body>"
            "<pre id='out'>RUNNING</pre>"
            f"<script>window.SITE = {site.as_uri()!r};</script>"
            "<script src='integration-runner.js'></script></body></html>",
            encoding="utf-8",
        )
        proc = run_browser(browser, ["--virtual-time-budget=240000", "--dump-dom", runner.as_uri()], timeout=300)
        match = re.search(r'<pre id="out">(.*?)</pre>', proc.stdout, re.S)
        if not match:
            print("NO TEST OUTPUT IN DOM; stderr:", proc.stderr[:800])
            sys.exit(1)
        output = match.group(1).strip()
        print(output)
        passed = output.count("PASS ")
        failed = output.count("FAIL ")
        print(f"\n{passed} passed, {failed} failed")
        if failed or output == "RUNNING" or not passed:
            sys.exit(1)
    finally:
        shutil.rmtree(temp, ignore_errors=True)


if __name__ == "__main__":
    main()

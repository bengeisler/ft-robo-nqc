#!/usr/bin/env python3
"""Smoke test of the browser IDE in build/site (needs: pip install playwright,
and Chrome/Chromium: either `playwright install chromium` or CHROME=/path).

Checks that NQC (nqc.js) compiles the default program and every example,
and that the simulated interface reacts to an input.
"""
import asyncio
import functools
import http.server
import os
import sys
import threading

from playwright.async_api import async_playwright

SITE = os.path.join(os.path.dirname(__file__), "..", "build", "site")


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def serve():
    handler = functools.partial(QuietHandler, directory=SITE)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


async def main():
    httpd = serve()
    url = f"http://127.0.0.1:{httpd.server_address[1]}/"
    failures = []
    async with async_playwright() as p:
        kwargs = {"args": ["--no-sandbox"]}
        if os.environ.get("CHROME"):
            kwargs["executable_path"] = os.environ["CHROME"]
        browser = await p.chromium.launch(**kwargs)
        page = await browser.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        await page.goto(url)
        await page.wait_for_function("document.querySelectorAll('#examples option').length > 1")

        # default program: waits for I1, then runs M1
        await page.click("#compile")
        await page.wait_for_selector("#status.running", timeout=10000)
        await page.click("#switches button:nth-child(1)")
        await page.wait_for_timeout(300)
        state = await page.inner_text("#motors .motor:nth-child(1) .state")
        print("default program: M1 =", state)
        if state != "fwd 7":
            failures.append(f"default program: expected M1 'fwd 7', got {state!r}")
        await page.click("#switches button:nth-child(1)")   # release I1 again

        names = await page.eval_on_selector_all(
            "#examples option", "os => os.map(o => o.value).filter(Boolean)")
        for name in names:
            await page.select_option("#examples", name)
            await page.wait_for_timeout(200)
            await page.click("#compile")
            await page.wait_for_timeout(500)
            out = (await page.inner_text("#compiler-output")).strip()
            status = await page.inner_text("#status")
            print(f"{name}: {out} [{status}]")
            if not out.startswith("Compiled:") or status not in ("running", "finished"):
                failures.append(f"{name}: {out} [{status}]")

        failures += [f"page error: {e}" for e in errors]
        await browser.close()
    httpd.shutdown()

    if failures:
        print("\nFAILED:\n  " + "\n  ".join(failures))
        sys.exit(1)
    print("\nbrowser smoke test passed")


asyncio.run(main())

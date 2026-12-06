#!/usr/bin/env python3
"""Browser test of the "real interface" mode with a fake WebUSB device.

The fake device answers the control requests (firmware, serial, program
names) like a Robo Interface and records the output packets. The test
closes I1 on the fake device and checks that the default program switches
on M1 in the packets sent to the interface.
"""
import asyncio
import functools
import http.server
import os
import sys
import threading

from playwright.async_api import async_playwright

SITE = os.path.join(os.path.dirname(__file__), "..", "build", "site")

FAKE_USB = r"""
(() => {
  const state = { inputs: new Uint8Array(21), sent: [], opened: false };
  window.__fakeRobo = state;
  const dv = (bytes) => new DataView(new Uint8Array(bytes).buffer);
  const device = {
    vendorId: 0x146a, productId: 0x01, opened: false, configuration: null,
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    async selectConfiguration() { this.configuration = { configurationValue: 1 }; },
    async claimInterface() {},
    async releaseInterface() {},
    async controlTransferIn(setup, length) {
      if (setup.request === 0xf0 && setup.value === 1) return { status: 'ok', data: dv([1, 4, 0, 75, 1]) };
      if (setup.request === 0xf0 && setup.value === 2) return { status: 'ok', data: dv([1, 45, 23, 1, 0]) };
      if (setup.request === 0xfa) {
        if (setup.value === 0) return { status: 'ok', data: dv([1, ...new TextEncoder().encode('Demo'), 0]) };
        return { status: 'ok', data: dv([0xf3]) };
      }
      return { status: 'stall', data: null };
    },
    async transferOut(ep, data) { state.sent.push(Array.from(data)); return { status: 'ok', bytesWritten: data.length }; },
    async transferIn(ep, len) {
      await new Promise((r) => setTimeout(r, 2));
      return { status: 'ok', data: new DataView(state.inputs.slice().buffer) };
    },
  };
  const usb = new EventTarget();
  usb.requestDevice = async () => device;
  usb.getDevices = async () => [device];
  Object.defineProperty(navigator, 'usb', { value: usb });
})();
"""


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


async def main():
    handler = functools.partial(QuietHandler, directory=SITE)
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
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
        await page.add_init_script(FAKE_USB)
        await page.goto(url)
        await page.wait_for_function("document.querySelectorAll('#examples option').length > 1")

        await page.click("#usb-connect")
        await page.wait_for_selector(".usb.connected", timeout=5000)
        info = await page.inner_text("#usb-info")
        print("info:", info)
        if "firmware 1.75.00.04" not in info or "serial 12345" not in info or "flash 1: Demo" not in info:
            failures.append(f"unexpected device info: {info!r}")

        await page.click("#compile")                 # default: wait for I1, then M1 on
        await page.wait_for_selector("#status.running", timeout=10000)
        await page.wait_for_timeout(300)
        last = await page.evaluate("window.__fakeRobo.sent.at(-1)")
        print("before I1:", last[:5])
        if last[1] != 0:
            failures.append(f"motors should be off before I1, got {last[:5]}")

        await page.evaluate("window.__fakeRobo.inputs[0] = 0x01")   # close I1
        await page.wait_for_timeout(300)
        last = await page.evaluate("window.__fakeRobo.sent.at(-1)")
        pressed = await page.get_attribute("#switches button:nth-child(1)", "aria-pressed")
        print("after I1:", last[:5], "I1 shown pressed:", pressed)
        if last[:5] != [0xf2, 0x01, 0x3f, 0x00, 0x00]:
            failures.append(f"expected M1 forward at power 7, got {last[:5]}")
        if pressed != "true":
            failures.append("I1 should be shown as closed")

        await page.check("#usb-swap")
        await page.wait_for_timeout(200)
        last = await page.evaluate("window.__fakeRobo.sent.at(-1)")
        print("swapped:", last[:5])
        if last[1] != 0x02:
            failures.append(f"swap should reverse M1, got {last[:5]}")

        await page.screenshot(path=os.environ.get("SHOT", "/tmp/usb.png"), full_page=True)
        await page.click("#stop")
        await page.wait_for_timeout(200)
        last = await page.evaluate("window.__fakeRobo.sent.at(-1)")
        print("after stop:", last[:5])
        if last[1] != 0:
            failures.append(f"motors should be off after stop, got {last[:5]}")

        await page.click("#usb-connect")             # disconnect
        await page.wait_for_timeout(200)
        if await page.inner_text("#usb-state") != "simulated interface":
            failures.append("disconnect did not switch back to the simulator")

        failures += [f"page error: {e}" for e in errors]
        await browser.close()
    httpd.shutdown()

    if failures:
        print("\nFAILED:\n  " + "\n  ".join(failures))
        sys.exit(1)
    print("\nUSB mock test passed")


asyncio.run(main())

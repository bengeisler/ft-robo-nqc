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
  const state = { inputs: new Uint8Array(21), sent: [], opened: false, ctrlOut: [], check: 0 };
  window.__fakeRobo = state;
  const dv = (bytes) => new DataView(new Uint8Array(bytes).buffer);
  const device = {
    vendorId: 0x146a, productId: 0x01, opened: false, configuration: null,
    async open() { this.opened = true; },
    async close() { this.opened = false; },
    async selectConfiguration() { this.configuration = { configurationValue: 1 }; },
    async claimInterface() {},
    async releaseInterface() {},
    async controlTransferOut(setup, data) {
      const bytes = Array.from(new Uint8Array(data.buffer || data));
      state.ctrlOut.push({ request: setup.request, value: setup.value, index: setup.index, data: bytes });
      if (setup.request === 0x10) state.check = setup.value & 0xff;      // slot
      if (setup.request === 0x11) state.check = 1;
      return { status: 'ok', bytesWritten: bytes.length };
    },
    async controlTransferIn(setup, length) {
      if (setup.request === 0xf0 && setup.value === 0x20) return { status: 'ok', data: dv([1]) };
      if (setup.request === 0x20) return { status: 'ok', data: dv([state.check]) };
      if (setup.request === 0x12) { state.started = setup.value; return { status: 'ok', data: dv([1]) }; }
      if (setup.request === 0x13) { state.stopped = (state.stopped || 0) + 1; return { status: 'ok', data: dv([1]) }; }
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


def crc16(data):
    crc = 0xFFFF
    for b in data:
        crc ^= b << 8
        for _ in range(8):
            crc = ((crc << 1) ^ 0x1021) & 0xFFFF if crc & 0x8000 else (crc << 1) & 0xFFFF
    return crc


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

        # compile, append to the VM, download to the RAM slot and start
        await page.select_option("#hw-slot", "2")
        await page.click("#hw-download")
        await page.wait_for_function("document.querySelector('#hw-status').textContent.includes('running offline')", timeout=10000)
        ctrl = await page.evaluate("window.__fakeRobo.ctrlOut")
        vm_bin = open(os.path.join(SITE, "firmware", "robovm_ram.bin"), "rb").read()
        name, packets = ctrl[0], ctrl[1:]
        got = b"".join(bytes(p["data"]) for p in packets)
        base = (len(vm_bin) + 15) // 16 * 16
        rcx_len = got[base + 4] | got[base + 5] << 8
        print("download: name", bytes(name["data"]).rstrip(b"\0"), "target", hex(name["value"]),
              "packets", name["index"], "rcx bytes", rcx_len)
        if name["request"] != 0x10 or name["value"] != 0x102 or name["index"] != len(packets):
            failures.append(f"bad name/target packet {name}")
        if got[:len(vm_bin)] != vm_bin or any(got[len(vm_bin):base]):
            failures.append("image does not start with robovm_ram.bin + padding")
        if got[base:base + 4] != b"RVM1" or got[base + 8:base + 12] != b"RCXI":
            failures.append(f"bad program header {got[base:base + 12]!r}")
        if any(got[base + 8 + rcx_len:]) or len(packets) != (base + 8 + rcx_len + 127) // 128:
            failures.append("bad padding / packet count")
        for i, p in enumerate(packets):
            if p["request"] != 0x11 or p["value"] != i + 1 or p["index"] != crc16(bytes(p["data"])):
                failures.append(f"bad packet header {i}: {p['request']:#x} {p['value']} {p['index']:#x}")
        if await page.evaluate("window.__fakeRobo.started") != 2:
            failures.append("start did not select the RAM slot")
        n_before = await page.evaluate("window.__fakeRobo.sent.length")
        await page.wait_for_timeout(300)
        if await page.evaluate("window.__fakeRobo.sent.length") != n_before:
            failures.append("online exchange should pause while the interface runs its own program")
        await page.click("#hw-stop")
        await page.wait_for_timeout(300)
        if await page.evaluate("window.__fakeRobo.sent.length") == n_before:
            failures.append("online exchange should resume after stop")

        # stop diagnostics: download test A to RAM and start it
        await page.click(".diag summary")
        n_ctrl = len(await page.evaluate("window.__fakeRobo.ctrlOut"))
        await page.select_option("#diag-variant", "a")
        await page.click("#diag-run")
        await page.wait_for_function("document.querySelector('#hw-status').textContent.includes('test A running')", timeout=5000)
        ctrl = (await page.evaluate("window.__fakeRobo.ctrlOut"))[n_ctrl:]
        diag = open(os.path.join(SITE, "firmware", "diag_a_ram.bin"), "rb").read()
        got = b"".join(bytes(p["data"]) for p in ctrl[1:])
        if bytes(ctrl[0]["data"]).rstrip(b"\0") != b"stop test A" or got[:len(diag)] != diag:
            failures.append("stop test A was not downloaded correctly")
        await page.click("#hw-stop")
        await page.wait_for_timeout(200)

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

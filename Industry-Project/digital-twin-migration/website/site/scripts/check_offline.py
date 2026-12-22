"""QA: launch managed Chromium directly against the single file:// HTML. No server."""
from __future__ import annotations
import json
import os
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright


def main(path: Path) -> None:
    assert path.is_file(), path
    exe = os.environ.get("BOX_AGENT_PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH")
    assert exe and Path(exe).is_file(), "Managed Chromium unavailable"
    checks = {}
    errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True, executable_path=exe)
        context = browser.new_context(viewport={"width": 1440, "height": 900})
        page = context.new_page()
        page.on("pageerror", lambda err: errors.append(str(err)))
        response = page.goto(path.as_uri(), wait_until="load")
        page.get_by_role("heading", name="让仓储工艺， 看得见。").wait_for()
        checks["file_url"] = page.url.startswith("file://")
        checks["title"] = page.title()
        checks["sections"] = page.locator("main section").count()
        # Lazy images only decode when scrolled into view; request explicit decode for QA.
        page.locator("main img").evaluate_all("nodes => Promise.all(nodes.map(n => n.decode().catch(() => null)))")
        checks["images"] = page.locator("main img").evaluate_all(
            "nodes => nodes.map(n => ({alt:n.alt,ok:n.complete && n.naturalWidth>0,src:n.getAttribute('src')?.slice(0,25)}))"
        )
        assert len(checks["images"]) == 6 and all(x["ok"] for x in checks["images"])
        assert all(x["src"].startswith("data:image/webp;base64,") for x in checks["images"])
        checks["footer_credit"] = page.get_by_role("link", name="Template by VibeFather").count() == 1
        assert checks["footer_credit"]
        page.get_by_role("button", name="03 机器人整层码垛").click()
        checks["process_step"] = page.get_by_role("heading", name="机器人整层码垛").is_visible()
        page.get_by_role("button", name="下一步").click()
        checks["process_next"] = page.get_by_role("heading", name="缠膜、转盘、lane").is_visible()
        page.get_by_role("button", name="保存本地方案记录").click()
        checks["form_errors"] = page.get_by_role("alert").count()
        page.get_by_role("textbox", name="称呼 *").fill("离线测试")
        page.get_by_role("textbox", name="单位 / 团队 *").fill("QA")
        page.get_by_role("button", name="添加示例资料（仅演示）").click()
        page.get_by_text("process-map-demo.pdf · 示例").wait_for(state="visible")
        checks["demo_chip"] = True
        page.get_by_role("button", name="保存本地方案记录").click()
        page.get_by_role("heading", name="已在此浏览器保存，离线测试。").wait_for(state="visible")
        checks["local_success"] = True
        page.get_by_role("button", name="再记录一条").click()
        page.get_by_role("button", name="保存本地方案记录").wait_for(state="visible")
        checks["reset"] = True
        # Some browsers restrict localStorage on file://. The form must still work in memory.
        page.set_viewport_size({"width": 390, "height": 844})
        page.goto(path.as_uri(), wait_until="load")
        checks["mobile_scroll_width"] = page.evaluate("document.documentElement.scrollWidth")
        checks["mobile_viewport_width"] = page.evaluate("innerWidth")
        page.get_by_role("button", name="打开菜单").click()
        checks["mobile_menu"] = page.get_by_role("navigation", name="页面章节").is_visible()
        page.get_by_role("link", name="本地记录").click()
        submit = page.get_by_role("button", name="保存本地方案记录")
        if not submit.is_visible():
            page.get_by_role("button", name="再记录一条").click()
        submit.scroll_into_view_if_needed()
        a = submit.bounding_box()
        b = page.get_by_role("link", name="本地记录").bounding_box()
        checks["mobile_submit_uncovered"] = bool(a and b and a["y"] + a["height"] <= b["y"])
        checks["browser_errors"] = errors
        browser.close()
    print(json.dumps(checks, ensure_ascii=False, indent=2), flush=True)
    assert checks["file_url"] and checks["process_step"] and checks["process_next"]
    assert checks["form_errors"] == 2 and checks["demo_chip"] and checks["local_success"] and checks["reset"]
    assert checks["mobile_menu"] and checks["mobile_submit_uncovered"]
    assert checks["mobile_scroll_width"] <= checks["mobile_viewport_width"]
    assert not errors
    print(json.dumps(checks, ensure_ascii=False, indent=2))

if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Usage: check_offline.py <staged-or-final-html>")
    main(Path(sys.argv[1]).resolve())

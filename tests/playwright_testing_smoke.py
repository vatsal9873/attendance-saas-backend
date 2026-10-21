#!/usr/bin/env python3
"""Read-only Playwright smoke tests for the Salary Sathi testing deployment.

This script intentionally uses no credentials and performs no writes. It verifies
public routes and that sensitive payroll APIs reject unauthenticated requests.
"""
import asyncio
import os
from urllib.parse import urlparse

from playwright.async_api import async_playwright

BASE_URL = os.getenv(
    "PLAYWRIGHT_BASE_URL",
    "https://attendance-saas-backend-c7sb.onrender.com",
).rstrip("/")
MONTH = os.getenv("PLAYWRIGHT_TEST_MONTH", "2026-10")


async def main():
    failures = []
    results = []

    def record(name, passed, details=""):
        results.append((name, passed, details))
        print(f"{'PASS' if passed else 'FAIL'}: {name}" + (f" — {details}" if details else ""))
        if not passed:
            failures.append(name)

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        context = await browser.new_context(
            viewport={"width": 1440, "height": 1000},
            ignore_https_errors=False,
        )
        page = await context.new_page()
        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))

        # The host root should redirect to the login page.
        try:
            root_response = await context.request.get(BASE_URL + "/", max_redirects=0, timeout=30000)
            location = root_response.headers.get("location", "")
            record(
                "root redirects to login",
                root_response.status in (301, 302, 303, 307, 308)
                and location.rstrip("/").endswith("/login.html"),
                f"HTTP {root_response.status}, Location={location or '(none)'}",
            )
            await root_response.dispose()
        except Exception as exc:
            record("root redirects to login", False, str(exc))

        # Login screen renders, with no credential submission.
        try:
            response = await page.goto(BASE_URL + "/login.html", wait_until="domcontentloaded", timeout=45000)
            await page.get_by_label("Work Email").wait_for(state="visible", timeout=15000)
            await page.locator("#password").wait_for(state="visible", timeout=5000)
            title = await page.title()
            brand = await page.get_by_text("Salary Sathi", exact=True).count()
            passed = bool(response and response.status == 200) and "Login" in title and brand > 0
            record("login page renders", passed, f"HTTP {response.status if response else 'none'}, title={title!r}")
        except Exception as exc:
            record("login page renders", False, str(exc))

        # A fresh, unauthenticated context must not be able to read payroll data.
        for endpoint, label in (
            (f"/api/v1/payroll?month={MONTH}", "payroll preview API denies unauthenticated access"),
            (f"/api/v1/payroll/checks?month={MONTH}", "payroll preflight API denies unauthenticated access"),
            ("/api/v1/payroll/runs", "payroll history API denies unauthenticated access"),
            ("/api/v1/payroll/advances", "payroll advances API denies unauthenticated access"),
        ):
            try:
                response = await context.request.get(BASE_URL + endpoint, timeout=30000)
                # 401 means unauthenticated; 403 means recognized but forbidden.
                # A 404 is not accepted because it could hide a broken route.
                record(label, response.status in (401, 403), f"HTTP {response.status}")
                await response.dispose()
            except Exception as exc:
                record(label, False, str(exc))

        # Public HTML may be served, but must not expose employee/pay data unauthenticated.
        try:
            payroll_page = await context.new_page()
            response = await payroll_page.goto(BASE_URL + "/payroll.html", wait_until="domcontentloaded", timeout=45000)
            await payroll_page.wait_for_timeout(1800)
            url_path = urlparse(payroll_page.url).path.lower()
            visible_text = (await payroll_page.locator("body").inner_text())[:5000].lower()
            # Either the route returns the user to login, or the preview displays
            # an error/loading shell; detailed payroll values must not be shown.
            returned_to_login = url_path.endswith("/login.html")
            has_auth_error = any(term in visible_text for term in (
                "unauthorized", "log in", "login", "payroll could not be loaded"
            ))
            has_employee_rows = await payroll_page.locator(".payroll-table tbody tr").count() > 0
            # An authenticated payroll table is never expected in a new context.
            passed = bool(response and response.status == 200) and (
                returned_to_login or has_auth_error or not has_employee_rows
            )
            record(
                "unauthenticated payroll page does not render employee rows",
                passed,
                f"HTTP {response.status if response else 'none'}, path={url_path}, employee_rows={has_employee_rows}",
            )
            await payroll_page.close()
        except Exception as exc:
            record("unauthenticated payroll page does not render employee rows", False, str(exc))

        record("no uncaught browser JavaScript errors", len(page_errors) == 0, "; ".join(page_errors[:3]))
        await context.close()
        await browser.close()

    print("\nPlaywright smoke-test summary:")
    for name, passed, details in results:
        print(f"  {'PASS' if passed else 'FAIL'}  {name}" + (f" — {details}" if details else ""))
    if failures:
        raise SystemExit(f"{len(failures)} Playwright smoke test(s) failed: {', '.join(failures)}")
    print(f"All {len(results)} Playwright smoke tests passed.")


if __name__ == "__main__":
    asyncio.run(main())

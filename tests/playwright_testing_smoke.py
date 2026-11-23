#!/usr/bin/env python3
"""Read-only Playwright smoke tests for the Salary Sathi testing deployment.

When PLAYWRIGHT_TEST_EMAIL and PLAYWRIGHT_TEST_PASSWORD are provided as GitHub
Actions secrets, the suite also signs in as a dedicated test Owner/Admin and
checks payroll calculation invariants and safe pre-write validation responses.
It never approves rows, edits business data, or finalizes payroll.
"""
import asyncio
import os
from decimal import Decimal, ROUND_HALF_UP
from urllib.parse import urlparse

from playwright.async_api import async_playwright

BASE_URL = os.getenv(
    "PLAYWRIGHT_BASE_URL",
    "https://attendance-saas-backend-c7sb.onrender.com",
).rstrip("/")
MONTH = os.getenv("PLAYWRIGHT_TEST_MONTH", "2026-09")
TEST_EMAIL = os.getenv("PLAYWRIGHT_TEST_EMAIL", "").strip()
TEST_PASSWORD = os.getenv("PLAYWRIGHT_TEST_PASSWORD", "")


async def read_json(response):
    try:
        return await response.json()
    except Exception:
        return {}


async def main():
    failures = []
    results = []
    skips = []

    def record(name, passed, details=""):
        results.append((name, passed, details))
        print(f"{'PASS' if passed else 'FAIL'}: {name}" + (f" — {details}" if details else ""))
        if not passed:
            failures.append(name)

    def skip(name, details=""):
        skips.append((name, details))
        print(f"SKIP: {name}" + (f" — {details}" if details else ""))

    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True)
        context = await browser.new_context(
            viewport={"width": 1440, "height": 1000},
            ignore_https_errors=False,
        )
        page = await context.new_page()
        page_errors = []
        page.on("pageerror", lambda exc: page_errors.append(str(exc)))

        try:
            root_response = await context.request.get(
                BASE_URL + "/", max_redirects=0, timeout=30000
            )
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

        try:
            response = await page.goto(
                BASE_URL + "/login.html",
                wait_until="domcontentloaded",
                timeout=45000,
            )
            await page.locator("#email").wait_for(state="visible", timeout=15000)
            await page.locator("#password").wait_for(state="visible", timeout=5000)
            title = await page.title()
            brand = await page.get_by_text("Salary Sathi", exact=True).count()
            passed = bool(response and response.status == 200) and "Login" in title and brand > 0
            record(
                "login page renders",
                passed,
                f"HTTP {response.status if response else 'none'}, title={title!r}",
            )
        except Exception as exc:
            record("login page renders", False, str(exc))

        for endpoint, label in (
            (f"/api/v1/payroll?month={MONTH}", "payroll preview API denies unauthenticated access"),
            (f"/api/v1/payroll/checks?month={MONTH}", "payroll preflight API denies unauthenticated access"),
            ("/api/v1/payroll/runs", "payroll history API denies unauthenticated access"),
            ("/api/v1/payroll/advances", "payroll advances API denies unauthenticated access"),
        ):
            try:
                response = await context.request.get(BASE_URL + endpoint, timeout=30000)
                record(label, response.status in (401, 403), f"HTTP {response.status}")
                await response.dispose()
            except Exception as exc:
                record(label, False, str(exc))

        try:
            payroll_page = await context.new_page()
            response = await payroll_page.goto(
                BASE_URL + "/payroll.html",
                wait_until="domcontentloaded",
                timeout=45000,
            )
            await payroll_page.wait_for_timeout(1800)
            url_path = urlparse(payroll_page.url).path.lower()
            visible_text = (await payroll_page.locator("body").inner_text())[:5000].lower()
            returned_to_login = url_path.endswith("/login.html")
            has_auth_error = any(
                term in visible_text
                for term in ("unauthorized", "log in", "login", "payroll could not be loaded")
            )
            has_employee_rows = await payroll_page.locator(".payroll-table tbody tr").count() > 0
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

        record("no uncaught browser JavaScript errors on public login page", len(page_errors) == 0,
               "; ".join(page_errors[:3]))

        if bool(TEST_EMAIL) != bool(TEST_PASSWORD):
            record(
                "authenticated test credentials are configured as a pair",
                False,
                "Set both PLAYWRIGHT_TEST_EMAIL and PLAYWRIGHT_TEST_PASSWORD GitHub Actions secrets.",
            )
        elif not TEST_EMAIL:
            missing_auth = "GitHub Actions secrets PLAYWRIGHT_TEST_EMAIL and PLAYWRIGHT_TEST_PASSWORD must be configured for authenticated checks."
            if os.getenv("PLAYWRIGHT_REQUIRE_AUTH", "").lower() == "true":
                record("authenticated test credentials are configured", False, missing_auth)
            else:
                skip("authenticated payroll calculations and approval safeguards", missing_auth)
        else:
            # All authenticated calls use an isolated browser context and a
            # dedicated test identity. No mutation endpoints are used except
            # validation-only requests that must return 400 before any DB write.
            auth_page = await context.new_page()
            try:
                login_response_holder = {}
                await auth_page.goto(
                    BASE_URL + "/login.html",
                    wait_until="domcontentloaded",
                    timeout=45000,
                )
                await auth_page.locator("#email").fill(TEST_EMAIL)
                await auth_page.locator("#password").fill(TEST_PASSWORD)
                async with auth_page.expect_response(
                    lambda r: r.url.endswith("/api/v1/auth/login")
                    and r.request.method == "POST",
                    timeout=30000,
                ) as login_info:
                    await auth_page.locator("#submit-btn").click()
                login_response = await login_info.value
                login_payload = await read_json(login_response)
                # Verify the session separately: the authoritative signal is that
                # the browser's HttpOnly cookie authenticates against /auth/me.
                me_response = await context.request.get(BASE_URL + "/api/v1/auth/me", timeout=30000)
                me_payload = await read_json(me_response)
                user = me_payload.get("user") if isinstance(me_payload, dict) else None
                logged_in = (
                    login_response.status == 200
                    and me_response.status == 200
                    and isinstance(user, dict)
                )
                payload_keys = ", ".join(sorted(login_payload.keys())) if isinstance(login_payload, dict) else type(login_payload).__name__
                record(
                    "dedicated test account authenticates",
                    logged_in,
                    f"login HTTP {login_response.status}, session probe HTTP {me_response.status}, login JSON keys=[{payload_keys}]",
                )

                if logged_in:
                    # The current-user endpoint identifies role without exposing
                    # personal details in logs.
                    role = str(user.get("role") or "").lower()
                    tenant_id = user.get("tenantId") or user.get("tenant_id")
                    tenant_obj = user.get("tenant") if isinstance(user.get("tenant"), dict) else {}
                    tenant_id = tenant_id or tenant_obj.get("id")
                    # Log only the tenant UUID needed to target test data;
                    # never emit email, name, tokens, or credentials here.
                    record(
                        "test account has payroll read access role",
                        me_response.status == 200 and role in ("owner", "admin"),
                        f"role={role or '(unknown)'}, tenant_id={tenant_id or '(not returned)'}",
                    )

                    if role in ("owner", "admin"):
                        # Exercise the Rules page's real Edit settings link. The
                        # config page requires a rule query parameter, so loading
                        # /rule-config.html without one is not a valid navigation test.
                        try:
                            rules_response = await auth_page.goto(
                                BASE_URL + "/rules.html",
                                wait_until="domcontentloaded",
                                timeout=45000,
                            )
                            first_rule = auth_page.locator("details[data-rule-details]").first
                            await first_rule.wait_for(state="visible", timeout=20000)
                            await first_rule.evaluate("(el) => { el.open = true; }")
                            edit_link = auth_page.locator('a[href^="/rule-config.html?rule="]').first
                            await edit_link.wait_for(state="visible", timeout=15000)
                            target_href = await edit_link.get_attribute("href")
                            await edit_link.click()
                            await auth_page.wait_for_url("**/rule-config.html?rule=*", timeout=20000)
                            await auth_page.locator("#rule-config-form").wait_for(
                                state="visible", timeout=20000
                            )
                            config_title = await auth_page.title()
                            config_ok = (
                                bool(rules_response and rules_response.status == 200)
                                and urlparse(auth_page.url).path == "/rule-config.html"
                                and bool(urlparse(auth_page.url).query)
                                and "Configure" in config_title
                            )
                            record(
                                "Rules Edit settings opens the selected rule configuration",
                                config_ok,
                                f"rules HTTP {rules_response.status if rules_response else 'none'}, target={target_href}, final_path={urlparse(auth_page.url).path}, title={config_title!r}",
                            )
                        except Exception as exc:
                            record(
                                "Rules Edit settings opens the selected rule configuration",
                                False,
                                str(exc)[:250],
                            )

                        # Verify all requested demo employees and their onboarding
                        # profiles through the app's tenant-scoped, read-only APIs.
                        try:
                            # Read the complete small testing-tenant roster, then filter
                            # locally so the check verifies returned data, not search syntax.
                            employee_response = await context.request.get(
                                BASE_URL + "/api/v1/employees",
                                timeout=45000,
                            )
                            employee_payload = await read_json(employee_response)
                            employee_items = (
                                employee_payload.get("employees") or employee_payload.get("data")
                                if isinstance(employee_payload, dict) else employee_payload
                            )
                            employee_items = employee_items if isinstance(employee_items, list) else []
                            demo_items = [
                                item for item in employee_items
                                if str(item.get("emp_code") or item.get("empCode") or "").startswith("DEMO-")
                            ]
                            expected_codes = {f"DEMO-{number}" for number in range(2001, 2021)}
                            actual_codes = {str(item.get("emp_code") or item.get("empCode") or "") for item in demo_items}
                            record(
                                "employee API returns all 20 seeded demo employees",
                                employee_response.status == 200 and expected_codes.issubset(actual_codes),
                                f"HTTP {employee_response.status}, matched={len(expected_codes & actual_codes)}/20",
                            )
                            assigned_shift_count = sum(
                                1 for item in demo_items if item.get("shift_id") or item.get("shiftId")
                            )
                            record(
                                "all 20 demo employees have a shift assigned",
                                employee_response.status == 200 and assigned_shift_count == 20,
                                f"assigned={assigned_shift_count}/20",
                            )
                            complete_profiles = 0
                            profile_failures = 0
                            for employee in demo_items:
                                employee_id = employee.get("id")
                                if not employee_id:
                                    profile_failures += 1
                                    continue
                                profile_response = await context.request.get(
                                    BASE_URL + f"/api/v1/employees/{employee_id}/profile",
                                    timeout=30000,
                                )
                                profile_payload = await read_json(profile_response)
                                profile = profile_payload.get("profile") if isinstance(profile_payload, dict) else None
                                if (
                                    profile_response.status == 200
                                    and isinstance(profile, dict)
                                    and (profile.get("date_of_birth") or profile.get("dateOfBirth"))
                                    and (profile.get("current_address") or profile.get("currentAddress"))
                                    and profile.get("city")
                                    and profile.get("state")
                                    and (profile.get("monthly_ctc") if profile.get("monthly_ctc") is not None else profile.get("monthlyCtc")) is not None
                                    and isinstance(profile.get("documents_received") or profile.get("documentsReceived"), dict)
                                ):
                                    complete_profiles += 1
                                else:
                                    profile_failures += 1
                                await profile_response.dispose()
                            record(
                                "all seeded employee profiles load through the app",
                                len(demo_items) == 20 and complete_profiles == 20 and profile_failures == 0,
                                f"complete_profiles={complete_profiles}/20, failures={profile_failures}",
                            )
                            await employee_response.dispose()
                        except Exception as exc:
                            record("employee and profile APIs return the seeded roster", False, str(exc)[:250])

                        # Exercise the actual protected payroll page in Chromium
                        # with the authenticated cookie, without clicking any
                        # approval, advance, run, or finalization controls.
                        ui_errors = []
                        auth_page.on("pageerror", lambda exc: ui_errors.append(str(exc)))
                        try:
                            ui_response = await auth_page.goto(
                                BASE_URL + "/payroll.html",
                                wait_until="domcontentloaded",
                                timeout=45000,
                            )
                            try:
                                await auth_page.locator(".payroll-table tbody tr").first.wait_for(
                                    state="visible", timeout=45000
                                )
                            except Exception:
                                pass
                            ui_row_count = await auth_page.locator(".payroll-table tbody tr").count()
                            ui_text = (await auth_page.locator("body").inner_text())[:5000].lower()
                            ui_loaded = (
                                bool(ui_response and ui_response.status == 200)
                                and urlparse(auth_page.url).path.lower().endswith("/payroll.html")
                                and "payroll could not be loaded" not in ui_text
                                and "loading payroll preview" not in ui_text
                                and ui_row_count > 0
                            )
                            record(
                                "authenticated payroll UI renders employee rows",
                                ui_loaded,
                                f"HTTP {ui_response.status if ui_response else 'none'}, rows={ui_row_count}, path={urlparse(auth_page.url).path}",
                            )
                        except Exception as exc:
                            record("authenticated payroll UI renders employee rows", False, str(exc)[:250])
                        record(
                            "authenticated payroll UI has no uncaught JavaScript errors",
                            len(ui_errors) == 0,
                            "; ".join(ui_errors[:3]),
                        )

                        # Read-only navigation smoke test for every customer-facing
                        # authenticated page. No buttons or forms are submitted.
                        customer_pages = [
                            "/dashboard.html",
                            "/employees.html",
                            "/attendance.html",
                            "/devices.html",
                            "/branches.html",
                            "/calendar.html",
                            "/holiday-calendar.html",
                            "/shift-policies.html",
                            "/shifts.html",
                            "/leave.html",
                            "/leave-types.html",
                            "/leave-settings.html",
                            "/rules.html",
                            "/rule-config.html",
                            "/reports.html",
                            "/settings.html",
                            "/payroll.html",
                        ]
                        navigation_errors = []
                        for route in customer_pages:
                            route_errors = []
                            nav_page = await context.new_page()
                            nav_page.on("pageerror", lambda exc, bucket=route_errors: bucket.append(str(exc)))
                            try:
                                nav_response = await nav_page.goto(
                                    BASE_URL + route,
                                    wait_until="domcontentloaded",
                                    timeout=45000,
                                )
                                await nav_page.wait_for_timeout(650)
                                final_path = urlparse(nav_page.url).path.lower()
                                title = await nav_page.title()
                                login_form_visible = await nav_page.locator("#email").count() > 0
                                route_ok = (
                                    bool(nav_response and nav_response.status == 200)
                                    and final_path == route
                                    and not login_form_visible
                                    and "Login" not in title
                                    and len(route_errors) == 0
                                )
                                details = (
                                    f"HTTP {nav_response.status if nav_response else 'none'}, "
                                    f"path={final_path}, title={title!r}, "
                                    f"page_errors={len(route_errors)}"
                                )
                                record(f"authenticated page loads: {route}", route_ok, details)
                                navigation_errors.extend(route_errors)
                            except Exception as exc:
                                record(f"authenticated page loads: {route}", False, str(exc)[:250])
                            finally:
                                await nav_page.close()
                        record(
                            "no uncaught JavaScript errors across authenticated page navigation",
                            len(navigation_errors) == 0,
                            "; ".join(navigation_errors[:5]),
                        )

                        preview_response = await context.request.get(
                            BASE_URL + f"/api/v1/payroll?month={MONTH}", timeout=60000
                        )
                        preview = await read_json(preview_response)
                        rows = preview.get("rows") if isinstance(preview, dict) else None
                        record(
                            "authenticated payroll preview loads",
                            preview_response.status == 200
                            and isinstance(rows, list)
                            and preview.get("month") == MONTH
                            and isinstance(preview.get("rules") or preview.get("ruleSnapshot"), dict),
                            f"HTTP {preview_response.status}, rows={len(rows) if isinstance(rows, list) else 'invalid'}",
                        )

                        if preview_response.status == 200 and isinstance(rows, list):
                            record(
                                "test tenant has at least one employee payroll row",
                                len(rows) > 0,
                                f"row_count={len(rows)}",
                            )
                            rules_payload = preview.get("rules") or preview.get("ruleSnapshot") or {}
                            basis = rules_payload.get("salary", {}).get("salaryBasis", "scheduled_days")
                            final_rounding = rules_payload.get("salary", {}).get("finalRounding", "1")
                            record(
                                "payroll salary-basis setting is supported",
                                basis in ("scheduled_days", "calendar_days", "fixed_days"),
                                f"basis={basis}",
                            )

                            calculation_errors = []
                            for idx, row in enumerate(rows):
                                if not isinstance(row, dict):
                                    calculation_errors.append(f"row {idx + 1} is not an object")
                                    continue
                                unit = str(row.get("salaryUnit") or "").lower()
                                if unit not in ("month", "day", "hour"):
                                    calculation_errors.append(f"row {idx + 1} has invalid salary unit")
                                    continue
                                try:
                                    gross = Decimal(str(row["grossSalary"]))
                                    deductions = Decimal(str(row["totalDeductions"]))
                                    net = Decimal(str(row["finalSalary"]))
                                    if gross < 0 or deductions < 0 or net < 0:
                                        calculation_errors.append(f"row {idx + 1} has a negative payroll amount")
                                        continue
                                    raw_net = max(Decimal("0"), gross - deductions)
                                    rounding_step = Decimal(str(final_rounding or "0.01"))
                                    if rounding_step <= 0:
                                        rounding_step = Decimal("0.01")
                                    expected = (raw_net / rounding_step).quantize(
                                        Decimal("1"), rounding=ROUND_HALF_UP
                                    ) * rounding_step
                                    if abs(net - expected) > Decimal("0.02"):
                                        calculation_errors.append(f"row {idx + 1} net does not reconcile to gross less deductions")
                                    advance = Decimal(str(row.get("advanceDeduction") or 0))
                                    scheduled_advance = Decimal(str(row.get("scheduledAdvanceDeduction") or 0))
                                    attendance_deductions = Decimal(str(row.get("attendanceDeductions") or 0))
                                    statutory = Decimal(str(row.get("statutoryDeductions") or 0))
                                    net_before_advance = max(
                                        Decimal("0"), gross - attendance_deductions - statutory
                                    )
                                    if advance < 0 or advance > scheduled_advance + Decimal("0.02"):
                                        calculation_errors.append(f"row {idx + 1} advance recovery exceeds scheduled/balance cap")
                                    if advance > net_before_advance + Decimal("0.02"):
                                        calculation_errors.append(f"row {idx + 1} advance recovery exceeds available net pay")
                                except Exception:
                                    calculation_errors.append(f"row {idx + 1} has missing/non-numeric payroll totals")
                            record(
                                "payroll calculation and advance-recovery invariants",
                                len(rows) > 0 and not calculation_errors,
                                f"checked_rows={len(rows)}, issues={len(calculation_errors)}"
                                + (f"; first_issue={calculation_errors[0]}" if calculation_errors else ""),
                            )

                        checks_response = await context.request.get(
                            BASE_URL + f"/api/v1/payroll/checks?month={MONTH}", timeout=60000
                        )
                        checks = await read_json(checks_response)
                        checks_shape = (
                            checks_response.status == 200
                            and isinstance(checks.get("hardBlocks"), list)
                            and isinstance(checks.get("warnings"), list)
                            and isinstance(checks.get("canFinalize"), bool)
                            and isinstance(checks.get("requiresAcknowledgement"), bool)
                            and checks.get("canFinalize") == (len(checks.get("hardBlocks", [])) == 0)
                            and checks.get("requiresAcknowledgement") == (len(checks.get("warnings", [])) > 0)
                        )
                        record(
                            "payroll preflight checks return consistent hard-block/warning flags",
                            checks_shape,
                            f"HTTP {checks_response.status}",
                        )

                        history_response = await context.request.get(
                            BASE_URL + "/api/v1/payroll/runs", timeout=30000
                        )
                        history = await read_json(history_response)
                        record(
                            "authenticated payroll history API loads",
                            history_response.status == 200 and isinstance(history.get("runs"), list),
                            f"HTTP {history_response.status}",
                        )

                        advances_response = await context.request.get(
                            BASE_URL + "/api/v1/payroll/advances", timeout=30000
                        )
                        advances = await read_json(advances_response)
                        record(
                            "authenticated advances API loads",
                            advances_response.status == 200 and isinstance(advances.get("advances"), list),
                            f"HTTP {advances_response.status}",
                        )

                        # Cross-check related HR modules against the same synthetic roster.
                        try:
                            leave_response = await context.request.get(
                                BASE_URL + "/api/v1/leave",
                                timeout=45000,
                            )
                            leave_payload = await read_json(leave_response)
                            leave_items = leave_payload.get("leaveRequests") if isinstance(leave_payload, dict) else None
                            leave_items = leave_items if isinstance(leave_items, list) else []
                            demo_leaves = [
                                item for item in leave_items
                                if str((item.get("employee") or {}).get("empCode") or "").startswith("DEMO-")
                                and str(item.get("reason") or "").startswith("DEMO-SEED-20261022")
                            ]
                            leave_statuses = {}
                            for item in demo_leaves:
                                status = str(item.get("status") or "")
                                leave_statuses[status] = leave_statuses.get(status, 0) + 1
                            record(
                                "leave API returns seeded approved and pending requests",
                                leave_response.status == 200
                                and len(demo_leaves) == 16
                                and leave_statuses.get("Approved") == 12
                                and leave_statuses.get("Pending") == 4,
                                f"HTTP {leave_response.status}, demo_requests={len(demo_leaves)}, statuses={leave_statuses}",
                            )
                            await leave_response.dispose()
                        except Exception as exc:
                            record("leave API returns seeded approved and pending requests", False, str(exc)[:250])

                        try:
                            shifts_response = await context.request.get(
                                BASE_URL + "/api/v1/shifts",
                                timeout=30000,
                            )
                            shifts_payload = await read_json(shifts_response)
                            shift_items = shifts_payload.get("shifts") if isinstance(shifts_payload, dict) else None
                            shift_items = shift_items if isinstance(shift_items, list) else []
                            business_shift = next(
                                (item for item in shift_items if item.get("name") == "Regular Business Hours"),
                                None,
                            )
                            record(
                                "shift API returns the business-hour schedule",
                                shifts_response.status == 200
                                and business_shift is not None
                                and isinstance(business_shift.get("days"), dict)
                                and sum(
                                    1 for day in business_shift.get("days", {}).values()
                                    if isinstance(day, dict) and day.get("working") is True
                                ) >= 5,
                                f"HTTP {shifts_response.status}, shifts={len(shift_items)}, business_shift_found={business_shift is not None}",
                            )
                            await shifts_response.dispose()
                        except Exception as exc:
                            record("shift API returns assigned business-hour policy", False, str(exc)[:250])

                        try:
                            report_response = await context.request.get(
                                BASE_URL + "/api/v1/reports/summary?start=2026-08-01&end=2026-09-30",
                                timeout=60000,
                            )
                            report_payload = await read_json(report_response)
                            report_rows = report_payload.get("rows") if isinstance(report_payload, dict) else None
                            report_rows = report_rows if isinstance(report_rows, list) else []
                            demo_report_rows = [
                                item for item in report_rows
                                if str(item.get("empCode") or "").startswith("DEMO-")
                            ]
                            report_data_ok = (
                                report_response.status == 200
                                and isinstance(report_payload, dict)
                                and len(demo_report_rows) == 20
                                and all(
                                    all(key in item for key in ("daysPresent", "daysAbsent", "daysLate", "lateMinutes", "earlyLeaveMinutes", "overtimeHours", "daysLeave", "totalHours"))
                                    for item in demo_report_rows
                                )
                                and any(float(item.get("totalHours") or 0) > 0 for item in demo_report_rows)
                                and any(float(item.get("daysAbsent") or 0) > 0 for item in demo_report_rows)
                                and any(float(item.get("daysLate") or 0) > 0 for item in demo_report_rows)
                                and any(float(item.get("overtimeHours") or 0) > 0 for item in demo_report_rows)
                            )
                            record(
                                "two-month attendance report has metrics for all 20 demo employees",
                                report_data_ok,
                                f"HTTP {report_response.status}, demo_rows={len(demo_report_rows)}",
                            )
                            await report_response.dispose()
                        except Exception as exc:
                            record("two-month attendance report has metrics for all 20 demo employees", False, str(exc)[:250])

                        # Read recent synthetic punches from the app API. This endpoint
                        # does not regenerate attendance or write records.
                        try:
                            punches_response = await context.request.get(
                                BASE_URL + "/api/v1/attendance/punches?limit=200",
                                timeout=30000,
                            )
                            punches_payload = await read_json(punches_response)
                            punch_items = (
                                punches_payload.get("punches") or punches_payload.get("data")
                                if isinstance(punches_payload, dict) else punches_payload
                            )
                            punch_items = punch_items if isinstance(punch_items, list) else []
                            synthetic_punches = [
                                item for item in punch_items
                                if str(item.get("external_event_id") or item.get("externalEventId") or "").startswith("DEMO:")
                                and str(item.get("verify_mode") or item.get("verifyMode") or "") == "manual_web"
                            ]
                            record(
                                "attendance API exposes synthetic test punches",
                                punches_response.status == 200 and len(synthetic_punches) > 0,
                                f"HTTP {punches_response.status}, synthetic_punches_in_latest_200={len(synthetic_punches)}",
                            )
                            await punches_response.dispose()
                        except Exception as exc:
                            record("attendance API exposes synthetic test punches", False, str(exc)[:250])

                        # Exercise attendance materialization on historical dates through
                        # the live API. It must return only employees hired by that date and
                        # preserve the synthetic status mix without touching payroll approvals.
                        attendance_cases = [
                            (
                                "2026-08-22",
                                {"Absent", "Late", "Early Leave", "Late + Early Leave", "Half Day", "Incomplete / Missing Punch", "Present"},
                                "August Saturday shift-day includes all core attendance statuses",
                            ),
                            (
                                "2026-08-19",
                                {"On Leave"},
                                "August approved leave is reflected in daily attendance",
                            ),
                            (
                                "2026-08-15",
                                {"Holiday", "Present"},
                                "August holiday calendar distinguishes off and worked holiday",
                            ),
                            (
                                "2026-08-23",
                                {"Off", "Present"},
                                "August weekly off records distinguish rest day and overtime work",
                            ),
                            (
                                "2026-09-19",
                                {"Absent", "Late", "Early Leave", "Late + Early Leave", "Half Day", "Incomplete / Missing Punch", "Present"},
                                "September Saturday shift-day includes all core attendance statuses",
                            ),
                            (
                                "2026-09-29",
                                {"On Leave"},
                                "September approved leave is reflected in daily attendance",
                            ),
                            (
                                "2026-09-16",
                                {"Holiday", "Present"},
                                "September holiday calendar distinguishes off and worked holiday",
                            ),
                            (
                                "2026-09-27",
                                {"Off", "Present"},
                                "September weekly off records distinguish rest day and overtime work",
                            ),
                            (
                                "2026-09-30",
                                set(),
                                "historical records exclude the three employees hired in October",
                            ),
                        ]
                        for attendance_date, expected_statuses, label in attendance_cases:
                            try:
                                attendance_response = await context.request.get(
                                    BASE_URL + f"/api/v1/attendance?date={attendance_date}",
                                    timeout=60000,
                                )
                                attendance_payload = await read_json(attendance_response)
                                attendance_rows = (
                                    attendance_payload.get("attendance")
                                    if isinstance(attendance_payload, dict) else None
                                )
                                attendance_rows = attendance_rows if isinstance(attendance_rows, list) else []
                                employee_codes = {
                                    str((row.get("employee") or {}).get("empCode") or "")
                                    for row in attendance_rows
                                }
                                statuses = {str(row.get("status") or "") for row in attendance_rows}
                                demo_codes = {code for code in employee_codes if code.startswith("DEMO-")}
                                overtime_values = [
                                    int(
                                        row.get("overtime_minutes")
                                        if row.get("overtime_minutes") is not None
                                        else row.get("overtimeMinutes") or 0
                                    )
                                    for row in attendance_rows
                                ]
                                break_values = [
                                    int(
                                        row.get("break_minutes")
                                        if row.get("break_minutes") is not None
                                        else row.get("breakMinutes") or 0
                                    )
                                    for row in attendance_rows
                                ]
                                row_count_ok = (
                                    attendance_response.status == 200
                                    and isinstance(attendance_payload, dict)
                                    and attendance_payload.get("total") == 20
                                    and len(attendance_rows) == 20
                                    and len(demo_codes) == 20
                                    and all(code in employee_codes for code in expected_codes)
                                    and not any(code.startswith("EMP-") for code in employee_codes)
                                )
                                statuses_ok = expected_statuses.issubset(statuses)
                                extra_ok = True
                                extra_details = ""
                                if attendance_date in ("2026-08-22", "2026-09-19"):
                                    extra_ok = any(value > 0 for value in overtime_values) and any(value > 0 for value in break_values)
                                    extra_details = f", overtime_rows={sum(value > 0 for value in overtime_values)}, break_rows={sum(value > 0 for value in break_values)}"
                                record(
                                    f"attendance {attendance_date}: {label}",
                                    row_count_ok and statuses_ok and extra_ok,
                                    f"HTTP {attendance_response.status}, rows={len(attendance_rows)}, demo={len(demo_codes)}, statuses={','.join(sorted(statuses))}{extra_details}",
                                )
                                await attendance_response.dispose()
                            except Exception as exc:
                                record(f"attendance {attendance_date}: {label}", False, str(exc)[:250])

                        # Validate the second month independently; the primary suite above
                        # checks September calculations and preflight shape.
                        try:
                            august_response = await context.request.get(
                                BASE_URL + "/api/v1/payroll?month=2026-08",
                                timeout=60000,
                            )
                            august_payload = await read_json(august_response)
                            august_rows = august_payload.get("rows") if isinstance(august_payload, dict) else None
                            august_ok = (
                                august_response.status == 200
                                and isinstance(august_rows, list)
                                and len(august_rows) >= 20
                                and august_payload.get("month") == "2026-08"
                                and isinstance(august_payload.get("rules") or august_payload.get("ruleSnapshot"), dict)
                            )
                            record(
                                "August payroll preview includes company-scale roster",
                                august_ok,
                                f"HTTP {august_response.status}, rows={len(august_rows) if isinstance(august_rows, list) else 'invalid'}",
                            )
                            august_calculation_errors = []
                            august_rules = (
                                august_payload.get("rules") or august_payload.get("ruleSnapshot") or {}
                            ) if isinstance(august_payload, dict) else {}
                            august_rounding = Decimal(str(
                                (august_rules.get("salary") or {}).get("finalRounding", "1")
                            ))
                            if august_rounding <= 0:
                                august_rounding = Decimal("0.01")
                            if isinstance(august_rows, list):
                                for idx, row in enumerate(august_rows):
                                    try:
                                        gross = Decimal(str(row["grossSalary"]))
                                        deductions = Decimal(str(row["totalDeductions"]))
                                        net = Decimal(str(row["finalSalary"]))
                                        advance = Decimal(str(row.get("advanceDeduction") or 0))
                                        scheduled_advance = Decimal(str(row.get("scheduledAdvanceDeduction") or 0))
                                        attendance_deductions = Decimal(str(row.get("attendanceDeductions") or 0))
                                        statutory = Decimal(str(row.get("statutoryDeductions") or 0))
                                        expected = (
                                            max(Decimal("0"), gross - deductions) / august_rounding
                                        ).quantize(Decimal("1"), rounding=ROUND_HALF_UP) * august_rounding
                                        net_before_advance = max(
                                            Decimal("0"), gross - attendance_deductions - statutory
                                        )
                                        if gross < 0 or deductions < 0 or net < 0:
                                            august_calculation_errors.append(f"row {idx + 1} negative total")
                                        if abs(net - expected) > Decimal("0.02"):
                                            august_calculation_errors.append(f"row {idx + 1} net mismatch")
                                        if advance < 0 or advance > scheduled_advance + Decimal("0.02"):
                                            august_calculation_errors.append(f"row {idx + 1} advance cap mismatch")
                                        if advance > net_before_advance + Decimal("0.02"):
                                            august_calculation_errors.append(f"row {idx + 1} advance exceeds net")
                                    except Exception:
                                        august_calculation_errors.append(f"row {idx + 1} missing/nonnumeric payroll totals")
                            record(
                                "August payroll calculation and advance-recovery invariants",
                                august_ok and isinstance(august_rows, list) and len(august_rows) > 0 and not august_calculation_errors,
                                f"checked_rows={len(august_rows) if isinstance(august_rows, list) else 0}, issues={len(august_calculation_errors)}" + (f"; first_issue={august_calculation_errors[0]}" if august_calculation_errors else ""),
                            )
                            august_checks_response = await context.request.get(
                                BASE_URL + "/api/v1/payroll/checks?month=2026-08",
                                timeout=60000,
                            )
                            august_checks = await read_json(august_checks_response)
                            august_checks_shape = (
                                august_checks_response.status == 200
                                and isinstance(august_checks, dict)
                                and isinstance(august_checks.get("hardBlocks"), list)
                                and isinstance(august_checks.get("warnings"), list)
                                and isinstance(august_checks.get("canFinalize"), bool)
                                and isinstance(august_checks.get("requiresAcknowledgement"), bool)
                            )
                            record(
                                "August payroll preflight API loads",
                                august_checks_shape,
                                f"HTTP {august_checks_response.status}",
                            )
                            await august_response.dispose()
                            await august_checks_response.dispose()
                        except Exception as exc:
                            record("August payroll preview and preflight APIs load", False, str(exc)[:250])

                        # These are intentional non-writing requests. The server
                        # validates the month/empty selection and returns 400
                        # before opening a transaction or updating any records.
                        validation_cases = [
                            (
                                "PUT",
                                "/api/v1/payroll/approve",
                                {"month": MONTH, "employeeIds": [], "status": "Ready"},
                                "approval rejects an empty employee selection",
                                400,
                            ),
                            (
                                "PUT",
                                "/api/v1/payroll/approve",
                                {"month": "2099-01", "employeeIds": [], "status": "Ready"},
                                "approval rejects future pay periods",
                                400,
                            ),
                            (
                                "POST",
                                "/api/v1/payroll/run",
                                {"month": "2099-01"},
                                "finalization rejects future pay periods before writes",
                                400,
                            ),
                        ]
                        for method, endpoint, payload, label, expected_status in validation_cases:
                            try:
                                response = await context.request.fetch(
                                    BASE_URL + endpoint,
                                    method=method,
                                    headers={"Content-Type": "application/json"},
                                    data=payload,
                                    timeout=30000,
                                )
                                details = f"HTTP {response.status}"
                                passed = response.status == expected_status
                                if not passed:
                                    body = await read_json(response)
                                    details += f", response_error={str(body.get('error', ''))[:120]}"
                                record(label, passed, details)
                                await response.dispose()
                            except Exception as exc:
                                record(label, False, str(exc))
                    else:
                        skip("authenticated payroll data checks", "Test identity is not Owner/Admin; no business data was changed.")
            except Exception as exc:
                record("authenticated payroll test session completes", False, str(exc)[:300])
            finally:
                await auth_page.close()

        await context.close()
        await browser.close()

    print("\nPlaywright smoke-test summary:")
    for name, passed, details in results:
        print(f"  {'PASS' if passed else 'FAIL'}  {name}" + (f" — {details}" if details else ""))
    for name, details in skips:
        print(f"  SKIP  {name}" + (f" — {details}" if details else ""))
    if failures:
        raise SystemExit(f"{len(failures)} Playwright smoke test(s) failed: {', '.join(failures)}")
    print(f"All {len(results)} executed Playwright assertions passed; {len(skips)} check group(s) skipped.")


if __name__ == "__main__":
    asyncio.run(main())

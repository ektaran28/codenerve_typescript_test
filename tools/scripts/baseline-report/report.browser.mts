import assert from "node:assert/strict";
import fs from "node:fs";
import {
    after,
    before,
    describe,
    test,
    type TestContext,
} from "node:test";
import {
    type Browser,
    chromium,
} from "playwright";
import { renderHtml } from "./html.mts";
import type { Report } from "./model.mts";
import { parseOptions } from "./options.mts";
import { parsePolicy } from "./policy.mts";
import { buildReport } from "./report.mts";
import {
    baseline,
    catalog,
    diagnostic,
    sampleCatalog,
} from "./testing.mts";

const executablePath = [
    process.env.BASELINE_REPORT_BROWSER,
    chromium.executablePath(),
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
].find((candidate): candidate is string => candidate !== undefined && fs.existsSync(candidate));

function sampleReport(): Report {
    return buildReport(sampleCatalog(), undefined, parseOptions([], "/root")).report;
}

describe("offline baseline HTML report", { skip: executablePath === undefined }, () => {
    let browser: Browser;
    before(async () => {
        browser = await chromium.launch({ executablePath, headless: true });
    });
    after(async () => {
        await browser?.close();
    });

    async function openReport(context: TestContext, report = sampleReport()) {
        const page = await browser.newPage();
        context.after(async () => {
            await page.close();
        });
        const errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        context.after(() => {
            assert.deepEqual(errors, []);
        });
        await page.route("**/*", route => route.abort());
        await page.setContent(renderHtml(report));
        await page.waitForFunction(() => document.getElementById("count")?.textContent !== "");
        return page;
    }

    test("renders the diagnostic table with working CSP", async context => {
        const page = await openReport(context);
        assert.equal(await page.locator("#rows tr").count(), 5);
        assert.equal(await page.locator("#count").textContent(), "5 matching rows");
        assert.equal(await page.locator("#position").textContent(), "Page 1 of 1");
        assert.equal(await page.locator("#previous").isDisabled(), true);
        assert.equal(await page.locator("#next").isDisabled(), true);
    });

    test("searches all message text including multiline details", async context => {
        const value = sampleReport();
        value.diagnostics[0]!.message += "\n  unique continuation marker";
        const page = await openReport(context, value);
        await page.locator("#search").fill("unique continuation marker");
        assert.equal(await page.locator("#rows tr").count(), 1);
        assert.equal(await page.locator("#count").textContent(), "1 matching rows");
    });

    test("category and suite filters intersect", async context => {
        const page = await openReport(context);
        await page.locator("#category").selectOption("error");
        assert.equal(await page.locator("#rows tr").count(), 3);
        await page.locator("#suite").selectOption("compiler");
        assert.equal(await page.locator("#rows tr").count(), 2);
        await page.locator("#search").fill("missing");
        assert.equal(await page.locator("#rows tr").count(), 1);
    });

    test("empty search results have a visible explanation", async context => {
        const page = await openReport(context);
        await page.locator("#search").fill("not-found-in-any-diagnostic");
        assert.equal(await page.locator("#rows tr").count(), 0);
        assert.equal(await page.locator("#empty").isVisible(), true);
        assert.equal(await page.locator("#position").textContent(), "Page 1 of 1");
    });

    test("reset clears search and category filters", async context => {
        const page = await openReport(context);
        await page.locator("#category").selectOption("warning");
        await page.locator("#search").fill("unused");
        assert.equal(await page.locator("#rows tr").count(), 1);
        await page.locator("#reset").click();
        assert.equal(await page.locator("#search").inputValue(), "");
        assert.equal(await page.locator("#category").inputValue(), "");
        assert.equal(await page.locator("#rows tr").count(), 5);
    });

    test("row details preserve multiline text and related information", async context => {
        const value = sampleReport();
        value.diagnostics[0]!.related.push("declared in other.ts");
        const page = await openReport(context, value);
        await page.locator("#rows tr").first().click();
        assert.equal(await page.locator("#details").isVisible(), true);
        assert.match((await page.locator("#details").textContent())!, /declared in other.ts/);
        assert.equal(await page.locator("#rows tr").first().getAttribute("aria-selected"), "true");
    });

    test("keyboard selection opens details and Escape closes them", async context => {
        const page = await openReport(context);
        await page.locator("#rows tr").first().focus();
        await page.keyboard.press("Enter");
        assert.equal(await page.locator("#details").isVisible(), true);
        await page.keyboard.press("Escape");
        assert.equal(await page.locator("#details").isVisible(), false);
    });

    test("slash shortcut focuses search outside text controls", async context => {
        const page = await openReport(context);
        await page.locator("h1").click();
        await page.keyboard.press("/");
        assert.equal(await page.locator("#search").evaluate(element => element === document.activeElement), true);
    });

    test("group view has counts and disables diagnostic-only filters", async context => {
        const page = await openReport(context);
        await page.locator("#view").selectOption("groups");
        assert.equal(await page.locator("#rows tr").count(), 4);
        assert.equal(await page.locator("#category").isDisabled(), true);
        assert.equal(await page.locator("#suite").isDisabled(), true);
        assert.match((await page.locator("#columns").textContent())!, /Diagnostics/);
    });

    test("reports without comparisons hide comparison-only views", async context => {
        const page = await openReport(context);
        assert.equal(await page.locator('#view option[value="added"]').count(), 0);
        assert.equal(await page.locator('#view option[value="removed"]').count(), 0);
        assert.equal(await page.locator('#view option[value="changes"]').count(), 0);
    });

    test("comparison views show added and removed diagnostic occurrences", async context => {
        const old = catalog([baseline("a", [diagnostic({ message: "old" })])]);
        const current = catalog([baseline("a", [diagnostic({ message: "new" })])]);
        const { report } = buildReport(current, old, parseOptions(["--compare", "/old"], "/new"));
        const page = await openReport(context, report);
        await page.locator("#view").selectOption("added");
        assert.equal(await page.locator("#rows tr").count(), 1);
        assert.match((await page.locator("#rows").textContent())!, /new/);
        await page.locator("#view").selectOption("removed");
        assert.match((await page.locator("#rows").textContent())!, /old/);
    });

    test("issue view exposes parsing diagnostics", async context => {
        const value = sampleReport();
        value.issues.push({ baseline: "broken.errors.txt", line: 4, severity: "error", message: "cannot parse header" });
        const page = await openReport(context, value);
        assert.match((await page.locator(".notice").textContent())!, /1 parsing or scanning issues/);
        await page.locator("#view").selectOption("issues");
        assert.equal(await page.locator("#rows tr").count(), 1);
        assert.match((await page.locator("#rows").textContent())!, /cannot parse header/);
    });

    test("pagination traverses the full data set and responds to page size", async context => {
        const source = catalog([baseline("large.errors.txt", Array.from({ length: 121 }, (_, index) => diagnostic({ line: index + 1, message: `diagnostic ${index + 1}` })))]);
        const { report } = buildReport(source, undefined, parseOptions([], "/root"));
        const page = await openReport(context, report);
        assert.equal(await page.locator("#rows tr").count(), 50);
        await page.locator("#next").click();
        assert.equal(await page.locator("#position").textContent(), "Page 2 of 3");
        await page.locator("#next").click();
        assert.equal(await page.locator("#rows tr").count(), 21);
        assert.equal(await page.locator("#next").isDisabled(), true);
        await page.locator("#previous").click();
        assert.equal(await page.locator("#position").textContent(), "Page 2 of 3");
        await page.locator("#page-size").selectOption("100");
        assert.equal(await page.locator("#rows tr").count(), 100);
        assert.equal(await page.locator("#position").textContent(), "Page 1 of 2");
    });

    test("numeric column sorting uses numeric order and toggles direction", async context => {
        const page = await openReport(context);
        const heading = page.locator("#columns th").first();
        const button = heading.locator("button");
        await button.click();
        assert.equal(await page.locator("#rows tr").first().locator("td").first().textContent(), "TS2304");
        assert.equal(await heading.getAttribute("aria-sort"), "ascending");
        await button.click();
        assert.equal(await page.locator("#rows tr").first().locator("td").first().textContent(), "TS9001");
        assert.equal(await heading.getAttribute("aria-sort"), "descending");
    });

    test("untrusted diagnostic text cannot create markup or execute scripts", async context => {
        const payload = '</script><img src=x onerror="window.reviewInjected=true"><script>window.reviewInjected=true</script>';
        const source = catalog([baseline("hostile.errors.txt", [diagnostic({ message: payload })])]);
        const { report } = buildReport(source, undefined, parseOptions(["--title", payload], "/root"));
        const page = await openReport(context, report);
        assert.equal(await page.locator("img").count(), 0);
        assert.equal(await page.locator("h1").textContent(), payload);
        assert.equal(await page.evaluate(() => Object.hasOwn(window, "reviewInjected")), false);
        await page.locator("#rows tr").first().click();
        assert.ok((await page.locator("#details").textContent())?.includes(payload));
    });

    test("suppressed view shows audit details and supports category filtering", async context => {
        const configured = parsePolicy(JSON.stringify({
            version: 1,
            rules: [
                { id: "known", reason: "Tracked assignment behavior", codes: [2322] },
            ],
        }));
        const options = parseOptions(["--policy", "policy.json", "--policy-date", "2026-12-18"], "/root");
        const { report } = buildReport(sampleCatalog(), undefined, options, configured);
        const page = await openReport(context, report);
        assert.equal(await page.locator("#rows tr").count(), 3);
        assert.match((await page.locator(".metrics").textContent())!, /2Suppressed diagnostics/);
        await page.locator("#view").selectOption("suppressed");
        assert.equal(await page.locator("#rows tr").count(), 2);
        await page.locator("#category").selectOption("error");
        assert.equal(await page.locator("#rows tr").count(), 2);
        await page.locator("#rows tr").first().click();
        assert.match((await page.locator("#details").textContent())!, /Suppressed by known: Tracked assignment behavior/);
    });

    test("suppressed-only suites remain available in HTML filters", async context => {
        const configured = parsePolicy(JSON.stringify({
            version: 1,
            rules: [
                { id: "all-compiler", reason: "Tracked compiler diagnostics", baselines: ["compiler/**"] },
            ],
        }));
        const { report } = buildReport(sampleCatalog(), undefined, parseOptions(["--policy", "a.json"], "/root"), configured);
        const page = await openReport(context, report);
        await page.locator("#view").selectOption("suppressed");
        await page.locator("#suite").selectOption("compiler");
        assert.equal(await page.locator("#rows tr").count(), 3);
        await page.locator("#category").selectOption("warning");
        assert.equal(await page.locator("#rows tr").count(), 1);
    });

    test("suppression reasons remain text even when they contain markup", async context => {
        const configured = parsePolicy(JSON.stringify({
            version: 1,
            rules: [
                { id: "known", reason: '<img src=x onerror="window.policyInjected=true">', codes: [2322] },
            ],
        }));
        const { report } = buildReport(sampleCatalog(), undefined, parseOptions(["--policy", "a.json"], "/root"), configured);
        const page = await openReport(context, report);
        await page.locator("#view").selectOption("suppressed");
        await page.locator("#rows tr").first().click();
        assert.equal(await page.locator("img").count(), 0);
        assert.equal(await page.evaluate(() => Object.hasOwn(window, "policyInjected")), false);
        assert.match((await page.locator("#details").textContent())!, /<img src=x/);
    });

    test("an empty catalog initializes all controls without script errors", async context => {
        const { report } = buildReport(catalog([]), undefined, parseOptions([], "/root"));
        const page = await openReport(context, report);
        assert.equal(await page.locator("#count").textContent(), "0 matching rows");
        assert.equal(await page.locator("#empty").isVisible(), true);
        await page.locator("#view").selectOption("groups");
        assert.equal(await page.locator("#rows tr").count(), 0);
    });
});

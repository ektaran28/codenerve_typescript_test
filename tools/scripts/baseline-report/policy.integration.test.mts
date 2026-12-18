import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { runCLI } from "./main.mts";
import { parseOptions } from "./options.mts";
import { parsePolicy } from "./policy.mts";
import {
    renderCsv,
    renderJson,
    renderText,
} from "./render.mts";
import { buildReport } from "./report.mts";
import { createSarif } from "./sarif.mts";
import {
    baseline,
    catalog,
    diagnostic,
    sampleCatalog,
    temporaryDirectory,
    writeFixture,
} from "./testing.mts";

const policyContent = JSON.stringify({
    version: 1,
    rules: [
        { id: "known-assignment", reason: "Tracked assignment behavior", codes: [2322] },
    ],
});
const configured = parsePolicy(policyContent);

function options(args: string[] = []) {
    return parseOptions(["--policy", "policy.json", "--policy-date", "2026-12-18", ...args], "/current");
}

test("reports apply policies after query selection and retain suppression audits", () => {
    const { report } = buildReport(sampleCatalog(), undefined, options(["--query", "suite:compiler"]), configured);
    assert.equal(report.summary.diagnostics, 2);
    assert.equal(report.policy?.suppressed.length, 1);
    assert.equal(report.policy?.suppressed[0]?.diagnostic.code, 2322);
    assert.equal(report.policy?.date, "2026-12-18");
    assert.equal(report.policy?.previousSuppressed, 0);
    assert.equal(report.policy?.rules[0]?.matched, 1);
});

test("comparisons apply the same policy to both old and new inputs", () => {
    const old = catalog([baseline("a", [diagnostic(), diagnostic({ code: 2304 })])]);
    const current = catalog([baseline("a", [diagnostic(), diagnostic(), diagnostic({ code: 2304 })])]);
    const { report, exitCode } = buildReport(current, old, options(["--compare", "/old", "--fail-on-regression"]), configured);
    assert.equal(report.comparison?.before, 1);
    assert.equal(report.comparison?.after, 1);
    assert.equal(report.comparison?.added.length, 0);
    assert.equal(report.policy?.previousSuppressed, 1);
    assert.equal(report.policy?.suppressed.length, 2);
    assert.equal(exitCode, 0);
});

test("regression budgets still apply to unsuppressed additions", () => {
    const current = catalog([baseline("a", [diagnostic(), diagnostic({ code: 2304 })])]);
    const result = buildReport(current, catalog([]), options(["--compare", "/old", "--budget", "total=0"]), configured);
    assert.equal(result.exitCode, 1);
    assert.equal(result.report.comparison?.added.length, 1);
    assert.equal(result.report.comparison?.added[0]?.code, 2304);
    assert.equal(result.report.policy?.suppressed.length, 1);
});

test("empty policies retain a complete audit without changing diagnostic counts", () => {
    const empty = parsePolicy('{"version":1,"rules":[]}');
    const result = buildReport(sampleCatalog(), undefined, options(), empty);
    assert.equal(result.report.summary.diagnostics, 5);
    assert.deepEqual(result.report.policy?.suppressed, []);
    assert.deepEqual(result.report.policy?.rules, []);
});

test("reports without policies omit the optional policy property", () => {
    const result = buildReport(sampleCatalog(), undefined, parseOptions([], "/root"));
    assert.equal(Object.hasOwn(result.report, "policy"), false);
});

test("parse and scan issues cannot be hidden by suppression rules", () => {
    const current = sampleCatalog();
    current.issues.push({ baseline: "broken", line: 1, severity: "error", message: "Parsing failed" });
    const result = buildReport(current, undefined, options(["--strict"]), configured);
    assert.equal(result.exitCode, 2);
    assert.equal(result.report.issues.length, 1);
});

test("JSON output retains suppressed diagnostic details and reasons", () => {
    const result = buildReport(sampleCatalog(), undefined, options(), configured);
    const json = JSON.parse(renderJson(result.report));
    assert.equal(json.diagnostics.length, 3);
    assert.equal(json.policy.suppressed.length, 2);
    assert.equal(json.policy.suppressed[0].ruleId, "known-assignment");
    assert.equal(json.policy.suppressed[0].reason, "Tracked assignment behavior");
    assert.equal(json.policy.suppressed[0].diagnostic.code, 2322);
});

test("text output includes active and expired rule counts and reasons", () => {
    const expired = parsePolicy(JSON.stringify({
        version: 1,
        rules: [
            { id: "past", reason: "Old policy", codes: [2304], expires: "2026-12-17" },
            { id: "active", reason: "Tracked policy", codes: [2322] },
        ],
    }));
    const output = renderText(buildReport(sampleCatalog(), undefined, options(), expired).report);
    assert.match(output, /Suppression policy \(2026-12-18\)/);
    assert.match(output, /2 current and 0 previous diagnostics suppressed/);
    assert.match(output, /expired/);
    assert.match(output, /Tracked policy/);
});

test("CSV records kept and suppressed diagnostics in a rectangular table", () => {
    const { report } = buildReport(sampleCatalog(), undefined, options(), configured);
    const output = renderCsv(report);
    const lines = output.trim().split("\r\n");
    assert.equal(lines.length, 6);
    assert.ok(lines[0]?.endsWith("policyRule,policyReason"));
    assert.equal(lines.filter(line => line.startsWith("suppressed,")).length, 2);
    assert.match(output, /known-assignment,Tracked assignment behavior/);
    assert.equal(lines.filter(line => line.startsWith("current,")).length, 3);
});

test("CSV escapes untrusted suppression reasons through the normal cell encoder", () => {
    const unusual = parsePolicy(JSON.stringify({ version: 1, rules: [{ id: "known", reason: '=formula("x")', codes: [2322] }] }));
    const output = renderCsv(buildReport(sampleCatalog(), undefined, options(), unusual).report);
    assert.match(output, /'\=formula/);
    assert.match(output, /""x""/);
});

test("SARIF keeps suppressed results with external justifications", () => {
    const { report } = buildReport(sampleCatalog(), undefined, options(), configured);
    const run = createSarif(report).runs[0]!;
    assert.equal(run.results.length, 5);
    const suppressed = run.results.filter(result => result.suppressions !== undefined);
    assert.equal(suppressed.length, 2);
    assert.equal(suppressed[0]?.suppressions?.[0]?.kind, "external");
    assert.equal(suppressed[0]?.suppressions?.[0]?.status, "accepted");
    assert.match(suppressed[0]!.suppressions![0]!.justification, /known-assignment/);
    for (const result of run.results) assert.equal(run.tool.driver.rules[result.ruleIndex]?.id, result.ruleId);
});

test("policy dates are optional, validated, and require a policy file", () => {
    assert.equal(parseOptions(["--policy", "a.json"], "/root").policyDate, undefined);
    assert.equal(options().policyDate, "2026-12-18");
    assert.throws(() => parseOptions(["--policy-date", "2026-12-18"], "/root"), /requires --policy/);
    assert.throws(() => parseOptions(["--policy", "a.json", "--policy-date", "2026-02-29"], "/root"), /Invalid policy date/);
    assert.throws(() => parseOptions(["--policy", "a.json", "--policy", "b.json"], "/root"), /Duplicate option/);
});

test("evaluation defaults to the current UTC calendar date", () => {
    const result = buildReport(sampleCatalog(), undefined, parseOptions(["--policy", "a.json"], "/root"), configured);
    assert.match(result.report.policy!.date, /^\d{4}-\d{2}-\d{2}$/);
    assert.equal(result.report.policy?.date, new Date().toISOString().slice(0, 10));
});

test("CLI loads policy files, saves unfiltered snapshots, and emits audit data", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "compiler/a.errors.txt", "a.ts(1,1): error TS2322: Assignment error.\na.ts(2,1): error TS2304: Missing name.");
    const policy = await writeFixture(root, "policy.json", policyContent);
    const snapshot = path.join(root, "snapshot.json");
    let stdout = "";
    let stderr = "";
    const code = await runCLI(["--policy", policy, "--policy-date", "2026-12-18", "--format", "json", "--save-snapshot", snapshot], {
        defaultRoot: root,
        stdout: text => {
            stdout += text;
        },
        stderr: text => {
            stderr += text;
        },
    });
    assert.equal(code, 0);
    assert.equal(stderr, "");
    assert.equal(JSON.parse(stdout).summary.diagnostics, 1);
    assert.equal(JSON.parse(stdout).policy.suppressed.length, 1);
    assert.equal(JSON.parse(await fs.readFile(snapshot, "utf8")).baselines[0].diagnostics.length, 2);
});

test("CLI rejects a malformed policy before generating output", async context => {
    const root = await temporaryDirectory(context);
    const policy = await writeFixture(root, "policy.json", '{"version":1,"rules":[{"id":"oops"}]}');
    let stdout = "";
    let stderr = "";
    const code = await runCLI(["--policy", policy], {
        defaultRoot: root,
        stdout: text => {
            stdout += text;
        },
        stderr: text => {
            stderr += text;
        },
    });
    assert.equal(code, 2);
    assert.equal(stdout, "");
    assert.match(stderr, /baseline-report:/);
});

test("CLI supports policies with each output format", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "a.errors.txt", "a.ts(1,1): error TS2322: Assignment error.");
    const policy = await writeFixture(root, "policy.json", policyContent);
    for (const format of ["text", "json", "csv", "html", "sarif"]) {
        let stdout = "";
        const code = await runCLI(["--policy", policy, "--format", format], {
            defaultRoot: root,
            stdout: text => {
                stdout += text;
            },
            stderr: () => {},
        });
        assert.equal(code, 0, format);
        assert.ok(stdout.length > 0, format);
    }
});

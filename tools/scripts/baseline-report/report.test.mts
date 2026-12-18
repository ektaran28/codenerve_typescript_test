import assert from "node:assert/strict";
import { test } from "node:test";
import { parseOptions } from "./options.mts";
import { buildReport } from "./report.mts";
import {
    baseline,
    catalog,
    diagnostic,
    sampleCatalog,
} from "./testing.mts";

test("report metadata records the selection and title", () => {
    const options = parseOptions(["--title", "My report", "--query", "code:2322", "--group", "suite"], "/root");
    const result = buildReport(sampleCatalog(), undefined, options);
    assert.equal(result.report.title, "My report");
    assert.equal(result.report.version, 1);
    assert.equal(result.report.query, "code:2322");
    assert.equal(result.report.group, "suite");
    assert.equal(result.report.summary.diagnostics, 2);
    assert.equal(result.exitCode, 0);
    assert.deepEqual(result.notices, []);
});

test("filters are applied symmetrically to both comparison inputs", () => {
    const previous = catalog([baseline("a", [diagnostic({ code: 2322 }), diagnostic({ code: 2304 })])]);
    const current = catalog([baseline("a", [diagnostic({ code: 2322 }), diagnostic({ code: 9999 })])]);
    const options = parseOptions(["--compare", "/old", "--query", "code:2322"], "/new");
    const result = buildReport(current, previous, options);
    assert.equal(result.report.comparison?.before, 1);
    assert.equal(result.report.comparison?.after, 1);
    assert.equal(result.report.comparison?.added.length, 0);
    assert.equal(result.report.comparison?.removed.length, 0);
});

test("regression exit status measures additions even with a flat net count", () => {
    const previous = catalog([baseline("a", [diagnostic({ message: "old" })])]);
    const current = catalog([baseline("a", [diagnostic({ message: "new" })])]);
    const options = parseOptions(["--compare", "/old", "--fail-on-regression"], "/new");
    const result = buildReport(current, previous, options);
    assert.equal(result.exitCode, 1);
    assert.match(result.notices[0]!, /1 added diagnostics/);
});

test("removals alone do not trigger regression exit status", () => {
    const previous = catalog([baseline("a", [diagnostic()])]);
    const current = catalog([]);
    const options = parseOptions(["--compare", "/old", "--fail-on-regression"], "/new");
    assert.equal(buildReport(current, previous, options).exitCode, 0);
});

test("query-excluded additions do not trigger regression budgets", () => {
    const options = parseOptions(["--compare", "/old", "--query", "code:2322", "--budget", "total=0"], "/new");
    const current = catalog([baseline("a", [diagnostic({ code: 2304 })])]);
    const result = buildReport(current, catalog([]), options);
    assert.equal(result.exitCode, 0);
    assert.equal(result.report.diagnostics.length, 0);
});

test("strict parse failures take precedence over regression failures", () => {
    const current = catalog([baseline("a", [diagnostic()])]);
    current.issues.push({ baseline: "a", line: 1, severity: "warning", message: "parse warning" });
    const options = parseOptions(["--compare", "/old", "--strict", "--fail-on-regression"], "/new");
    const result = buildReport(current, catalog([]), options);
    assert.equal(result.exitCode, 2);
    assert.equal(result.notices.length, 2);
});

test("issues from both sides are retained even when query excludes all diagnostics", () => {
    const current = sampleCatalog();
    const previous = sampleCatalog();
    current.issues.push({ baseline: "new", line: 1, severity: "error", message: "new issue" });
    previous.issues.push({ baseline: "old", line: 2, severity: "warning", message: "old issue" });
    const options = parseOptions(["--compare", "/old", "--query", "code:9999", "--strict"], "/new");
    const result = buildReport(current, previous, options);
    assert.equal(result.exitCode, 2);
    assert.deepEqual(result.report.issues.map(issue => issue.message), ["old issue", "new issue"]);
});

test("non-strict reports expose issues without rejecting useful output", () => {
    const current = sampleCatalog();
    current.issues.push({ baseline: "a", line: 1, severity: "error", message: "issue" });
    const result = buildReport(current, undefined, parseOptions([], "/new"));
    assert.equal(result.exitCode, 0);
    assert.equal(result.report.issues.length, 1);
});

test("count and key ordering are configurable without truncating group data", () => {
    const options = parseOptions(["--sort", "key", "--limit", "1"], "/new");
    const result = buildReport(sampleCatalog(), undefined, options);
    assert.deepEqual(result.report.groups.map(group => group.key), ["TS2304", "TS2322", "TS6133", "TS9001"]);
    assert.equal(result.report.limit, 1);
    assert.equal(result.report.groups.length, 4);
});

test("ascending count sorting puts rare codes first", () => {
    const options = parseOptions(["--ascending"], "/new");
    const result = buildReport(sampleCatalog(), undefined, options);
    assert.equal(result.report.groups.at(-1)?.key, "TS2322");
});

test("location and whitespace comparison options reach identity matching", () => {
    const previous = catalog([baseline("a", [diagnostic({ line: 1, message: "first\n second" })])]);
    const current = catalog([baseline("a", [diagnostic({ line: 9, message: "first second" })])]);
    const options = parseOptions(["--compare", "/old", "--ignore-locations", "--ignore-whitespace"], "/new");
    const result = buildReport(current, previous, options);
    assert.equal(result.report.comparison?.unchanged, 1);
    assert.equal(result.report.comparison?.added.length, 0);
});

test("reports do not mutate catalog ordering or diagnostics", () => {
    const current = sampleCatalog();
    const copy = structuredClone(current);
    buildReport(current, current, parseOptions(["--compare", "/old", "--query", "code:2322"], "/new"));
    assert.deepEqual(current, copy);
});

test("an empty selection retains the catalog's baseline count", () => {
    const result = buildReport(sampleCatalog(), undefined, parseOptions(["--query", "code:99999"], "/new"));
    assert.equal(result.report.summary.baselines, 3);
    assert.equal(result.report.summary.emptyBaselines, 3);
    assert.equal(result.report.summary.diagnostics, 0);
    assert.deepEqual(result.report.groups, []);
});

test("budget violations produce one notice per exceeded scope", () => {
    const current = catalog([baseline("a", [diagnostic(), diagnostic()])]);
    const options = parseOptions(["--compare", "/old", "--budget", "total=1", "--budget", "TS2322=0"], "/new");
    const result = buildReport(current, catalog([]), options);
    assert.equal(result.exitCode, 1);
    assert.equal(result.notices.length, 2);
    assert.match(result.notices[0]!, /total/);
    assert.match(result.notices[1]!, /TS2322/);
});

test("invalid queries are surfaced before report construction completes", () => {
    const options = parseOptions(["--query", "unknown:value"], "/new");
    assert.throws(() => buildReport(sampleCatalog(), undefined, options), /Unknown field/);
});

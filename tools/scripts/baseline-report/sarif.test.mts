import assert from "node:assert/strict";
import { test } from "node:test";
import { parseOptions } from "./options.mts";
import { buildReport } from "./report.mts";
import {
    artifactUri,
    createSarif,
    renderSarif,
    sarifLevel,
} from "./sarif.mts";
import {
    baseline,
    catalog,
    diagnostic,
    sampleCatalog,
} from "./testing.mts";

test("exports baseline diagnostics with SARIF rules and physical baseline locations", () => {
    const { report } = buildReport(sampleCatalog(), undefined, parseOptions([], "/root"));
    const output = JSON.parse(renderSarif(report));
    assert.equal(output.version, "2.1.0");
    assert.equal(output.runs.length, 1);
    assert.equal(output.runs[0].results.length, 5);
    assert.equal(output.runs[0].tool.driver.rules.length, 4);
    const result = output.runs[0].results[0];
    assert.equal(result.ruleId, "TS2322");
    assert.equal(result.locations[0].physicalLocation.artifactLocation.uri, "compiler/assignment.errors.txt");
    assert.equal(result.locations[0].physicalLocation.region.startLine, 1);
});

test("SARIF rules are sorted numerically and results reference the right indices", () => {
    const source = catalog([baseline("a", [diagnostic({ code: 9000 }), diagnostic({ code: 99 }), diagnostic({ code: 1000 })])]);
    const { report } = buildReport(source, undefined, parseOptions([], "/root"));
    const run = createSarif(report).runs[0]!;
    assert.deepEqual(run.tool.driver.rules.map(rule => rule.id), ["TS99", "TS1000", "TS9000"]);
    for (const result of run.results) {
        assert.equal(run.tool.driver.rules[result.ruleIndex]?.id, result.ruleId);
    }
});

test("repeated diagnostics share rules and artifacts without losing occurrences", () => {
    const source = catalog([baseline("a", [diagnostic(), diagnostic()])]);
    const { report } = buildReport(source, undefined, parseOptions([], "/root"));
    const run = createSarif(report).runs[0]!;
    assert.equal(run.results.length, 2);
    assert.equal(run.tool.driver.rules.length, 1);
    assert.equal(run.artifacts.length, 1);
    assert.equal(run.results[0]?.locations[0]?.physicalLocation.artifactLocation.index, 0);
});

test("artifact URIs escape spaces, hashes, percent signs, and unicode", () => {
    assert.equal(artifactUri("compiler/a b#c%.errors.txt"), "compiler/a%20b%23c%25.errors.txt");
    assert.equal(artifactUri("compiler\\a.errors.txt"), "compiler/a.errors.txt");
    assert.equal(artifactUri("compiler/中文.errors.txt"), "compiler/%E4%B8%AD%E6%96%87.errors.txt");
});

test("SARIF severity maps suggestions and messages to notes", () => {
    assert.equal(sarifLevel("error"), "error");
    assert.equal(sarifLevel("warning"), "warning");
    assert.equal(sarifLevel("suggestion"), "note");
    assert.equal(sarifLevel("message"), "note");
});

test("rules use the strongest observed severity while results keep their own", () => {
    const source = catalog([baseline("a", [diagnostic({ category: "warning" }), diagnostic({ category: "error" })])]);
    const { report } = buildReport(source, undefined, parseOptions([], "/root"));
    const run = createSarif(report).runs[0]!;
    assert.equal(run.tool.driver.rules[0]?.defaultConfiguration.level, "error");
    assert.deepEqual(run.tool.driver.rules[0]?.properties.categories, ["error", "warning"]);
    assert.deepEqual(run.results.map(result => result.level).sort(), ["error", "warning"]);
});

test("comparison SARIF marks additions and removals with baseline states", () => {
    const old = catalog([baseline("a", [diagnostic({ message: "old" })])]);
    const current = catalog([baseline("a", [diagnostic({ message: "new" })])]);
    const { report } = buildReport(current, old, parseOptions(["--compare", "/old"], "/root"));
    const results = createSarif(report).runs[0]!.results;
    assert.deepEqual(results.map(result => result.baselineState), ["new", "absent"]);
    assert.deepEqual(results.map(result => result.message.text), ["new", "old"]);
});

test("ordinary SARIF results omit baseline state", () => {
    const { report } = buildReport(sampleCatalog(), undefined, parseOptions([], "/root"));
    for (const result of createSarif(report).runs[0]!.results) {
        assert.equal(Object.hasOwn(result, "baselineState"), false);
    }
});

test("SARIF physical locations point into baseline headers, not virtual source files", () => {
    const source = catalog([baseline("compiler/a.errors.txt", [diagnostic({ file: "/virtual/source.ts", line: 100, column: 20, headerLine: 3 })])]);
    const { report } = buildReport(source, undefined, parseOptions([], "/root"));
    const result = createSarif(report).runs[0]!.results[0]!;
    assert.equal(result.locations[0]?.physicalLocation.region.startLine, 3);
    assert.equal(result.properties.sourceFile, "/virtual/source.ts");
    assert.equal(result.properties.sourceLine, 100);
    assert.equal(result.properties.sourceColumn, 20);
});

test("global diagnostics get useful logical descriptions", () => {
    const source = catalog([baseline("global", [diagnostic({ file: undefined, line: undefined, column: undefined })])]);
    const { report } = buildReport(source, undefined, parseOptions([], "/root"));
    const result = createSarif(report).runs[0]!.results[0]!;
    assert.equal(result.locations[0]?.message.text, "Global diagnostic");
    assert.equal(result.properties.sourceFile, undefined);
});

test("SARIF fingerprints are stable and reflect changes to diagnostic identity", () => {
    const source = catalog([baseline("a", [diagnostic()])]);
    const changed = catalog([baseline("a", [diagnostic({ message: "changed" })])]);
    const options = parseOptions([], "/root");
    const first = createSarif(buildReport(source, undefined, options).report);
    const second = createSarif(buildReport(source, undefined, options).report);
    const third = createSarif(buildReport(changed, undefined, options).report);
    const fingerprint = first.runs[0]!.results[0]!.partialFingerprints["baselineDiagnostic/v1"];
    assert.match(fingerprint!, /^[0-9a-f]{64}$/);
    assert.equal(fingerprint, second.runs[0]!.results[0]!.partialFingerprints["baselineDiagnostic/v1"]);
    assert.notEqual(fingerprint, third.runs[0]!.results[0]!.partialFingerprints["baselineDiagnostic/v1"]);
});

test("scan issues are exported as tool execution notifications", () => {
    const { report } = buildReport(sampleCatalog(), undefined, parseOptions([], "/root"));
    report.issues.push({ baseline: "a", line: 2, severity: "error", message: "unable to parse" });
    const invocation = createSarif(report).runs[0]!.invocations[0]!;
    assert.equal(invocation.executionSuccessful, false);
    assert.equal(invocation.toolExecutionNotifications[0]?.level, "error");
    assert.equal(invocation.toolExecutionNotifications[0]?.message.text, "a:2: unable to parse");
});

test("warning-only reports remain successful SARIF invocations", () => {
    const { report } = buildReport(sampleCatalog(), undefined, parseOptions([], "/root"));
    report.issues.push({ baseline: "a", line: 2, severity: "warning", message: "warning" });
    assert.equal(createSarif(report).runs[0]!.invocations[0]?.executionSuccessful, true);
});

test("SARIF exports preserve title, query, related information, and base directory", () => {
    const source = catalog([baseline("a", [diagnostic({ related: ["declared elsewhere"] })])]);
    const { report } = buildReport(source, undefined, parseOptions(["--title", "Custom", "--query", "code:2322"], "/root"));
    const run = createSarif(report).runs[0]!;
    assert.equal(run.properties.title, "Custom");
    assert.equal(run.properties.query, "code:2322");
    assert.deepEqual(run.results[0]?.properties.relatedInformation, ["declared elsewhere"]);
    assert.ok(run.originalUriBaseIds.BASELINES?.uri.startsWith("file:"));
    assert.ok(run.originalUriBaseIds.BASELINES?.uri.endsWith("/"));
});

test("empty selections yield a valid empty SARIF run", () => {
    const { report } = buildReport(catalog([]), undefined, parseOptions([], "/root"));
    const run = createSarif(report).runs[0]!;
    assert.deepEqual(run.tool.driver.rules, []);
    assert.deepEqual(run.artifacts, []);
    assert.deepEqual(run.results, []);
    assert.equal(run.invocations[0]?.executionSuccessful, true);
});

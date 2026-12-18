import assert from "node:assert/strict";
import { test } from "node:test";
import {
    aggregate,
    groupKey,
    selectBaselines,
    sortDiagnostics,
    sortGroups,
    summarize,
} from "./aggregate.mts";
import {
    compareText,
    isCategory,
    suiteOf,
} from "./model.mts";
import {
    baseline,
    diagnostic,
    sampleCatalog,
} from "./testing.mts";

test("summary includes zero-diagnostic baselines in its distribution", () => {
    const summary = summarize(sampleCatalog().baselines);
    assert.equal(summary.baselines, 3);
    assert.equal(summary.emptyBaselines, 1);
    assert.equal(summary.diagnostics, 5);
    assert.equal(summary.sourceFiles, 3);
    assert.equal(summary.uniqueCodes, 4);
    assert.equal(summary.diagnosticsPerBaseline.count, 3);
    assert.equal(summary.diagnosticsPerBaseline.minimum, 0);
    assert.equal(summary.diagnosticsPerBaseline.maximum, 3);
    assert.equal(summary.diagnosticsPerBaseline.median, 2);
});

test("summary tracks every category with an explicit zero", () => {
    assert.deepEqual(summarize(sampleCatalog().baselines).categories, {
        error: 3,
        warning: 1,
        suggestion: 0,
        message: 1,
    });
    assert.deepEqual(summarize([]).categories, {
        error: 0,
        warning: 0,
        suggestion: 0,
        message: 0,
    });
});

test("groups record distinct source files and baselines", () => {
    const values = [
        diagnostic({ file: "a.ts", baseline: "first" }),
        diagnostic({ file: "a.ts", baseline: "first" }),
        diagnostic({ file: "b.ts", baseline: "second" }),
    ];
    const group = aggregate(values, "code")[0]!;
    assert.equal(group.count, 3);
    assert.equal(group.files, 2);
    assert.equal(group.baselines, 2);
    assert.deepEqual(group.codes, [2322]);
});

test("global diagnostics do not invent a source file", () => {
    const value = diagnostic({ file: undefined, line: undefined, column: undefined });
    const group = aggregate([value], "file")[0]!;
    assert.equal(group.key, "<global>");
    assert.equal(group.files, 0);
    assert.equal(groupKey(value, "file"), "<global>");
});

test("group samples are deterministic independent of input order", () => {
    const first = diagnostic({ message: "z message" });
    const second = diagnostic({ message: "a message" });
    assert.deepEqual(aggregate([first, second], "code"), aggregate([second, first], "code"));
    assert.equal(aggregate([first, second], "code")[0]?.sample, "a message");
});

test("group keys cover each supported grouping field", () => {
    const value = diagnostic();
    assert.equal(groupKey(value, "code"), "TS2322");
    assert.equal(groupKey(value, "category"), "error");
    assert.equal(groupKey(value, "suite"), "compiler");
    assert.equal(groupKey(value, "file"), "example.ts");
    assert.equal(groupKey(value, "baseline"), "compiler/example.errors.txt");
});

test("default group ordering uses descending count and stable lexical ties", () => {
    const groups = aggregate([
        diagnostic({ code: 3000 }),
        diagnostic({ code: 1000 }),
        diagnostic({ code: 2000 }),
        diagnostic({ code: 2000 }),
    ], "code");
    assert.deepEqual(groups.map(group => group.key), ["TS2000", "TS1000", "TS3000"]);
});

test("group sorting supports ascending count and descending key", () => {
    const groups = aggregate([diagnostic({ code: 1000 }), diagnostic({ code: 2000 }), diagnostic({ code: 2000 })], "code");
    assert.deepEqual(sortGroups(groups, { sort: "count", descending: false }).map(group => group.key), ["TS1000", "TS2000"]);
    assert.deepEqual(sortGroups(groups, { sort: "key", descending: true }).map(group => group.key), ["TS2000", "TS1000"]);
    assert.deepEqual(sortGroups(groups, { sort: "key" }).map(group => group.key), ["TS1000", "TS2000"]);
});

test("group limits do not mutate input groups", () => {
    const groups = aggregate([diagnostic({ code: 1000 }), diagnostic({ code: 2000 })], "code");
    assert.equal(sortGroups(groups, { limit: 1 }).length, 1);
    assert.equal(sortGroups(groups, { limit: 0 }).length, 0);
    assert.equal(groups.length, 2);
    assert.throws(() => sortGroups(groups, { limit: -1 }), RangeError);
    assert.throws(() => sortGroups(groups, { limit: 0.5 }), RangeError);
});

test("groups deduplicate and numerically sort their diagnostic codes", () => {
    const group = aggregate([
        diagnostic({ code: 99 }),
        diagnostic({ code: 9 }),
        diagnostic({ code: 100 }),
        diagnostic({ code: 9 }),
    ], "category")[0]!;
    assert.deepEqual(group.codes, [9, 99, 100]);
});

test("filtering retains baseline metadata and does not mutate the source", () => {
    const source = sampleCatalog().baselines;
    const filtered = selectBaselines(source, value => value.code === 2322);
    assert.equal(filtered.length, 3);
    assert.equal(filtered[0]?.diagnostics.length, 1);
    assert.equal(source[0]?.diagnostics.length, 3);
    assert.equal(filtered[0]?.bytes, source[0]?.bytes);
    assert.equal(filtered[2]?.diagnostics.length, 0);
});

test("diagnostic ordering is stable and uses numeric source locations", () => {
    const values = [
        diagnostic({ line: 10 }),
        diagnostic({ line: 2, column: 3 }),
        diagnostic({ line: 2, column: 1 }),
        diagnostic({ file: undefined, line: undefined, column: undefined }),
    ];
    const sorted = sortDiagnostics(values);
    assert.deepEqual(sorted.map(value => [value.line, value.column]), [[undefined, undefined], [2, 1], [2, 3], [10, 1]]);
    assert.equal(values[0]?.line, 10);
});

test("empty aggregates and summaries have no synthetic groups", () => {
    assert.deepEqual(aggregate([], "code"), []);
    assert.equal(summarize([baseline("empty", [])]).emptyBaselines, 1);
    assert.equal(summarize([]).diagnosticsPerBaseline.mean, 0);
});

test("model utilities avoid locale-dependent ordering", () => {
    assert.equal(compareText("a", "b"), -1);
    assert.equal(compareText("b", "a"), 1);
    assert.equal(compareText("a", "a"), 0);
    assert.equal(suiteOf("compiler\\a.errors.txt"), "compiler");
    assert.equal(suiteOf("a.errors.txt"), "root");
    assert.equal(isCategory("error"), true);
    assert.equal(isCategory("unknown"), false);
});

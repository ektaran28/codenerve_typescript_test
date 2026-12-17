import assert from "node:assert/strict";
import { test } from "node:test";
import {
    checkBudgets,
    compareCatalogs,
    countChanges,
    diagnosticFingerprint,
    diffDiagnostics,
} from "./compare.mts";
import { parseBaseline } from "./parser.mts";
import {
    baseline,
    diagnostic,
} from "./testing.mts";

test("reports an added diagnostic in a changed baseline", () => {
    const before = parseBaseline("compiler/example.errors.txt", "example.ts(1,1): error TS1005: ';' expected.");
    const after = parseBaseline(
        "compiler/example.errors.txt",
        [
            "example.ts(1,1): error TS1005: ';' expected.",
            "example.ts(2,1): error TS2304: Cannot find name 'missing'.",
        ].join("\n"),
    );
    const result = compareCatalogs([before], [after]);
    assert.equal(result.added.length, 1);
    assert.equal(result.removed.length, 0);
    assert.equal(result.unchanged, 1);
    assert.equal(result.files[0]?.status, "changed");
});

test("empty catalogs have no changes", () => {
    const result = compareCatalogs([], []);
    assert.deepEqual(result.added, []);
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.files, []);
    assert.equal(result.before, 0);
    assert.equal(result.after, 0);
});

test("new and deleted baselines have explicit statuses", () => {
    const old = baseline("old.errors.txt", [diagnostic()]);
    const added = baseline("new.errors.txt", [diagnostic({ code: 2304 })]);
    const result = compareCatalogs([old], [added]);
    assert.equal(result.added.length, 1);
    assert.equal(result.removed.length, 1);
    assert.deepEqual(result.files.map(file => [file.name, file.status]), [
        ["new.errors.txt", "added"],
        ["old.errors.txt", "removed"],
    ]);
});

test("unchanged baselines are omitted unless requested", () => {
    const value = baseline("same.errors.txt", [diagnostic()]);
    assert.deepEqual(compareCatalogs([value], [value]).files, []);
    const result = compareCatalogs([value], [value], { includeUnchanged: true });
    assert.equal(result.files[0]?.status, "unchanged");
    assert.equal(result.files[0]?.unchanged, 1);
    assert.equal(result.unchanged, 1);
});

test("empty new and deleted baselines are still visible file changes", () => {
    const result = compareCatalogs([baseline("old", [])], [baseline("new", [])]);
    assert.deepEqual(result.files.map(file => file.status), ["added", "removed"]);
    assert.equal(result.added.length, 0);
    assert.equal(result.removed.length, 0);
});

test("duplicate diagnostics are compared as a multiset", () => {
    const value = diagnostic();
    const difference = diffDiagnostics([value, value], [value]);
    assert.equal(difference.unchanged, 1);
    assert.equal(difference.removed.length, 1);
    assert.equal(difference.added.length, 0);
    const reverse = diffDiagnostics([value], [value, value, value]);
    assert.equal(reverse.unchanged, 1);
    assert.equal(reverse.added.length, 2);
});

test("locations are part of diagnostic identity by default", () => {
    const difference = diffDiagnostics([diagnostic({ line: 1 })], [diagnostic({ line: 2 })]);
    assert.equal(difference.unchanged, 0);
    assert.equal(difference.added.length, 1);
    assert.equal(difference.removed.length, 1);
});

test("ignoreLocations matches moved diagnostics within the same source", () => {
    const difference = diffDiagnostics([diagnostic({ line: 1, column: 2 })], [diagnostic({ line: 10, column: 8 })], { ignoreLocations: true });
    assert.equal(difference.unchanged, 1);
    assert.equal(difference.added.length, 0);
});

test("ignoreLocations does not merge diagnostics from different source files", () => {
    const difference = diffDiagnostics([diagnostic({ file: "a.ts" })], [diagnostic({ file: "b.ts" })], { ignoreLocations: true });
    assert.equal(difference.unchanged, 0);
    assert.equal(difference.added.length, 1);
});

test("ignoreWhitespace normalizes message whitespace only when enabled", () => {
    const before = diagnostic({ message: "first\n  second" });
    const after = diagnostic({ message: " first second  " });
    assert.equal(diffDiagnostics([before], [after]).unchanged, 0);
    assert.equal(diffDiagnostics([before], [after], { ignoreWhitespace: true }).unchanged, 1);
});

test("code, category, and related information affect identity", () => {
    for (const changed of [
        diagnostic({ code: 9999 }),
        diagnostic({ category: "warning" }),
        diagnostic({ related: ["a related message"] }),
        diagnostic({ message: "a different message" }),
    ]) {
        assert.equal(diffDiagnostics([diagnostic()], [changed]).unchanged, 0);
    }
});

test("fingerprints do not confuse punctuation in different fields", () => {
    const left = diagnostic({ file: "a|b", message: "c" });
    const right = diagnostic({ file: "a", message: "b|c" });
    assert.notEqual(diagnosticFingerprint(left), diagnosticFingerprint(right));
});

test("header line changes alone do not affect identity", () => {
    assert.equal(diffDiagnostics([diagnostic({ headerLine: 1 })], [diagnostic({ headerLine: 50 })]).unchanged, 1);
});

test("rejects duplicate baseline names on either side", () => {
    const value = baseline("duplicate", []);
    assert.throws(() => compareCatalogs([value, value], []), /Duplicate baseline/);
    assert.throws(() => compareCatalogs([], [value, value]), /Duplicate baseline/);
});

test("changed messages count as a removal and an addition even with equal totals", () => {
    const result = compareCatalogs([
        baseline("a", [diagnostic({ message: "before" })]),
    ], [
        baseline("a", [diagnostic({ message: "after" })]),
    ]);
    assert.equal(result.before, 1);
    assert.equal(result.after, 1);
    assert.equal(result.added.length, 1);
    assert.equal(result.removed.length, 1);
    assert.equal(result.files[0]?.status, "changed");
});

test("comparison output order is stable across input permutations", () => {
    const a = baseline("a", [diagnostic({ code: 1001 })]);
    const b = baseline("b", [diagnostic({ code: 1002 })]);
    assert.deepEqual(compareCatalogs([], [a, b]), compareCatalogs([], [b, a]));
});

test("new and removed codes have explicit percentage semantics", () => {
    const result = countChanges([diagnostic({ code: 1001 })], [diagnostic({ code: 1002 })], "code");
    const removed = result.find(change => change.key === "TS1001");
    const added = result.find(change => change.key === "TS1002");
    assert.equal(removed?.percentChange, -100);
    assert.equal(added?.percentChange, undefined);
    assert.equal(removed?.delta, -1);
    assert.equal(added?.delta, 1);
});

test("unchanged counts report a zero delta and zero percent", () => {
    const values = [diagnostic(), diagnostic()];
    assert.deepEqual(countChanges(values, values, "code"), [
        { key: "TS2322", before: 2, after: 2, delta: 0, percentChange: 0 },
    ]);
});

test("groups count changes by suite and category", () => {
    const old = [diagnostic({ suite: "compiler" })];
    const current = [diagnostic({ suite: "conformance", category: "warning" })];
    assert.deepEqual(countChanges(old, current, "suite").map(change => change.key), ["compiler", "conformance"]);
    assert.deepEqual(countChanges(old, current, "category").map(change => change.key), ["error", "warning"]);
});

test("total budgets measure additions rather than net diagnostic growth", () => {
    const result = compareCatalogs([baseline("a", [diagnostic({ message: "old" })])], [baseline("a", [diagnostic({ message: "new" })])]);
    assert.deepEqual(checkBudgets(result, { total: 0 }), [{ scope: "total", allowed: 0, actual: 1 }]);
    assert.deepEqual(checkBudgets(result, { total: 1 }), []);
});

test("per-code budgets are independent and include new codes", () => {
    const result = compareCatalogs([], [baseline("a", [diagnostic({ code: 1234 }), diagnostic({ code: 1234 }), diagnostic({ code: 5678 })])]);
    const violations = checkBudgets(result, { perCode: new Map([[1234, 1], [5678, 1], [9999, 0]]) });
    assert.deepEqual(violations, [{ scope: "TS1234", allowed: 1, actual: 2 }]);
});

test("invalid programmatic budgets are rejected", () => {
    const result = compareCatalogs([], []);
    for (const value of [-1, NaN, Infinity, 0.5]) {
        assert.throws(() => checkBudgets(result, { total: value }), RangeError);
    }
    assert.throws(() => checkBudgets(result, { perCode: new Map([[0, 1]]) }), RangeError);
});

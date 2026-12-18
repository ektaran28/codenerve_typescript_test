import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import {
    evaluatePolicy,
    parsePolicy,
    PolicyError,
    readPolicy,
    validatePolicyDate,
} from "./policy.mts";
import {
    diagnostic,
    temporaryDirectory,
    writeFixture,
} from "./testing.mts";

function policy(rule: Record<string, unknown> = {}) {
    return parsePolicy(JSON.stringify({ version: 1, rules: [{ id: "known", reason: "Tracked issue", codes: [2322], ...rule }] }));
}

test("a diagnostic suppression policy keeps unmatched diagnostics and audits matches", () => {
    const policy = parsePolicy(JSON.stringify({
        version: 1,
        rules: [{ id: "known-assignment", reason: "Tracked in the reviewer exercise", codes: [2322] }],
    }));
    const first = diagnostic({ code: 2322 });
    const second = diagnostic({ code: 2304 });
    const result = evaluatePolicy([first, second], policy, "2026-12-18");
    assert.deepEqual(result.kept, [second]);
    assert.equal(result.suppressed.length, 1);
    assert.equal(result.suppressed[0]?.ruleId, "known-assignment");
    assert.equal(result.rules[0]?.suppressed, 1);
});

test("empty policies retain every diagnostic", () => {
    const source = [diagnostic(), diagnostic({ code: 2304 })];
    const result = evaluatePolicy(source, parsePolicy('{"version":1,"rules":[]}'), "2026-12-18");
    assert.deepEqual(result.kept, source);
    assert.deepEqual(result.suppressed, []);
    assert.deepEqual(result.rules, []);
});

test("code selectors match multiple diagnostic codes", () => {
    const result = evaluatePolicy([diagnostic({ code: 2322 }), diagnostic({ code: 2304 }), diagnostic({ code: 1234 })], policy({ codes: [2322, 2304] }), "2026-12-18");
    assert.deepEqual(result.suppressed.map(entry => entry.diagnostic.code), [2322, 2304]);
    assert.deepEqual(result.kept.map(entry => entry.code), [1234]);
});

test("category selectors combine with diagnostic codes", () => {
    const result = evaluatePolicy([diagnostic(), diagnostic({ category: "warning" })], policy({ categories: ["warning"] }), "2026-12-18");
    assert.equal(result.suppressed.length, 1);
    assert.equal(result.suppressed[0]?.diagnostic.category, "warning");
    assert.equal(result.kept[0]?.category, "error");
});

test("baseline selectors use recursive globs", () => {
    const result = evaluatePolicy(
        [
            diagnostic({ baseline: "compiler/a.errors.txt" }),
            diagnostic({ baseline: "compiler/nested/b.errors.txt" }),
            diagnostic({ baseline: "conformance/a.errors.txt" }),
        ],
        policy({ baselines: ["compiler/**/*.errors.txt"] }),
        "2026-12-18",
    );
    assert.equal(result.suppressed.length, 2);
    assert.equal(result.kept[0]?.baseline, "conformance/a.errors.txt");
});

test("query selectors can restrict messages and source coordinates", () => {
    const result = evaluatePolicy([diagnostic({ line: 1 }), diagnostic({ line: 20 }), diagnostic({ line: 30, message: "other" })], policy({ query: 'line>10 and message:"not assignable"' }), "2026-12-18");
    assert.equal(result.suppressed.length, 1);
    assert.equal(result.suppressed[0]?.diagnostic.line, 20);
});

test("selector arrays are disjunctions and separate selector fields are conjunctions", () => {
    const result = evaluatePolicy(
        [
            diagnostic({ code: 2322, category: "error" }),
            diagnostic({ code: 2304, category: "warning" }),
            diagnostic({ code: 2304, category: "suggestion" }),
            diagnostic({ code: 9999, category: "warning" }),
        ],
        policy({ codes: [2322, 2304], categories: ["error", "warning"] }),
        "2026-12-18",
    );
    assert.equal(result.suppressed.length, 2);
    assert.equal(result.kept.length, 2);
});

test("first eligible rule wins and audits identify its justification", () => {
    const configured = parsePolicy(JSON.stringify({
        version: 1,
        rules: [
            { id: "first", reason: "First reason", codes: [2322] },
            { id: "second", reason: "Second reason", codes: [2322] },
        ],
    }));
    const result = evaluatePolicy([diagnostic()], configured, "2026-12-18");
    assert.equal(result.suppressed[0]?.ruleId, "first");
    assert.equal(result.suppressed[0]?.reason, "First reason");
    assert.equal(result.rules[0]?.matched, 1);
    assert.equal(result.rules[1]?.matched, 0);
});

test("past expiry dates disable a rule and future expiry dates leave it active", () => {
    assert.equal(evaluatePolicy([diagnostic()], policy({ expires: "2026-12-17" }), "2026-12-18").suppressed.length, 0);
    assert.equal(evaluatePolicy([diagnostic()], policy({ expires: "2026-12-19" }), "2026-12-18").suppressed.length, 1);
    const expired = evaluatePolicy([diagnostic()], policy({ expires: "2026-12-17" }), "2026-12-18");
    assert.equal(expired.rules[0]?.expired, true);
    assert.equal(expired.rules[0]?.matched, 0);
});

test("rule limits count repeated diagnostic occurrences", () => {
    const value = diagnostic();
    const result = evaluatePolicy([value, value, value], policy({ maxMatches: 1 }), "2026-12-18");
    assert.equal(result.suppressed.length, 1);
    assert.equal(result.kept.length, 2);
    assert.equal(result.rules[0]?.matched, 3);
    assert.equal(result.rules[0]?.suppressed, 1);
    assert.equal(result.rules[0]?.limited, 2);
});

test("zero limits retain all matched diagnostics and remain visible in the audit", () => {
    const result = evaluatePolicy([diagnostic()], policy({ maxMatches: 0 }), "2026-12-18");
    assert.equal(result.suppressed.length, 0);
    assert.equal(result.kept.length, 1);
    assert.equal(result.rules[0]?.limited, 1);
});

test("rules after an exhausted rule can still suppress a diagnostic", () => {
    const configured = parsePolicy(JSON.stringify({
        version: 1,
        rules: [
            { id: "limited", reason: "No capacity", codes: [2322], maxMatches: 0 },
            { id: "fallback", reason: "Fallback reason", codes: [2322] },
        ],
    }));
    const result = evaluatePolicy([diagnostic()], configured, "2026-12-18");
    assert.equal(result.suppressed[0]?.ruleId, "fallback");
    assert.equal(result.rules[0]?.limited, 1);
    assert.equal(result.rules[1]?.suppressed, 1);
});

test("evaluations do not share mutable quota state", () => {
    const configured = policy({ maxMatches: 1 });
    const first = evaluatePolicy([diagnostic(), diagnostic()], configured, "2026-12-18");
    const second = evaluatePolicy([diagnostic()], configured, "2026-12-18");
    assert.equal(first.suppressed.length, 1);
    assert.equal(second.suppressed.length, 1);
});

test("policy evaluation does not mutate diagnostics or policy definitions", () => {
    const source = [diagnostic()];
    const configured = policy();
    const previousSource = structuredClone(source);
    const previousPolicy = structuredClone(configured);
    evaluatePolicy(source, configured, "2026-12-18");
    assert.deepEqual(source, previousSource);
    assert.deepEqual(configured, previousPolicy);
});

test("strict policy validation rejects unknown fields and unsupported versions", () => {
    for (const source of [
        '{"version":2,"rules":[]}',
        '{"version":1,"rules":[],"typo":true}',
        '{"version":1,"rules":{}}',
        "null",
        "[]",
        "{",
    ]) assert.throws(() => parsePolicy(source), PolicyError);
    assert.throws(() => policy({ typo: true }), /Unknown rule field/);
});

test("rules need an explicit selector and a nonempty reason", () => {
    assert.throws(() => policy({ codes: undefined }), /at least one/);
    assert.throws(() => policy({ reason: " " }), /nonempty string/);
    assert.throws(() => policy({ reason: 123 }), /nonempty string/);
    assert.throws(() => policy({ reason: "a".repeat(4097) }), /4096/);
});

test("rule ids are bounded and unique", () => {
    for (const id of ["", "id with spaces", "../id", "-id", "a".repeat(129)]) assert.throws(() => policy({ id }), PolicyError);
    const value = { id: "same", reason: "Reason", codes: [2322] };
    assert.throws(() => parsePolicy(JSON.stringify({ version: 1, rules: [value, value] })), /Duplicate policy rule/);
});

test("selector arrays reject empty values, invalid entries, and duplicates", () => {
    for (const codes of [[], [0], [-1], [1.5], [2322, 2322], ["2322"], "2322"]) assert.throws(() => policy({ codes }), PolicyError);
    for (const categories of [[], ["fatal"], ["error", "error"], [1]]) assert.throws(() => policy({ categories }), PolicyError);
    for (const baselines of [[], [""], [1], ["a", "a"]]) assert.throws(() => policy({ baselines }), PolicyError);
});

test("invalid rule queries are rejected before evaluation", () => {
    assert.throws(() => policy({ query: "unknown:value" }), /Unknown field/);
    assert.throws(() => policy({ query: "code:" }), /Expected/);
    assert.throws(() => policy({ query: " " }), /nonempty/);
});

test("rule counts and selector array sizes are bounded", () => {
    const value = { id: "same", reason: "Reason", codes: [2322] };
    assert.throws(() => parsePolicy(JSON.stringify({ version: 1, rules: Array.from({ length: 1001 }, () => value) })), /at most 1000/);
    assert.throws(() => policy({ codes: Array.from({ length: 1001 }, (_, index) => index + 1) }), /1..1000/);
});

test("quota values must be nonnegative safe integers", () => {
    for (const maxMatches of [-1, 1.5, "1", Number.MAX_SAFE_INTEGER + 1, null]) assert.throws(() => policy({ maxMatches }), PolicyError);
});

test("policy dates use real ISO calendar dates including leap years", () => {
    assert.equal(validatePolicyDate("2024-02-29"), "2024-02-29");
    assert.equal(validatePolicyDate("2026-12-18"), "2026-12-18");
    for (const value of ["2026-02-29", "2026-13-01", "2026-04-31", "2026-1-1", "today", "2026-12-18T00:00:00Z"]) assert.throws(() => validatePolicyDate(value), PolicyError);
    assert.throws(() => policy({ expires: "2026-02-29" }), PolicyError);
});

test("policy reads enforce size limits and reject directories", async context => {
    const root = await temporaryDirectory(context);
    const file = await writeFixture(root, "policy.json", '{"version":1,"rules":[]}');
    assert.deepEqual((await readPolicy(file)).rules, []);
    await assert.rejects(readPolicy(file, 1), /size limit/);
    await assert.rejects(readPolicy(root), /not a file/);
    await assert.rejects(readPolicy(path.join(root, "missing.json")), /ENOENT/);
    await assert.rejects(readPolicy(file, 0), RangeError);
});

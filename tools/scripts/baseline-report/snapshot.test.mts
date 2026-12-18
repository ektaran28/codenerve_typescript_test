import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import {
    parseSnapshot,
    readSnapshot,
    serializeSnapshot,
    SnapshotError,
    writeNewFile,
} from "./snapshot.mts";
import {
    baseline,
    catalog,
    diagnostic,
    sampleCatalog,
    temporaryDirectory,
    writeFixture,
} from "./testing.mts";

function raw(): Record<string, unknown> {
    return JSON.parse(serializeSnapshot(sampleCatalog())) as Record<string, unknown>;
}

function mutateBaseline(mutate: (value: Record<string, unknown>) => void): string {
    const value = raw();
    const baselines = value.baselines as Record<string, unknown>[];
    mutate(baselines[0]!);
    return JSON.stringify(value);
}

function mutateDiagnostic(mutate: (value: Record<string, unknown>) => void): string {
    return mutateBaseline(value => {
        const diagnostics = value.diagnostics as Record<string, unknown>[];
        mutate(diagnostics[0]!);
    });
}

test("snapshot serialization round-trips catalog metadata and diagnostics", () => {
    const source = sampleCatalog();
    const snapshot = parseSnapshot(serializeSnapshot(source));
    assert.equal(snapshot.version, 1);
    assert.equal(snapshot.root, source.root);
    assert.deepEqual(snapshot.baselines, [...source.baselines].sort((a, b) => a.name < b.name ? -1 : 1));
});

test("serialized snapshots are deterministic across input ordering", () => {
    const source = sampleCatalog();
    const reversed = { ...source, baselines: [...source.baselines].reverse() };
    assert.equal(serializeSnapshot(source), serializeSnapshot(reversed));
    assert.ok(serializeSnapshot(source).endsWith("\n"));
});

test("global locations survive JSON omission of optional properties", () => {
    const source = catalog([baseline("global", [diagnostic({ file: undefined, line: undefined, column: undefined })])]);
    const snapshot = parseSnapshot(serializeSnapshot(source));
    const value = snapshot.baselines[0]?.diagnostics[0];
    assert.equal(value?.file, undefined);
    assert.equal(value?.line, undefined);
    assert.equal(value?.column, undefined);
});

test("invalid JSON and unsupported snapshot versions are rejected", () => {
    assert.throws(() => parseSnapshot("{"), /valid JSON/);
    for (const version of [0, 2, "1", undefined]) {
        assert.throws(() => parseSnapshot(JSON.stringify({ ...raw(), version })), /Unsupported snapshot version/);
    }
});

test("snapshot root and baseline arrays have explicit types", () => {
    for (const value of [null, [], "text", 1]) {
        assert.throws(() => parseSnapshot(JSON.stringify(value)), SnapshotError);
    }
    assert.throws(() => parseSnapshot(JSON.stringify({ ...raw(), root: 1 })), /root must be a string/);
    assert.throws(() => parseSnapshot(JSON.stringify({ ...raw(), baselines: {} })), /must be an array/);
});

test("snapshot names are relative normalized paths", () => {
    for (const name of ["", "/absolute", "../parent", "a/../b", "a/./b", "a//b", "a\\b"]) {
        assert.throws(() => parseSnapshot(mutateBaseline(value => value.name = name)), /Invalid baseline name/);
    }
});

test("duplicate baseline names are rejected", () => {
    const value = raw();
    const baselines = value.baselines as unknown[];
    baselines.push(baselines[0]);
    assert.throws(() => parseSnapshot(JSON.stringify(value)), /Duplicate baseline/);
});

test("diagnostics must belong to their enclosing baseline and suite", () => {
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.baseline = "other")), /does not belong/);
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.suite = "other")), /does not belong/);
});

test("diagnostic categories are validated", () => {
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.category = "fatal")), /Unknown diagnostic category/);
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.category = 1)), /must be a string/);
});

test("located diagnostics require paired positive line and column values", () => {
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => delete value.line)), /supplied together/);
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => delete value.column)), /supplied together/);
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => delete value.file)), /must have a file/);
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.line = 0)), /integer >= 1/);
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.column = -1)), /integer >= 1/);
});

test("diagnostic codes, header lines, and messages have validated types", () => {
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.code = 0)), /integer >= 1/);
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.code = 1.5)), /integer >= 1/);
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.headerLine = 0)), /integer >= 1/);
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.message = null)), /must be a string/);
});

test("related information must be an array of strings", () => {
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.related = "text")), /must be an array/);
    assert.throws(() => parseSnapshot(mutateDiagnostic(value => value.related = [1])), /must be a string/);
});

test("baseline numeric metadata cannot be negative or fractional", () => {
    for (const field of ["bytes", "lineCount"]) {
        assert.throws(() => parseSnapshot(mutateBaseline(value => value[field] = -1)), SnapshotError);
        assert.throws(() => parseSnapshot(mutateBaseline(value => value[field] = 1.5)), SnapshotError);
    }
});

test("source section metadata is validated", () => {
    const section = { file: "a.ts", declaredErrors: 1, headerLine: 1, annotatedErrors: 1 };
    const valid = mutateBaseline(value => value.sections = [section]);
    assert.equal(parseSnapshot(valid).baselines[0]?.sections.length, 1);
    for (const field of ["declaredErrors", "headerLine", "annotatedErrors"]) {
        assert.throws(() => parseSnapshot(mutateBaseline(value => value.sections = [{ ...section, [field]: -1 }])), SnapshotError);
    }
});

test("parse issues survive serialization and have validated severity", () => {
    const issue = { baseline: "a", line: 0, severity: "warning", message: "sample" };
    const valid = mutateBaseline(value => value.issues = [issue]);
    assert.equal(parseSnapshot(valid).baselines[0]?.issues[0]?.message, "sample");
    assert.throws(() => parseSnapshot(mutateBaseline(value => value.issues = [{ ...issue, severity: "fatal" }])), /Unknown issue severity/);
    assert.throws(() => parseSnapshot(mutateBaseline(value => value.issues = [{ ...issue, line: -1 }])), SnapshotError);
});

test("snapshot parsing reconstructs objects without retaining unknown fields", () => {
    const text = mutateDiagnostic(value => value.unexpected = "ignored");
    const parsed = parseSnapshot(text);
    assert.equal(Object.hasOwn(parsed.baselines[0]!.diagnostics[0]!, "unexpected"), false);
});

test("invalid programmatic catalogs cannot be serialized as valid snapshots", () => {
    const value = sampleCatalog();
    value.baselines[0]!.diagnostics[0]!.code = -1;
    assert.throws(() => serializeSnapshot(value), SnapshotError);
});

test("snapshot reading reconstructs catalog counters", async context => {
    const root = await temporaryDirectory(context);
    const source = sampleCatalog();
    const file = await writeFixture(root, "snapshot.json", serializeSnapshot(source));
    const result = await readSnapshot(file);
    assert.equal(result.scannedFiles, 3);
    assert.equal(result.skippedFiles, 0);
    assert.equal(result.bytes, source.bytes);
    assert.deepEqual(result.issues, []);
});

test("snapshot reading rejects oversize files and directories", async context => {
    const root = await temporaryDirectory(context);
    const file = await writeFixture(root, "snapshot.json", serializeSnapshot(sampleCatalog()));
    await assert.rejects(readSnapshot(file, 1), /size limit/);
    await assert.rejects(readSnapshot(root), /not a file/);
    await assert.rejects(readSnapshot(file, 0), RangeError);
});

test("new output files create parent directories but never replace existing files", async context => {
    const root = await temporaryDirectory(context);
    const file = path.join(root, "nested", "report.txt");
    await writeNewFile(file, "first");
    assert.equal(await fs.readFile(file, "utf8"), "first");
    await assert.rejects(writeNewFile(file, "second"), /EEXIST/);
    assert.equal(await fs.readFile(file, "utf8"), "first");
});

test("snapshot parsing preserves unicode, multiline text, and related information", () => {
    const source = catalog([baseline("unicode.errors.txt", [diagnostic({ message: "中文\n  λ\n  😀", related: ["関連情報"] })])]);
    const parsed = parseSnapshot(serializeSnapshot(source));
    assert.deepEqual(parsed.baselines[0]?.diagnostics, source.baselines[0]?.diagnostics);
});

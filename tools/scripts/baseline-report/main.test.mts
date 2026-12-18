import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { runCLI } from "./main.mts";
import { serializeSnapshot } from "./snapshot.mts";
import {
    sampleCatalog,
    temporaryDirectory,
    writeFixture,
} from "./testing.mts";

async function invoke(args: string[], root: string, signal?: AbortSignal) {
    let stdout = "";
    let stderr = "";
    const code = await runCLI(args, {
        defaultRoot: root,
        stdout: text => {
            stdout += text;
        },
        stderr: text => {
            stderr += text;
        },
        signal,
    });
    return { code, stdout, stderr };
}

const first = "a.ts(1,1): error TS2322: First diagnostic.";
const second = "a.ts(2,1): error TS2304: Second diagnostic.";

test("CLI help works without an existing baseline root", async () => {
    const result = await invoke(["--help"], "/no-such-baseline-root");
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Usage:/);
    assert.equal(result.stderr, "");
});

test("CLI scans its default root and writes text to stdout", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "compiler/a.errors.txt", first);
    const result = await invoke([], root);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Diagnostics: 1/);
    assert.match(result.stdout, /TS2322/);
    assert.equal(result.stderr, "");
});

test("CLI produces machine-readable JSON without log contamination", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "a.errors.txt", first);
    const result = await invoke(["--format", "json"], root);
    assert.equal(result.code, 0);
    assert.equal(JSON.parse(result.stdout).diagnostics[0].code, 2322);
    assert.equal(result.stderr, "");
});

test("CLI query selection affects summary and exported diagnostics", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "a.errors.txt", `${first}\n${second}`);
    const result = await invoke(["--query", "code:2304", "--format", "json"], root);
    const report = JSON.parse(result.stdout);
    assert.equal(result.code, 0);
    assert.equal(report.summary.diagnostics, 1);
    assert.equal(report.diagnostics[0].code, 2304);
});

test("CLI comparisons use old input before new input", async context => {
    const old = await temporaryDirectory(context);
    const current = await temporaryDirectory(context);
    await writeFixture(old, "a.errors.txt", first);
    await writeFixture(current, "a.errors.txt", `${first}\n${second}`);
    const result = await invoke(["--compare", old, "--format", "json"], current);
    const comparison = JSON.parse(result.stdout).comparison;
    assert.equal(result.code, 0);
    assert.equal(comparison.before, 1);
    assert.equal(comparison.after, 2);
    assert.equal(comparison.added[0].code, 2304);
    assert.equal(comparison.removed.length, 0);
});

test("CLI regression status preserves the generated report", async context => {
    const old = await temporaryDirectory(context);
    const current = await temporaryDirectory(context);
    await writeFixture(current, "a.errors.txt", first);
    const result = await invoke(["--compare", old, "--fail-on-regression"], current);
    assert.equal(result.code, 1);
    assert.match(result.stdout, /Added: 1/);
    assert.match(result.stderr, /exceeded --fail-on-regression/);
});

test("CLI budgets produce actionable stderr notices", async context => {
    const old = await temporaryDirectory(context);
    const current = await temporaryDirectory(context);
    await writeFixture(current, "a.errors.txt", `${first}\n${second}`);
    const result = await invoke(["--compare", old, "--budget", "total=1", "--budget", "TS2304=0"], current);
    assert.equal(result.code, 1);
    assert.match(result.stderr, /total: 2 added diagnostics exceed budget 1/);
    assert.match(result.stderr, /TS2304: 1 added diagnostics exceed budget 0/);
});

test("CLI writes reports to new files with no stdout copy", async context => {
    const root = await temporaryDirectory(context);
    const output = path.join(root, "reports", "report.json");
    await writeFixture(root, "a.errors.txt", first);
    const result = await invoke(["--format", "json", "--output", output], root);
    assert.equal(result.code, 0);
    assert.equal(result.stdout, "");
    assert.equal(JSON.parse(await fs.readFile(output, "utf8")).summary.diagnostics, 1);
});

test("CLI refuses to overwrite an existing report", async context => {
    const root = await temporaryDirectory(context);
    const output = await writeFixture(root, "report.txt", "keep me");
    const result = await invoke(["--output", output], root);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /EEXIST/);
    assert.equal(await fs.readFile(output, "utf8"), "keep me");
});

test("saved catalogs remain unfiltered for later query exploration", async context => {
    const root = await temporaryDirectory(context);
    const saved = path.join(root, "snapshot.json");
    await writeFixture(root, "a.errors.txt", `${first}\n${second}`);
    const result = await invoke(["--query", "code:2304", "--save-snapshot", saved, "--format", "json"], root);
    assert.equal(result.code, 0);
    assert.equal(JSON.parse(result.stdout).diagnostics.length, 1);
    const snapshot = JSON.parse(await fs.readFile(saved, "utf8"));
    assert.equal(snapshot.baselines[0].diagnostics.length, 2);
});

test("CLI can render from a saved snapshot without scanning a directory", async context => {
    const root = await temporaryDirectory(context);
    const saved = await writeFixture(root, "snapshot.json", serializeSnapshot(sampleCatalog()));
    const result = await invoke(["--snapshot", saved, "--format", "json"], path.join(root, "missing"));
    assert.equal(result.code, 0);
    assert.equal(JSON.parse(result.stdout).summary.diagnostics, 5);
});

test("saved snapshots can serve as old comparison inputs", async context => {
    const root = await temporaryDirectory(context);
    const saved = await writeFixture(root, "snapshot.json", serializeSnapshot(sampleCatalog()));
    const result = await invoke(["--snapshot", saved, "--compare-snapshot", saved, "--format", "json"], root);
    assert.equal(result.code, 0);
    const comparison = JSON.parse(result.stdout).comparison;
    assert.equal(comparison.unchanged, 5);
    assert.equal(comparison.added.length, 0);
    assert.equal(comparison.removed.length, 0);
});

test("CLI detects equivalent snapshot and report output paths before writing", async context => {
    const root = await temporaryDirectory(context);
    const output = path.join(root, "report.json");
    const equivalent = path.join(root, "nested", "..", "report.json");
    const result = await invoke(["--output", output, "--save-snapshot", equivalent], root);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /paths must differ/);
    await assert.rejects(fs.stat(output), /ENOENT/);
});

test("strict mode rejects parser warnings while keeping a usable report", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "a.errors.txt", `unexpected prelude\n${first}`);
    const result = await invoke(["--strict", "--format", "json"], root);
    assert.equal(result.code, 2);
    const report = JSON.parse(result.stdout);
    assert.equal(report.diagnostics.length, 1);
    assert.equal(report.issues.length, 1);
    assert.match(result.stderr, /issues in strict mode/);
});

test("non-strict mode includes parser warnings without a failing exit", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "a.errors.txt", "unexpected prelude");
    const result = await invoke([], root);
    assert.equal(result.code, 0);
    assert.match(result.stdout, /Issues \(1\)/);
});

test("invalid options and malformed queries become concise CLI errors", async context => {
    const root = await temporaryDirectory(context);
    const invalidOption = await invoke(["--format", "invalid"], root);
    assert.equal(invalidOption.code, 2);
    assert.ok(invalidOption.stderr.startsWith("baseline-report:"));
    const invalidQuery = await invoke(["--query", "unknown:value"], root);
    assert.equal(invalidQuery.code, 2);
    assert.match(invalidQuery.stderr, /Unknown field/);
});

test("missing input directories do not produce partial stdout", async context => {
    const root = await temporaryDirectory(context);
    const result = await invoke([], path.join(root, "missing"));
    assert.equal(result.code, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /ENOENT/);
});

test("aborted scans return the cancellation message", async context => {
    const root = await temporaryDirectory(context);
    const controller = new AbortController();
    controller.abort(new Error("cancelled by test"));
    const result = await invoke([], root, controller.signal);
    assert.equal(result.code, 2);
    assert.match(result.stderr, /cancelled by test/);
});

test("stdout failures are reported by the CLI host boundary", async context => {
    const root = await temporaryDirectory(context);
    let stderr = "";
    const code = await runCLI([], {
        defaultRoot: root,
        stdout: () => {
            throw new Error("output unavailable");
        },
        stderr: text => {
            stderr += text;
        },
    });
    assert.equal(code, 2);
    assert.match(stderr, /output unavailable/);
});

test("include and exclude flags reach filesystem discovery", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "compiler/a.txt", first);
    await writeFixture(root, "compiler/b.txt", second);
    await writeFixture(root, "conformance/a.txt", second);
    const result = await invoke(["--include", "compiler/*.txt", "--exclude", "**/b.txt", "--format", "json"], root);
    assert.equal(result.code, 0);
    assert.equal(JSON.parse(result.stdout).summary.baselines, 1);
    assert.equal(JSON.parse(result.stdout).diagnostics[0].code, 2322);
});

test("all output formats run through the CLI without touching native binaries", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "a.errors.txt", first);
    for (const format of ["text", "json", "csv", "html", "sarif"]) {
        const result = await invoke(["--format", format], root);
        assert.equal(result.code, 0, format);
        assert.ok(result.stdout.length > 0, format);
        assert.equal(result.stderr, "", format);
    }
});

test("empty input still generates valid JSON, CSV, HTML, and SARIF", async context => {
    const root = await temporaryDirectory(context);
    const json = await invoke(["--format", "json"], root);
    assert.equal(JSON.parse(json.stdout).summary.diagnostics, 0);
    const csv = await invoke(["--format", "csv"], root);
    assert.equal(csv.stdout.trim().split("\n").length, 1);
    const html = await invoke(["--format", "html"], root);
    assert.ok(html.stdout.startsWith("<!doctype html>"));
    const sarif = await invoke(["--format", "sarif"], root);
    assert.deepEqual(JSON.parse(sarif.stdout).runs[0].results, []);
});

test("CLI titles and grouping choices survive into machine-readable output", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "suite/a.errors.txt", first);
    const result = await invoke(["--title", "Review exercise", "--group", "suite", "--format", "json"], root);
    const report = JSON.parse(result.stdout);
    assert.equal(report.title, "Review exercise");
    assert.equal(report.group, "suite");
    assert.equal(report.groups[0].key, "suite");
});

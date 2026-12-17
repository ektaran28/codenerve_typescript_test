import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import {
    discoverBaselines,
    isWithinDirectory,
    mapConcurrent,
    scanCatalog,
} from "./catalog.mts";
import {
    deferred,
    temporaryDirectory,
    writeFixture,
} from "./testing.mts";

const header = "a.ts(1,1): error TS1234: sample";

test("scanning discovers nested baselines in deterministic relative-path order", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "z.errors.txt", header);
    await writeFixture(root, "compiler/a.errors.txt", header);
    await writeFixture(root, "compiler/nested/b.errors.txt", header);
    await writeFixture(root, "compiler/a.types", "ignored");
    const result = await scanCatalog(root);
    assert.deepEqual(result.baselines.map(value => value.name), ["compiler/a.errors.txt", "compiler/nested/b.errors.txt", "z.errors.txt"]);
    assert.equal(result.scannedFiles, 3);
    assert.equal(result.skippedFiles, 1);
    assert.equal(result.bytes, Buffer.byteLength(header) * 3);
    assert.equal(result.issues.length, 0);
});

test("include patterns replace the default and exclusions take precedence", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "compiler/a.errors.txt", header);
    await writeFixture(root, "compiler/b.txt", header);
    await writeFixture(root, "other/c.txt", header);
    const result = await scanCatalog(root, { include: ["compiler/*.txt"], exclude: ["**/*.errors.txt"] });
    assert.deepEqual(result.baselines.map(value => value.name), ["compiler/b.txt"]);
});

test("scanning skips dependency and version-control directories", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, ".git/a.errors.txt", header);
    await writeFixture(root, "node_modules/a.errors.txt", header);
    await writeFixture(root, "compiler/a.errors.txt", header);
    assert.equal((await scanCatalog(root)).baselines.length, 1);
});

test("nonexistent roots and file roots fail explicitly", async context => {
    const root = await temporaryDirectory(context);
    const file = await writeFixture(root, "a.errors.txt", header);
    await assert.rejects(scanCatalog(path.join(root, "missing")), /ENOENT/);
    await assert.rejects(scanCatalog(file), /real directory/);
});

test("file limits fail rather than silently returning incomplete catalogs", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "a.errors.txt", header);
    await writeFixture(root, "b.errors.txt", header);
    await assert.rejects(scanCatalog(root, { maxFiles: 1 }), /file limit/);
});

test("oversized individual baselines become reported scan issues", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "a.errors.txt", header);
    await writeFixture(root, "empty.errors.txt", "");
    const result = await scanCatalog(root, { maxFileBytes: 1 });
    assert.equal(result.baselines.length, 1);
    assert.equal(result.baselines[0]?.name, "empty.errors.txt");
    assert.equal(result.skippedFiles, 1);
    assert.equal(result.issues.length, 1);
    assert.equal(result.issues[0]?.severity, "error");
});

test("total byte limits account for every included file", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "a.errors.txt", header);
    await writeFixture(root, "b.errors.txt", header);
    await assert.rejects(scanCatalog(root, { maxTotalBytes: Buffer.byteLength(header) }), /byte limit/);
});

test("scanner forwards parser limits and parser issues", async context => {
    const root = await temporaryDirectory(context);
    await writeFixture(root, "a.errors.txt", `${header}\n${header}`);
    const result = await scanCatalog(root, { maxDiagnostics: 1 });
    assert.equal(result.baselines[0]?.diagnostics.length, 1);
    assert.match(result.issues[0]!.message, /Diagnostic limit/);
});

test("empty directories produce empty catalogs", async context => {
    const root = await temporaryDirectory(context);
    const result = await scanCatalog(root);
    assert.equal(result.root, path.resolve(root));
    assert.deepEqual(result.baselines, []);
    assert.equal(result.scannedFiles, 0);
    assert.equal(result.bytes, 0);
});

test("scanner rejects invalid resource limits", async context => {
    const root = await temporaryDirectory(context);
    for (const value of [0, -1, 0.5, NaN, Infinity]) {
        await assert.rejects(scanCatalog(root, { maxFiles: value }), RangeError);
        await assert.rejects(scanCatalog(root, { maxFileBytes: value }), RangeError);
        await assert.rejects(scanCatalog(root, { maxTotalBytes: value }), RangeError);
        await assert.rejects(scanCatalog(root, { concurrency: value }), RangeError);
    }
    await assert.rejects(scanCatalog(root, { concurrency: 257 }), RangeError);
});

test("pre-aborted scans preserve the caller's cancellation reason", async context => {
    const root = await temporaryDirectory(context);
    const controller = new AbortController();
    const reason = new Error("stop scan");
    controller.abort(reason);
    await assert.rejects(scanCatalog(root, { signal: controller.signal }), error => error === reason);
});

test("directory containment compares path components rather than prefixes", () => {
    const root = path.resolve("workspace");
    assert.equal(isWithinDirectory(root, root), true);
    assert.equal(isWithinDirectory(root, path.join(root, "a")), true);
    assert.equal(isWithinDirectory(root, `${root}-other`), false);
    assert.equal(isWithinDirectory(root, path.join(root, "..")), false);
});

test("discovery records byte sizes and normalized names", async context => {
    const root = await temporaryDirectory(context);
    const file = await writeFixture(root, "suite/a.errors.txt", "error TS1234: 中文");
    const result = await discoverBaselines(root);
    assert.equal(result.entries[0]?.name, "suite/a.errors.txt");
    assert.equal(result.entries[0]?.absolutePath, file);
    assert.equal(result.entries[0]?.bytes, Buffer.byteLength("error TS1234: 中文"));
});

test("symbolic-link directories are not traversed", async context => {
    const root = await temporaryDirectory(context);
    const outside = await temporaryDirectory(context);
    await writeFixture(outside, "outside.errors.txt", header);
    await fs.symlink(outside, path.join(root, "linked"), "junction");
    const result = await scanCatalog(root);
    assert.equal(result.baselines.length, 0);
    assert.equal(result.skippedFiles, 1);
});

test("symbolic-link roots are rejected", async context => {
    const parent = await temporaryDirectory(context);
    const target = await temporaryDirectory(context);
    const link = path.join(parent, "linked");
    await fs.symlink(target, link, "junction");
    await assert.rejects(scanCatalog(link), /real directory/);
});

test("concurrent mapping preserves input order rather than completion order", async () => {
    const first = deferred<number>();
    const second = deferred<number>();
    const started = deferred<void>();
    let count = 0;
    const result = mapConcurrent([first, second], 2, async item => {
        if (++count === 2) started.resolve();
        return item.promise;
    });
    await started.promise;
    second.resolve(2);
    first.resolve(1);
    assert.deepEqual(await result, [1, 2]);
});

test("concurrent mapping never starts more operations than its limit", async () => {
    const gates = Array.from({ length: 5 }, () => deferred<number>());
    const reachedLimit = deferred<void>();
    let active = 0;
    let maximum = 0;
    const result = mapConcurrent(gates, 2, async gate => {
        active++;
        maximum = Math.max(maximum, active);
        if (active === 2) reachedLimit.resolve();
        try {
            return await gate.promise;
        }
        finally {
            active--;
        }
    });
    await reachedLimit.promise;
    assert.equal(active, 2);
    for (const [index, gate] of gates.entries()) gate.resolve(index);
    assert.deepEqual(await result, [0, 1, 2, 3, 4]);
    assert.equal(maximum, 2);
});

test("mapping waits for started workers before surfacing a failure", async () => {
    const gate = deferred<number>();
    const reason = new Error("failed");
    let finished = false;
    const operation = mapConcurrent([0, 1], 2, async value => {
        if (value === 0) throw reason;
        await gate.promise;
        finished = true;
        return value;
    });
    const rejected = assert.rejects(operation, error => error === reason);
    assert.equal(finished, false);
    gate.resolve(1);
    await rejected;
    assert.equal(finished, true);
});

test("mapping rejects invalid concurrency even with empty input", async () => {
    for (const concurrency of [0, -1, 0.5, 257]) {
        await assert.rejects(mapConcurrent([], concurrency, async value => value), RangeError);
    }
    assert.deepEqual(await mapConcurrent([], 2, async value => value), []);
});

test("mapping supports cancellation without abandoning started workers", async () => {
    const controller = new AbortController();
    const gate = deferred<number>();
    const reason = new Error("cancel mapping");
    let starts = 0;
    const result = mapConcurrent([1, 2, 3], 1, async value => {
        starts++;
        await gate.promise;
        return value;
    }, controller.signal);
    controller.abort(reason);
    const rejected = assert.rejects(result, error => error === reason);
    gate.resolve(1);
    await rejected;
    assert.equal(starts, 1);
});

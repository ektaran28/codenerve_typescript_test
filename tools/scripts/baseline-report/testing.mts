import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import type {
    Baseline,
    Catalog,
    Diagnostic,
} from "./model.mts";
import { parseBaseline } from "./parser.mts";

export function diagnostic(overrides: Partial<Diagnostic> = {}): Diagnostic {
    return {
        baseline: "compiler/example.errors.txt",
        suite: "compiler",
        file: "example.ts",
        line: 1,
        column: 1,
        category: "error",
        code: 2322,
        message: "Type 'string' is not assignable to type 'number'.",
        related: [],
        headerLine: 1,
        ...overrides,
    };
}

export function baseline(name: string, diagnostics: readonly Diagnostic[]): Baseline {
    const suite = name.includes("/") ? name.split("/")[0]! : "root";
    return {
        name,
        suite,
        bytes: 0,
        lineCount: diagnostics.length,
        diagnostics: diagnostics.map(value => ({ ...value, baseline: name, suite, related: [...value.related] })),
        sections: [],
        issues: [],
    };
}

export function catalog(baselines: readonly Baseline[], root = "/baselines"): Catalog {
    return {
        root,
        baselines: [...baselines],
        issues: baselines.flatMap(baseline => baseline.issues),
        scannedFiles: baselines.length,
        skippedFiles: 0,
        bytes: baselines.reduce((total, baseline) => total + baseline.bytes, 0),
    };
}

export function sampleCatalog(): Catalog {
    return catalog([
        parseBaseline(
            "compiler/assignment.errors.txt",
            [
                "a.ts(1,5): error TS2322: Type 'string' is not assignable to type 'number'.",
                "a.ts(3,2): error TS2304: Cannot find name 'missing'.",
                "b.ts(2,1): warning TS6133: 'unused' is declared but its value is never read.",
            ].join("\n"),
        ),
        parseBaseline(
            "conformance/jsx.errors.txt",
            [
                "component.tsx(10,3): error TS2322: Type 'number' is not assignable to type 'string'.",
                "message TS9001: Informational diagnostic.",
            ].join("\n"),
        ),
        parseBaseline("compiler/empty.errors.txt", ""),
    ]);
}

export async function temporaryDirectory(context: TestContext): Promise<string> {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "typescript-baseline-report-"));
    context.after(async () => {
        const resolved = path.resolve(directory);
        if (!resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)) throw new Error("Temporary directory escaped the OS temporary root");
        await fs.rm(resolved, { recursive: true, force: true });
    });
    return directory;
}

export async function writeFixture(root: string, name: string, content: string): Promise<string> {
    const destination = path.resolve(root, name);
    const relative = path.relative(root, destination);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) throw new Error("Fixture path escaped temporary directory");
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, content, "utf8");
    return destination;
}

export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void; } {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((accept, fail) => {
        resolve = accept;
        reject = fail;
    });
    return { promise, resolve, reject };
}

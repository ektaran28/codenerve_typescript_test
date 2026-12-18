import fs from "node:fs/promises";
import path from "node:path";
import {
    type Baseline,
    type Catalog,
    compareText,
    type Diagnostic,
    isCategory,
    type ParseIssue,
    type SourceSection,
} from "./model.mts";

export interface CatalogSnapshot {
    version: 1;
    root: string;
    baselines: Baseline[];
}

export class SnapshotError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "SnapshotError";
    }
}

function object(value: unknown, label: string): Record<string, unknown> {
    if (value === null || typeof value !== "object" || Array.isArray(value)) throw new SnapshotError(`${label} must be an object`);
    return value as Record<string, unknown>;
}

function string(value: unknown, label: string): string {
    if (typeof value !== "string") throw new SnapshotError(`${label} must be a string`);
    return value;
}

function integer(value: unknown, label: string, minimum = 0): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum) throw new SnapshotError(`${label} must be an integer >= ${minimum}`);
    return value;
}

function array(value: unknown, label: string): unknown[] {
    if (!Array.isArray(value)) throw new SnapshotError(`${label} must be an array`);
    return value;
}

function optionalString(value: unknown, label: string): string | undefined {
    return value === undefined ? undefined : string(value, label);
}

function optionalInteger(value: unknown, label: string): number | undefined {
    return value === undefined ? undefined : integer(value, label, 1);
}

function readIssue(value: unknown): ParseIssue {
    const entry = object(value, "issue");
    const severity = string(entry.severity, "issue.severity");
    if (severity !== "warning" && severity !== "error") throw new SnapshotError("Unknown issue severity");
    return {
        baseline: string(entry.baseline, "issue.baseline"),
        line: integer(entry.line, "issue.line"),
        severity,
        message: string(entry.message, "issue.message"),
    };
}

function readSection(value: unknown): SourceSection {
    const entry = object(value, "section");
    return {
        file: string(entry.file, "section.file"),
        declaredErrors: integer(entry.declaredErrors, "section.declaredErrors"),
        headerLine: integer(entry.headerLine, "section.headerLine", 1),
        annotatedErrors: integer(entry.annotatedErrors, "section.annotatedErrors"),
    };
}

function readDiagnostic(value: unknown, baseline: string, suite: string): Diagnostic {
    const entry = object(value, "diagnostic");
    const category = string(entry.category, "diagnostic.category");
    if (!isCategory(category)) throw new SnapshotError(`Unknown diagnostic category ${category}`);
    if (entry.baseline !== baseline || entry.suite !== suite) throw new SnapshotError("Diagnostic does not belong to its baseline");
    const file = optionalString(entry.file, "diagnostic.file");
    const line = optionalInteger(entry.line, "diagnostic.line");
    const column = optionalInteger(entry.column, "diagnostic.column");
    if ((line === undefined) !== (column === undefined)) throw new SnapshotError("Diagnostic line and column must be supplied together");
    if (line !== undefined && file === undefined) throw new SnapshotError("Located diagnostics must have a file");
    return {
        baseline,
        suite,
        file,
        line,
        column,
        category,
        code: integer(entry.code, "diagnostic.code", 1),
        message: string(entry.message, "diagnostic.message"),
        related: array(entry.related, "diagnostic.related").map(value => string(value, "related information")),
        headerLine: integer(entry.headerLine, "diagnostic.headerLine", 1),
    };
}

export function parseSnapshot(content: string): CatalogSnapshot {
    let value: unknown;
    try {
        value = JSON.parse(content);
    }
    catch {
        throw new SnapshotError("Snapshot is not valid JSON");
    }
    const root = object(value, "snapshot");
    if (root.version !== 1) throw new SnapshotError("Unsupported snapshot version");
    const names = new Set<string>();
    const baselines = array(root.baselines, "snapshot.baselines").map(value => {
        const entry = object(value, "baseline");
        const name = string(entry.name, "baseline.name");
        const suite = string(entry.suite, "baseline.suite");
        if (name === "" || name.includes("\\") || name.startsWith("/") || name.split("/").some(segment => segment === ".." || segment === "." || segment === "")) {
            throw new SnapshotError(`Invalid baseline name ${name}`);
        }
        if (names.has(name)) throw new SnapshotError(`Duplicate baseline ${name}`);
        names.add(name);
        const baseline: Baseline = {
            name,
            suite,
            bytes: integer(entry.bytes, "baseline.bytes"),
            lineCount: integer(entry.lineCount, "baseline.lineCount"),
            diagnostics: array(entry.diagnostics, "baseline.diagnostics").map(diagnostic => readDiagnostic(diagnostic, name, suite)),
            sections: array(entry.sections, "baseline.sections").map(readSection),
            issues: array(entry.issues, "baseline.issues").map(readIssue),
        };
        return baseline;
    });
    baselines.sort((a, b) => compareText(a.name, b.name));
    return { version: 1, root: string(root.root, "snapshot.root"), baselines };
}

export function serializeSnapshot(catalog: Pick<Catalog, "root" | "baselines">): string {
    const snapshot: CatalogSnapshot = { version: 1, root: catalog.root, baselines: [...catalog.baselines].sort((a, b) => compareText(a.name, b.name)) };
    const text = JSON.stringify(snapshot, undefined, 2);
    parseSnapshot(text);
    return `${text}\n`;
}

export async function readSnapshot(fileName: string, maxBytes = 64 * 1024 * 1024): Promise<Catalog> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new RangeError("Snapshot byte limit must be positive");
    const info = await fs.stat(fileName);
    if (!info.isFile() || info.size > maxBytes) throw new SnapshotError("Snapshot is not a file or exceeds the size limit");
    const content = await fs.readFile(fileName, "utf8");
    if (Buffer.byteLength(content) > maxBytes) throw new SnapshotError("Snapshot exceeds the size limit");
    const snapshot = parseSnapshot(content);
    return {
        root: snapshot.root,
        baselines: snapshot.baselines,
        issues: snapshot.baselines.flatMap(baseline => baseline.issues),
        scannedFiles: snapshot.baselines.length,
        skippedFiles: 0,
        bytes: snapshot.baselines.reduce((total, baseline) => total + baseline.bytes, 0),
    };
}

export async function writeNewFile(fileName: string, content: string): Promise<void> {
    const absolute = path.resolve(fileName);
    await fs.mkdir(path.dirname(absolute), { recursive: true });
    await fs.writeFile(absolute, content, { flag: "wx", encoding: "utf8" });
}

import fs from "node:fs/promises";
import path from "node:path";
import {
    type Baseline,
    type Catalog,
    compareText,
    type ParseIssue,
} from "./model.mts";
import {
    parseBaseline,
    type ParseOptions,
} from "./parser.mts";
import { compileGlob } from "./query.mts";

export interface ScanOptions extends ParseOptions {
    include?: readonly string[];
    exclude?: readonly string[];
    maxFiles?: number;
    maxFileBytes?: number;
    maxTotalBytes?: number;
    concurrency?: number;
    signal?: AbortSignal;
}

export interface ScanEntry {
    name: string;
    absolutePath: string;
    bytes: number;
}

export interface Discovery {
    root: string;
    entries: ScanEntry[];
    issues: ParseIssue[];
    skipped: number;
    bytes: number;
}

function positiveOption(value: number | undefined, fallback: number, name: string): number {
    const result = value ?? fallback;
    if (!Number.isSafeInteger(result) || result <= 0) throw new RangeError(`${name} must be a positive integer`);
    return result;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

export function isWithinDirectory(root: string, target: string): boolean {
    const relative = path.relative(path.resolve(root), path.resolve(target));
    return relative === "" || (!path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`));
}

export async function discoverBaselines(directory: string, options: ScanOptions = {}): Promise<Discovery> {
    const root = path.resolve(directory);
    const info = await fs.lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error(`Baseline root must be a real directory: ${root}`);
    const maxFiles = positiveOption(options.maxFiles, 100_000, "maxFiles");
    const maxFileBytes = positiveOption(options.maxFileBytes, 16 * 1024 * 1024, "maxFileBytes");
    const maxTotalBytes = positiveOption(options.maxTotalBytes, 512 * 1024 * 1024, "maxTotalBytes");
    const includes = (options.include?.length ? options.include : ["**/*.errors.txt"]).map(pattern => compileGlob(pattern));
    const excludes = (options.exclude ?? []).map(pattern => compileGlob(pattern));
    const entries: ScanEntry[] = [];
    const issues: ParseIssue[] = [];
    const pending = [root];
    let skipped = 0;
    let bytes = 0;
    while (pending.length) {
        options.signal?.throwIfAborted();
        const current = pending.pop()!;
        const children = await fs.readdir(current, { withFileTypes: true });
        children.sort((a, b) => compareText(a.name, b.name));
        const subdirectories: string[] = [];
        for (const child of children) {
            options.signal?.throwIfAborted();
            const absolutePath = path.join(current, child.name);
            const name = path.relative(root, absolutePath).split(path.sep).join("/");
            if (!isWithinDirectory(root, absolutePath)) throw new Error(`Baseline path escaped root: ${name}`);
            if (child.isSymbolicLink()) {
                skipped++;
                continue;
            }
            if (child.isDirectory()) {
                if (child.name !== ".git" && child.name !== "node_modules") subdirectories.push(absolutePath);
                continue;
            }
            if (!child.isFile() || !includes.some(matches => matches(name)) || excludes.some(matches => matches(name))) {
                skipped++;
                continue;
            }
            if (entries.length >= maxFiles) throw new Error(`Baseline file limit of ${maxFiles} exceeded`);
            const stat = await fs.lstat(absolutePath);
            if (!stat.isFile() || stat.isSymbolicLink()) {
                skipped++;
                continue;
            }
            if (stat.size > maxFileBytes) {
                issues.push({ baseline: name, line: 0, severity: "error", message: `File exceeds ${maxFileBytes} byte limit` });
                skipped++;
                continue;
            }
            if (bytes + stat.size > maxTotalBytes) throw new Error(`Baseline byte limit of ${maxTotalBytes} exceeded`);
            bytes += stat.size;
            entries.push({ name, absolutePath, bytes: stat.size });
        }
        pending.push(...subdirectories.reverse());
    }
    entries.sort((a, b) => compareText(a.name, b.name));
    return { root, entries, issues, skipped, bytes };
}

export async function mapConcurrent<T, R>(items: readonly T[], concurrency: number, operation: (item: T, index: number) => Promise<R>, signal?: AbortSignal): Promise<R[]> {
    if (!Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > 256) throw new RangeError("Concurrency must be between 1 and 256");
    const results = new Array<R>(items.length);
    let cursor = 0;
    let failure: { error: unknown; } | undefined;
    async function worker(): Promise<void> {
        while (!failure) {
            try {
                signal?.throwIfAborted();
                const index = cursor++;
                if (index >= items.length) return;
                results[index] = await operation(items[index]!, index);
            }
            catch (error) {
                failure ??= { error };
            }
        }
    }
    await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
    signal?.throwIfAborted();
    if (failure) throw failure.error;
    return results;
}

export async function scanCatalog(directory: string, options: ScanOptions = {}): Promise<Catalog> {
    const concurrency = positiveOption(options.concurrency, 8, "concurrency");
    if (concurrency > 256) throw new RangeError("Concurrency must not exceed 256");
    const discovered = await discoverBaselines(directory, options);
    const maxFileBytes = options.maxFileBytes ?? 16 * 1024 * 1024;
    const baselines = await mapConcurrent(discovered.entries, concurrency, async entry => {
        try {
            const content = await fs.readFile(entry.absolutePath, { encoding: "utf8", signal: options.signal });
            if (Buffer.byteLength(content) > maxFileBytes) throw new Error("File grew beyond the configured size limit");
            return parseBaseline(entry.name, content, options);
        }
        catch (error) {
            options.signal?.throwIfAborted();
            const issue: ParseIssue = { baseline: entry.name, line: 0, severity: "error", message: errorMessage(error) };
            const baseline: Baseline = { name: entry.name, suite: entry.name.includes("/") ? entry.name.split("/")[0]! : "root", bytes: 0, lineCount: 0, diagnostics: [], sections: [], issues: [issue] };
            return baseline;
        }
    }, options.signal);
    return {
        root: discovered.root,
        baselines,
        issues: [...discovered.issues, ...baselines.flatMap(baseline => baseline.issues)],
        scannedFiles: baselines.length,
        skippedFiles: discovered.skipped,
        bytes: baselines.reduce((total, baseline) => total + baseline.bytes, 0),
    };
}

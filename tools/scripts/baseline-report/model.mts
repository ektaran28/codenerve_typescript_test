import type { PolicyAudit } from "./policy.mts";

export const categories = ["error", "warning", "suggestion", "message"] as const;
export type Category = typeof categories[number];
export type IssueSeverity = "warning" | "error";

export interface Diagnostic {
    baseline: string;
    suite: string;
    file: string | undefined;
    line: number | undefined;
    column: number | undefined;
    category: Category;
    code: number;
    message: string;
    related: string[];
    headerLine: number;
}

export interface SourceSection {
    file: string;
    declaredErrors: number;
    headerLine: number;
    annotatedErrors: number;
}

export interface ParseIssue {
    baseline: string;
    line: number;
    severity: IssueSeverity;
    message: string;
}

export interface Baseline {
    name: string;
    suite: string;
    bytes: number;
    lineCount: number;
    diagnostics: Diagnostic[];
    sections: SourceSection[];
    issues: ParseIssue[];
}

export interface Catalog {
    root: string;
    baselines: Baseline[];
    issues: ParseIssue[];
    scannedFiles: number;
    skippedFiles: number;
    bytes: number;
}

export type GroupField = "code" | "category" | "suite" | "file" | "baseline";
export type SortField = "count" | "key";
export type ChangeStatus = "added" | "removed" | "changed" | "unchanged";
export type OutputFormat = "text" | "json" | "csv" | "html" | "sarif";

export interface Group {
    key: string;
    count: number;
    baselines: number;
    files: number;
    codes: number[];
    sample: string;
}

export interface Distribution {
    count: number;
    sum: number;
    minimum: number;
    maximum: number;
    mean: number;
    median: number;
    p90: number;
    p95: number;
    p99: number;
    standardDeviation: number;
}

export interface Summary {
    baselines: number;
    emptyBaselines: number;
    diagnostics: number;
    sourceFiles: number;
    uniqueCodes: number;
    categories: Record<Category, number>;
    byCode: Group[];
    bySuite: Group[];
    byFile: Group[];
    byBaseline: Group[];
    diagnosticsPerBaseline: Distribution;
}

export interface CountChange {
    key: string;
    before: number;
    after: number;
    delta: number;
    percentChange: number | undefined;
}

export interface FileChange {
    name: string;
    status: ChangeStatus;
    before: number;
    after: number;
    added: number;
    removed: number;
    unchanged: number;
}

export interface Comparison {
    added: Diagnostic[];
    removed: Diagnostic[];
    unchanged: number;
    files: FileChange[];
    codes: CountChange[];
    categories: CountChange[];
    suites: CountChange[];
    before: number;
    after: number;
}

export interface Report {
    version: 1;
    title: string;
    root: string;
    query: string;
    group: GroupField;
    summary: Summary;
    groups: Group[];
    diagnostics: Diagnostic[];
    issues: ParseIssue[];
    comparison: Comparison | undefined;
    policy?: PolicyAudit;
    limit: number;
}

export function compareText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

export function suiteOf(name: string): string {
    const normalized = name.replaceAll("\\", "/");
    const slash = normalized.indexOf("/");
    return slash < 0 ? "root" : normalized.slice(0, slash);
}

export function isCategory(value: string): value is Category {
    return categories.some(category => category === value);
}

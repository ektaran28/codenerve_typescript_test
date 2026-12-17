import {
    type Baseline,
    categories,
    compareText,
    type Diagnostic,
    type Group,
    type GroupField,
    type SortField,
    type Summary,
} from "./model.mts";
import { distribution } from "./statistics.mts";

export interface AggregateOptions {
    sort?: SortField;
    descending?: boolean;
    limit?: number;
}

interface GroupAccumulator {
    key: string;
    count: number;
    baselines: Set<string>;
    files: Set<string>;
    codes: Set<number>;
    sample: string;
}

export function groupKey(diagnostic: Diagnostic, field: GroupField): string {
    switch (field) {
        case "code":
            return `TS${diagnostic.code}`;
        case "category":
            return diagnostic.category;
        case "suite":
            return diagnostic.suite;
        case "file":
            return diagnostic.file ?? "<global>";
        case "baseline":
            return diagnostic.baseline;
    }
}

export function aggregate(diagnostics: readonly Diagnostic[], field: GroupField, options: AggregateOptions = {}): Group[] {
    const groups = new Map<string, GroupAccumulator>();
    for (const diagnostic of diagnostics) {
        const key = groupKey(diagnostic, field);
        let group = groups.get(key);
        if (!group) {
            group = { key, count: 0, baselines: new Set(), files: new Set(), codes: new Set(), sample: diagnostic.message };
            groups.set(key, group);
        }
        group.count++;
        group.baselines.add(diagnostic.baseline);
        if (diagnostic.file !== undefined) group.files.add(diagnostic.file);
        group.codes.add(diagnostic.code);
        if (compareText(diagnostic.message, group.sample) < 0) group.sample = diagnostic.message;
    }
    const result = [...groups.values()].map(group => ({
        key: group.key,
        count: group.count,
        baselines: group.baselines.size,
        files: group.files.size,
        codes: [...group.codes].sort((a, b) => a - b),
        sample: group.sample,
    }));
    return sortGroups(result, options);
}

export function sortGroups(groups: readonly Group[], options: AggregateOptions = {}): Group[] {
    const field = options.sort ?? "count";
    const descending = options.descending ?? field === "count";
    const direction = descending ? -1 : 1;
    const sorted = [...groups].sort((a, b) => {
        const primary = field === "count" ? a.count - b.count : compareText(a.key, b.key);
        return primary === 0 ? compareText(a.key, b.key) : primary * direction;
    });
    if (options.limit === undefined) return sorted;
    if (!Number.isSafeInteger(options.limit) || options.limit < 0) throw new RangeError("Group limit must be a nonnegative integer");
    return sorted.slice(0, options.limit);
}

export function summarize(baselines: readonly Baseline[]): Summary {
    const diagnostics = baselines.flatMap(baseline => baseline.diagnostics);
    const categoryCounts = Object.fromEntries(categories.map(category => [category, 0])) as Summary["categories"];
    const files = new Set<string>();
    const codes = new Set<number>();
    for (const diagnostic of diagnostics) {
        categoryCounts[diagnostic.category]++;
        if (diagnostic.file !== undefined) files.add(diagnostic.file);
        codes.add(diagnostic.code);
    }
    return {
        baselines: baselines.length,
        emptyBaselines: baselines.filter(baseline => baseline.diagnostics.length === 0).length,
        diagnostics: diagnostics.length,
        sourceFiles: files.size,
        uniqueCodes: codes.size,
        categories: categoryCounts,
        byCode: aggregate(diagnostics, "code"),
        bySuite: aggregate(diagnostics, "suite"),
        byFile: aggregate(diagnostics, "file"),
        byBaseline: aggregate(diagnostics, "baseline"),
        diagnosticsPerBaseline: distribution(baselines.map(baseline => baseline.diagnostics.length)),
    };
}

export function selectBaselines(baselines: readonly Baseline[], predicate: (diagnostic: Diagnostic) => boolean): Baseline[] {
    return baselines.map(baseline => ({ ...baseline, diagnostics: baseline.diagnostics.filter(predicate) }));
}

export function sortDiagnostics(diagnostics: readonly Diagnostic[]): Diagnostic[] {
    return [...diagnostics].sort((a, b) =>
        compareText(a.baseline, b.baseline)
        || compareText(a.file ?? "", b.file ?? "")
        || (a.line ?? 0) - (b.line ?? 0)
        || (a.column ?? 0) - (b.column ?? 0)
        || a.code - b.code
        || compareText(a.category, b.category)
        || compareText(a.message, b.message)
    );
}

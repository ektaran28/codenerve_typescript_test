import {
    aggregate,
    selectBaselines,
    sortDiagnostics,
    summarize,
} from "./aggregate.mts";
import {
    checkBudgets,
    compareCatalogs,
} from "./compare.mts";
import type {
    Catalog,
    Report,
} from "./model.mts";
import type { Options } from "./options.mts";
import { compileQuery } from "./query.mts";

export interface ReportResult {
    report: Report;
    exitCode: number;
    notices: string[];
}

export function buildReport(current: Catalog, previous: Catalog | undefined, options: Options): ReportResult {
    const query = compileQuery(options.query);
    const baselines = selectBaselines(current.baselines, query.matches);
    const oldBaselines = previous ? selectBaselines(previous.baselines, query.matches) : undefined;
    const diagnostics = sortDiagnostics(baselines.flatMap(baseline => baseline.diagnostics));
    const comparison = oldBaselines ? compareCatalogs(oldBaselines, baselines, {
        ignoreLocations: options.ignoreLocations,
        ignoreWhitespace: options.ignoreWhitespace,
        includeUnchanged: options.includeUnchanged,
    }) : undefined;
    const issues = [...(previous?.issues ?? []), ...current.issues];
    const report: Report = {
        version: 1,
        title: options.title,
        root: current.root,
        query: options.query,
        group: options.group,
        summary: summarize(baselines),
        groups: aggregate(diagnostics, options.group, {
            sort: options.sort,
            descending: options.ascending ? false : options.sort === "count",
        }),
        diagnostics,
        issues,
        comparison,
        limit: options.limit,
    };
    const notices: string[] = [];
    let exitCode = 0;
    if (comparison) {
        if (options.failOnRegression && comparison.added.length > 0) {
            exitCode = 1;
            notices.push(`${comparison.added.length} added diagnostics exceeded --fail-on-regression`);
        }
        for (const violation of checkBudgets(comparison, options.budget)) {
            exitCode = 1;
            notices.push(`${violation.scope}: ${violation.actual} added diagnostics exceed budget ${violation.allowed}`);
        }
    }
    if (options.strict && issues.length) {
        exitCode = 2;
        notices.push(`${issues.length} scanning or parsing issues in strict mode`);
    }
    return { report, exitCode, notices };
}

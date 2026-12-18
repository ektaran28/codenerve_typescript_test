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
import {
    evaluatePolicy,
    type PolicyAudit,
    type SuppressionPolicy,
} from "./policy.mts";
import { compileQuery } from "./query.mts";

export interface ReportResult {
    report: Report;
    exitCode: number;
    notices: string[];
}

export function buildReport(current: Catalog, previous: Catalog | undefined, options: Options, policy?: SuppressionPolicy): ReportResult {
    const query = compileQuery(options.query);
    let baselines = selectBaselines(current.baselines, query.matches);
    let oldBaselines = previous ? selectBaselines(previous.baselines, query.matches) : undefined;
    let policyAudit: PolicyAudit | undefined;
    if (policy) {
        const date = options.policyDate ?? new Date().toISOString().slice(0, 10);
        const evaluation = evaluatePolicy(sortDiagnostics(baselines.flatMap(baseline => baseline.diagnostics)), policy, date);
        const kept = new Set(evaluation.kept);
        baselines = selectBaselines(baselines, diagnostic => kept.has(diagnostic));
        let previousSuppressed = 0;
        if (oldBaselines) {
            const oldEvaluation = evaluatePolicy(sortDiagnostics(oldBaselines.flatMap(baseline => baseline.diagnostics)), policy, date);
            const oldKept = new Set(oldEvaluation.kept);
            oldBaselines = selectBaselines(oldBaselines, diagnostic => oldKept.has(diagnostic));
            previousSuppressed = oldEvaluation.suppressed.length;
        }
        policyAudit = { date, suppressed: evaluation.suppressed, rules: evaluation.rules, previousSuppressed };
    }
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
        ...(policyAudit ? { policy: policyAudit } : {}),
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

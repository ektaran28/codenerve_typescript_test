import {
    aggregate,
    sortDiagnostics,
} from "./aggregate.mts";
import {
    type Baseline,
    type ChangeStatus,
    compareText,
    type Comparison,
    type CountChange,
    type Diagnostic,
    type FileChange,
    type GroupField,
} from "./model.mts";

export interface CompareOptions {
    ignoreLocations?: boolean;
    ignoreWhitespace?: boolean;
    includeUnchanged?: boolean;
}

export function diagnosticFingerprint(diagnostic: Diagnostic, options: CompareOptions = {}): string {
    return JSON.stringify([
        diagnostic.baseline,
        diagnostic.file ?? "",
        options.ignoreLocations ? 0 : diagnostic.line ?? 0,
        options.ignoreLocations ? 0 : diagnostic.column ?? 0,
        diagnostic.category,
        diagnostic.code,
        options.ignoreWhitespace ? diagnostic.message.replace(/\s+/g, " ").trim() : diagnostic.message,
        diagnostic.related,
    ]);
}

interface DiagnosticDifference {
    added: Diagnostic[];
    removed: Diagnostic[];
    unchanged: number;
}

export function diffDiagnostics(before: readonly Diagnostic[], after: readonly Diagnostic[], options: CompareOptions = {}): DiagnosticDifference {
    const available = new Map<string, Diagnostic[]>();
    for (const diagnostic of before) {
        const key = diagnosticFingerprint(diagnostic, options);
        const bucket = available.get(key);
        if (bucket) bucket.push(diagnostic);
        else available.set(key, [diagnostic]);
    }
    const added: Diagnostic[] = [];
    let unchanged = 0;
    for (const diagnostic of after) {
        const key = diagnosticFingerprint(diagnostic, options);
        const bucket = available.get(key);
        if (bucket?.length) {
            bucket.pop();
            unchanged++;
            if (bucket.length === 0) available.delete(key);
        }
        else added.push(diagnostic);
    }
    return {
        added: sortDiagnostics(added),
        removed: sortDiagnostics([...available.values()].flat()),
        unchanged,
    };
}

export function countChanges(before: readonly Diagnostic[], after: readonly Diagnostic[], field: GroupField): CountChange[] {
    const oldCounts = new Map(aggregate(before, field).map(group => [group.key, group.count]));
    const newCounts = new Map(aggregate(after, field).map(group => [group.key, group.count]));
    const keys = new Set([...oldCounts.keys(), ...newCounts.keys()]);
    return [...keys].map(key => {
        const previous = oldCounts.get(key) ?? 0;
        const current = newCounts.get(key) ?? 0;
        const delta = current - previous;
        return {
            key,
            before: previous,
            after: current,
            delta,
            percentChange: previous === 0 ? undefined : current === 0 ? -100 : delta / current * 100,
        };
    }).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || compareText(a.key, b.key));
}

function uniqueBaselines(baselines: readonly Baseline[]): Map<string, Baseline> {
    const result = new Map<string, Baseline>();
    for (const baseline of baselines) {
        if (result.has(baseline.name)) throw new Error(`Duplicate baseline name: ${baseline.name}`);
        result.set(baseline.name, baseline);
    }
    return result;
}

export function compareCatalogs(before: readonly Baseline[], after: readonly Baseline[], options: CompareOptions = {}): Comparison {
    const previous = uniqueBaselines(before);
    const current = uniqueBaselines(after);
    const names = [...new Set([...previous.keys(), ...current.keys()])].sort(compareText);
    const files: FileChange[] = [];
    const added: Diagnostic[] = [];
    const removed: Diagnostic[] = [];
    let unchanged = 0;
    for (const name of names) {
        const oldBaseline = previous.get(name);
        const newBaseline = current.get(name);
        const oldDiagnostics = oldBaseline?.diagnostics ?? [];
        const newDiagnostics = newBaseline?.diagnostics ?? [];
        const difference = diffDiagnostics(oldDiagnostics, newDiagnostics, options);
        added.push(...difference.added);
        removed.push(...difference.removed);
        unchanged += difference.unchanged;
        const status: ChangeStatus = !oldBaseline ? "added" : !newBaseline ? "removed" : difference.added.length || difference.removed.length ? "changed" : "unchanged";
        if (status !== "unchanged" || options.includeUnchanged) {
            files.push({
                name,
                status,
                before: oldDiagnostics.length,
                after: newDiagnostics.length,
                added: difference.added.length,
                removed: difference.removed.length,
                unchanged: difference.unchanged,
            });
        }
    }
    const oldDiagnostics = before.flatMap(baseline => baseline.diagnostics);
    const newDiagnostics = after.flatMap(baseline => baseline.diagnostics);
    return {
        added: sortDiagnostics(added),
        removed: sortDiagnostics(removed),
        unchanged,
        files,
        codes: countChanges(oldDiagnostics, newDiagnostics, "code"),
        categories: countChanges(oldDiagnostics, newDiagnostics, "category"),
        suites: countChanges(oldDiagnostics, newDiagnostics, "suite"),
        before: oldDiagnostics.length,
        after: newDiagnostics.length,
    };
}

export interface RegressionBudget {
    total?: number;
    perCode?: ReadonlyMap<number, number>;
}

export interface BudgetViolation {
    scope: string;
    allowed: number;
    actual: number;
}

export function checkBudgets(comparison: Comparison, budget: RegressionBudget): BudgetViolation[] {
    const violations: BudgetViolation[] = [];
    const check = (scope: string, allowed: number, actual: number) => {
        if (!Number.isSafeInteger(allowed) || allowed < 0) throw new RangeError("Regression budgets must be nonnegative integers");
        if (actual > allowed) violations.push({ scope, allowed, actual });
    };
    if (budget.total !== undefined) check("total", budget.total, comparison.added.length);
    for (const [code, allowed] of budget.perCode ?? []) {
        if (!Number.isSafeInteger(code) || code <= 0) throw new RangeError("Diagnostic codes must be positive integers");
        check(`TS${code}`, allowed, comparison.added.filter(diagnostic => diagnostic.code === code).length);
    }
    return violations;
}

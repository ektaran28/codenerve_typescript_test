import { renderHtml } from "./html.mts";
import type {
    CountChange,
    Diagnostic,
    Group,
    OutputFormat,
    Report,
} from "./model.mts";
import { diagnosticLocation } from "./parser.mts";
import { renderSarif } from "./sarif.mts";
import {
    formatNumber,
    formatPercent,
} from "./statistics.mts";

export interface TableColumn<T> {
    title: string;
    value: (row: T) => string;
    align?: "left" | "right";
    width?: number;
}

export function singleLine(value: string): string {
    return value.replace(/[\r\n\t]+/g, " ").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u001b]/g, "");
}

export function truncate(value: string, width: number): string {
    if (!Number.isSafeInteger(width) || width < 1) throw new RangeError("Column width must be positive");
    const characters = Array.from(singleLine(value));
    return characters.length <= width ? characters.join("") : width === 1 ? "…" : characters.slice(0, width - 1).join("") + "…";
}

export function renderTable<T>(rows: readonly T[], columns: readonly TableColumn<T>[]): string {
    if (!columns.length) return "";
    const cells = rows.map(row => columns.map(column => singleLine(column.value(row))));
    const widths = columns.map((column, index) => {
        const requested = column.width ?? 80;
        if (!Number.isSafeInteger(requested) || requested < 1) throw new RangeError("Column width must be positive");
        return Math.min(requested, Math.max(Array.from(column.title).length, ...cells.map(row => Array.from(row[index]!).length)));
    });
    const line = (values: string[]) =>
        values.map((value, index) => {
            const text = truncate(value, widths[index]!);
            const padding = " ".repeat(widths[index]! - Array.from(text).length);
            return columns[index]!.align === "right" ? padding + text : text + padding;
        }).join("  ").trimEnd();
    return [line(columns.map(column => column.title)), widths.map(width => "-".repeat(width)).join("  "), ...cells.map(line)].join("\n");
}

function groupTable(groups: readonly Group[]): string {
    return renderTable(groups, [
        { title: "Group", value: row => row.key, width: 58 },
        { title: "Count", value: row => String(row.count), align: "right" },
        { title: "Baselines", value: row => String(row.baselines), align: "right" },
        { title: "Files", value: row => String(row.files), align: "right" },
        { title: "Sample", value: row => row.sample, width: 90 },
    ]);
}

function changesTable(changes: readonly CountChange[]): string {
    return renderTable(changes, [
        { title: "Code", value: row => row.key },
        { title: "Before", value: row => String(row.before), align: "right" },
        { title: "After", value: row => String(row.after), align: "right" },
        { title: "Delta", value: row => `${row.delta > 0 ? "+" : ""}${row.delta}`, align: "right" },
        { title: "Percent", value: row => formatPercent(row.percentChange), align: "right" },
    ]);
}

export function renderText(report: Report): string {
    const { summary, limit } = report;
    const lines = [
        singleLine(report.title),
        `Root: ${singleLine(report.root)}`,
        ...(report.query ? [`Query: ${singleLine(report.query)}`] : []),
        "",
        `Baselines: ${summary.baselines} (${summary.emptyBaselines} without matching diagnostics)`,
        `Diagnostics: ${summary.diagnostics}; codes: ${summary.uniqueCodes}; source files: ${summary.sourceFiles}`,
        `Categories: ${Object.entries(summary.categories).map(([category, count]) => `${category}=${count}`).join(", ")}`,
        `Diagnostics per baseline: mean=${formatNumber(summary.diagnosticsPerBaseline.mean)}, median=${formatNumber(summary.diagnosticsPerBaseline.median)}, p95=${formatNumber(summary.diagnosticsPerBaseline.p95)}, max=${summary.diagnosticsPerBaseline.maximum}`,
        "",
        `Groups by ${report.group} (showing ${Math.min(limit, report.groups.length)} of ${report.groups.length})`,
        groupTable(report.groups.slice(0, limit)),
    ];
    if (report.comparison) {
        const comparison = report.comparison;
        lines.push(
            "",
            `Comparison: ${comparison.before} → ${comparison.after} diagnostics`,
            `Added: ${comparison.added.length}; removed: ${comparison.removed.length}; unchanged: ${comparison.unchanged}`,
            "",
            "Diagnostic code changes",
            changesTable(comparison.codes.slice(0, limit)),
            "",
            "Baseline changes",
            renderTable(comparison.files.slice(0, limit), [
                { title: "Baseline", value: row => row.name, width: 70 },
                { title: "Status", value: row => row.status },
                { title: "Added", value: row => String(row.added), align: "right" },
                { title: "Removed", value: row => String(row.removed), align: "right" },
            ]),
        );
    }
    if (report.policy) {
        lines.push(
            "",
            `Suppression policy (${report.policy.date}): ${report.policy.suppressed.length} current and ${report.policy.previousSuppressed} previous diagnostics suppressed`,
            renderTable(report.policy.rules.slice(0, limit), [
                { title: "Rule", value: row => row.id, width: 40 },
                { title: "State", value: row => row.expired ? "expired" : "active" },
                { title: "Matched", value: row => String(row.matched), align: "right" },
                { title: "Suppressed", value: row => String(row.suppressed), align: "right" },
                { title: "Limited", value: row => String(row.limited), align: "right" },
                { title: "Reason", value: row => row.reason, width: 80 },
            ]),
        );
    }
    if (report.issues.length) {
        lines.push("", `Issues (${report.issues.length})`);
        for (const issue of report.issues.slice(0, limit)) {
            lines.push(`${singleLine(issue.baseline)}:${issue.line}: ${issue.severity}: ${singleLine(issue.message)}`);
        }
    }
    return `${lines.join("\n")}\n`;
}

export function csvCell(value: string | number | undefined): string {
    if (value === undefined) return "";
    let text = String(value);
    if (typeof value === "string" && /^[\s]*[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function renderCsv(report: Report): string {
    const columns = ["change", "baseline", "suite", "file", "line", "column", "category", "code", "message", "related"];
    if (report.policy) columns.push("policyRule", "policyReason");
    const rows: (string | number | undefined)[][] = [columns];
    const add = (diagnostic: Diagnostic, change: string, ruleId = "", reason = "") => {
        const row: (string | number | undefined)[] = [
            change,
            diagnostic.baseline,
            diagnostic.suite,
            diagnostic.file,
            diagnostic.line,
            diagnostic.column,
            diagnostic.category,
            diagnostic.code,
            diagnostic.message,
            diagnostic.related.join("\n"),
        ];
        if (report.policy) row.push(ruleId, reason);
        rows.push(row);
    };
    if (report.comparison) {
        for (const diagnostic of report.comparison.added) add(diagnostic, "added");
        for (const diagnostic of report.comparison.removed) add(diagnostic, "removed");
    }
    else {
        for (const diagnostic of report.diagnostics) add(diagnostic, "current");
    }
    for (const suppressed of report.policy?.suppressed ?? []) add(suppressed.diagnostic, "suppressed", suppressed.ruleId, suppressed.reason);
    return `${rows.map(row => row.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

export function renderJson(report: Report): string {
    return `${JSON.stringify(report, undefined, 2)}\n`;
}

export function renderReport(report: Report, format: OutputFormat): string {
    switch (format) {
        case "text":
            return renderText(report);
        case "json":
            return renderJson(report);
        case "csv":
            return renderCsv(report);
        case "html":
            return renderHtml(report);
        case "sarif":
            return renderSarif(report);
    }
}

export function diagnosticPreview(diagnostic: Diagnostic, width = 120): string {
    return truncate(`${diagnosticLocation(diagnostic)} TS${diagnostic.code}: ${diagnostic.message}`, width);
}

import { createHash } from "node:crypto";
import type { Report } from "./model.mts";

export function escapeHtml(value: string): string {
    return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export function scriptJson(value: unknown): string {
    const json = JSON.stringify(value);
    if (json === undefined) throw new TypeError("Cannot serialize undefined as report data");
    return json.replaceAll("<", "\\u003c").replaceAll(">", "\\u003e").replaceAll("&", "\\u0026").replaceAll("\u2028", "\\u2028").replaceAll("\u2029", "\\u2029");
}

function browserReport(report: Report): void {
    const requireElement = <T extends HTMLElement>(id: string): T => {
        const element = document.getElementById(id);
        if (!element) throw new Error(`Missing report element ${id}`);
        return element as T;
    };
    const body = requireElement<HTMLTableSectionElement>("rows");
    const head = requireElement<HTMLTableSectionElement>("columns");
    const search = requireElement<HTMLInputElement>("search");
    const category = requireElement<HTMLSelectElement>("category");
    const suite = requireElement<HTMLSelectElement>("suite");
    const view = requireElement<HTMLSelectElement>("view");
    const size = requireElement<HTMLSelectElement>("page-size");
    const position = requireElement<HTMLElement>("position");
    const count = requireElement<HTMLElement>("count");
    const previous = requireElement<HTMLButtonElement>("previous");
    const next = requireElement<HTMLButtonElement>("next");
    const empty = requireElement<HTMLElement>("empty");
    const details = requireElement<HTMLElement>("details");
    let page = 0;
    let sortColumn = "";
    let descending = false;
    let selected: number | undefined;

    type Row = { values: Record<string, string | number>; detail: string; };
    type Column = { key: string; title: string; };

    const diagnosticColumns: Column[] = [
        { key: "code", title: "Code" },
        { key: "category", title: "Category" },
        { key: "baseline", title: "Baseline" },
        { key: "file", title: "Source" },
        { key: "line", title: "Line" },
        { key: "message", title: "Message" },
    ];

    const groupColumns: Column[] = [
        { key: "key", title: "Group" },
        { key: "count", title: "Diagnostics" },
        { key: "baselines", title: "Baselines" },
        { key: "files", title: "Source files" },
        { key: "sample", title: "Sample message" },
    ];

    const changeColumns: Column[] = [
        { key: "key", title: "Code" },
        { key: "before", title: "Before" },
        { key: "after", title: "After" },
        { key: "delta", title: "Change" },
        { key: "percent", title: "Percent change" },
    ];

    const issueColumns: Column[] = [
        { key: "baseline", title: "Baseline" },
        { key: "line", title: "Line" },
        { key: "severity", title: "Severity" },
        { key: "message", title: "Message" },
    ];

    function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string): HTMLElementTagNameMap[K] {
        const result = document.createElement(tag);
        if (text !== undefined) result.textContent = text;
        return result;
    }

    function addOptions(select: HTMLSelectElement, values: string[]): void {
        for (const value of values) {
            const option = element("option", value);
            option.value = value;
            select.append(option);
        }
    }

    const allDiagnostics = [...report.diagnostics, ...(report.policy?.suppressed.map(entry => entry.diagnostic) ?? [])];
    const suppressionReasons = new Map(report.policy?.suppressed.map(entry => [entry.diagnostic, `${entry.ruleId}: ${entry.reason}`]));
    addOptions(category, [...new Set(allDiagnostics.map(diagnostic => diagnostic.category))].sort());
    addOptions(suite, [...new Set(allDiagnostics.map(diagnostic => diagnostic.suite))].sort());
    if (!report.policy) view.querySelector('option[value="suppressed"]')?.remove();
    if (!report.comparison) {
        for (const option of [...view.options]) {
            if (option.value === "added" || option.value === "removed" || option.value === "changes") option.remove();
        }
    }

    function columns(): Column[] {
        if (view.value === "groups") return groupColumns;
        if (view.value === "changes") return changeColumns;
        if (view.value === "issues") return issueColumns;
        return diagnosticColumns;
    }

    function rows(): Row[] {
        if (view.value === "groups") {
            return report.groups.map(group => ({
                values: { key: group.key, count: group.count, baselines: group.baselines, files: group.files, sample: group.sample },
                detail: `${group.key}\nCodes: ${group.codes.map(code => `TS${code}`).join(", ")}\n\n${group.sample}`,
            }));
        }
        if (view.value === "changes") {
            return (report.comparison?.codes ?? []).map(change => ({
                values: { key: change.key, before: change.before, after: change.after, delta: change.delta, percent: change.percentChange === undefined ? "new" : `${change.percentChange.toFixed(2)}%` },
                detail: `${change.key}: ${change.before} → ${change.after}`,
            }));
        }
        if (view.value === "issues") {
            return report.issues.map(issue => ({ values: { ...issue }, detail: issue.message }));
        }
        const diagnostics = view.value === "added" ? report.comparison?.added ?? [] : view.value === "removed" ? report.comparison?.removed ?? [] : view.value === "suppressed" ? report.policy?.suppressed.map(entry => entry.diagnostic) ?? [] : report.diagnostics;
        return diagnostics.filter(diagnostic =>
            (!category.value || diagnostic.category === category.value)
            && (!suite.value || diagnostic.suite === suite.value)
        ).map(diagnostic => ({
            values: {
                code: diagnostic.code,
                category: diagnostic.category,
                baseline: diagnostic.baseline,
                file: diagnostic.file ?? "<global>",
                line: diagnostic.line ?? "",
                message: diagnostic.message.split("\n")[0] ?? "",
            },
            detail: `${diagnostic.baseline}\n${diagnostic.file ?? "<global>"}${diagnostic.line === undefined ? "" : `(${diagnostic.line},${diagnostic.column})`}\n${diagnostic.category} TS${diagnostic.code}\n\n${diagnostic.message}${diagnostic.related.length ? `\n\nRelated information:\n${diagnostic.related.join("\n")}` : ""}${view.value === "suppressed" ? `\n\nSuppressed by ${suppressionReasons.get(diagnostic) ?? "policy"}` : ""}`,
        }));
    }

    function filteredRows(): Row[] {
        const needle = search.value.trim().toLowerCase();
        const result = rows().filter(row => !needle || Object.values(row.values).some(value => String(value).toLowerCase().includes(needle)) || row.detail.toLowerCase().includes(needle));
        if (sortColumn) {
            result.sort((a, b) => {
                const left = a.values[sortColumn] ?? "";
                const right = b.values[sortColumn] ?? "";
                const value = typeof left === "number" && typeof right === "number" ? left - right : String(left) < String(right) ? -1 : String(left) > String(right) ? 1 : 0;
                return descending ? -value : value;
            });
        }
        return result;
    }

    function showDetail(row: Row, index: number): void {
        selected = index;
        details.textContent = row.detail;
        details.hidden = false;
        for (const [rowIndex, element] of [...body.rows].entries()) element.setAttribute("aria-selected", String(rowIndex === index));
    }

    function render(): void {
        const values = filteredRows();
        const pageSize = Number(size.value);
        const pages = Math.max(1, Math.ceil(values.length / pageSize));
        page = Math.min(Math.max(page, 0), pages - 1);
        body.replaceChildren();
        head.replaceChildren();
        const header = element("tr");
        const visibleColumns = columns();
        for (const column of visibleColumns) {
            const th = element("th");
            th.scope = "col";
            th.setAttribute("aria-sort", sortColumn === column.key ? descending ? "descending" : "ascending" : "none");
            const button = element("button", column.title);
            button.type = "button";
            button.addEventListener("click", () => {
                descending = sortColumn === column.key ? !descending : false;
                sortColumn = column.key;
                page = 0;
                render();
            });
            th.append(button);
            header.append(th);
        }
        head.append(header);
        const visible = values.slice(page * pageSize, (page + 1) * pageSize);
        for (const [index, row] of visible.entries()) {
            const tr = element("tr");
            tr.tabIndex = 0;
            tr.setAttribute("aria-selected", "false");
            for (const column of visibleColumns) {
                const value = row.values[column.key] ?? "";
                const td = element("td", column.key === "code" ? `TS${value}` : String(value));
                if (typeof value === "number") td.className = "number";
                tr.append(td);
            }
            tr.addEventListener("click", () => showDetail(row, index));
            tr.addEventListener("keydown", event => {
                if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    showDetail(row, index);
                }
            });
            body.append(tr);
        }
        selected = undefined;
        details.hidden = true;
        count.textContent = `${values.length} matching rows`;
        position.textContent = `Page ${page + 1} of ${pages}`;
        previous.disabled = page === 0;
        next.disabled = page === pages - 1;
        empty.hidden = values.length > 0;
        const diagnosticView = !["groups", "changes", "issues"].includes(view.value);
        category.disabled = !diagnosticView;
        suite.disabled = !diagnosticView;
    }

    function updateHash(): void {
        const params = new URLSearchParams();
        if (search.value) params.set("search", search.value);
        if (view.value !== "diagnostics") params.set("view", view.value);
        if (category.value) params.set("category", category.value);
        if (suite.value) params.set("suite", suite.value);
        try {
            history.replaceState(undefined, "", `#${params.toString()}`);
        }
        catch {
            // Some local-file viewers disallow history updates.
        }
    }

    const initial = new URLSearchParams(location.hash.slice(1));
    search.value = initial.get("search") ?? "";
    const setKnownValue = (select: HTMLSelectElement, value: string | null) => {
        if (value !== null && [...select.options].some(option => option.value === value)) select.value = value;
    };
    setKnownValue(view, initial.get("view"));
    setKnownValue(category, initial.get("category"));
    setKnownValue(suite, initial.get("suite"));
    for (const control of [search, category, suite, view, size]) {
        control.addEventListener(control === search ? "input" : "change", () => {
            page = 0;
            sortColumn = "";
            updateHash();
            render();
        });
    }
    previous.addEventListener("click", () => {
        page--;
        render();
    });
    next.addEventListener("click", () => {
        page++;
        render();
    });
    requireElement<HTMLButtonElement>("reset").addEventListener("click", () => {
        search.value = "";
        category.value = "";
        suite.value = "";
        page = 0;
        sortColumn = "";
        updateHash();
        render();
    });
    document.addEventListener("keydown", event => {
        if (event.key === "Escape" && selected !== undefined) {
            details.hidden = true;
            selected = undefined;
        }
        if (event.key === "/" && !(event.target instanceof HTMLInputElement) && !(event.target instanceof HTMLSelectElement)) {
            event.preventDefault();
            search.focus();
        }
    });
    render();
}

const style = `
:root { color-scheme: light dark; font: 15px/1.5 system-ui, sans-serif; }
* { box-sizing: border-box; }
body { margin: 0; background: #f6f8fa; color: #1f2328; }
main { max-width: 1600px; margin: auto; padding: 24px; }
h1 { margin: 0 0 8px; font-size: 28px; }
h2 { font-size: 18px; }
.subtitle { color: #57606a; overflow-wrap: anywhere; }
.metrics { display: flex; flex-wrap: wrap; gap: 16px; margin: 24px 0; }
.metric { border: 1px solid #d0d7de; background: white; border-radius: 8px; padding: 16px; min-width: 150px; }
.metric strong { display: block; font-size: 26px; }
.metric span { color: #57606a; }
.controls { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; margin: 20px 0; }
label { display: flex; flex-direction: column; gap: 4px; font-weight: 600; }
input, select, button { font: inherit; border: 1px solid #8c959f; border-radius: 5px; padding: 6px 10px; background: white; color: inherit; }
input { min-width: 260px; }
button { cursor: pointer; }
button:hover { background: #eaeef2; }
button:disabled { opacity: .45; cursor: default; }
:focus-visible { outline: 3px solid #0969da; outline-offset: 2px; }
.table-wrap { overflow-x: auto; border: 1px solid #d0d7de; border-radius: 8px; background: white; }
table { border-collapse: collapse; width: 100%; font-size: 13px; }
th, td { text-align: left; border-bottom: 1px solid #d8dee4; padding: 10px; vertical-align: top; overflow-wrap: anywhere; }
th { background: #eaeef2; white-space: nowrap; }
th button { border: 0; padding: 0; background: transparent; font-weight: 700; }
th[aria-sort="ascending"] button::after { content: " ↑"; }
th[aria-sort="descending"] button::after { content: " ↓"; }
tbody tr { cursor: pointer; }
tbody tr:hover, tbody tr[aria-selected="true"] { background: #ddf4ff; }
.number { font-variant-numeric: tabular-nums; text-align: right; }
.pagination { display: flex; gap: 12px; align-items: center; margin: 16px 0; }
pre { border: 1px solid #d0d7de; border-radius: 8px; padding: 16px; white-space: pre-wrap; overflow-wrap: anywhere; background: white; }
.notice { border-left: 4px solid #bf8700; padding: 8px 12px; background: #fff8c5; }
footer { margin-top: 24px; color: #57606a; }
@media (prefers-color-scheme: dark) {
  body { background: #0d1117; color: #e6edf3; }
  .metric, .table-wrap, pre, input, select, button { background: #161b22; border-color: #30363d; }
  th { background: #21262d; }
  th, td { border-color: #30363d; }
  button:hover { background: #30363d; }
  tbody tr:hover, tbody tr[aria-selected="true"] { background: #0c2d45; }
  .subtitle, .metric span, footer { color: #9da7b1; }
  .notice { background: #341a00; }
}
@media print {
  .controls, .pagination, footer { display: none; }
  body, .metric, .table-wrap, th { background: white; color: black; }
  .table-wrap { overflow: visible; }
  main { max-width: none; padding: 0; }
}
`;

export function renderHtml(report: Report): string {
    const script = `(${browserReport.toString()})(${scriptJson(report)});`;
    const hash = createHash("sha256").update(script).digest("base64");
    const csp = `default-src 'none'; script-src 'sha256-${hash}'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`;
    const summary = report.summary;
    const metric = (value: number, label: string) => `<div class="metric"><strong>${value}</strong><span>${escapeHtml(label)}</span></div>`;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}">
<title>${escapeHtml(report.title)}</title>
<style>${style}</style>
</head>
<body>
<main>
<h1>${escapeHtml(report.title)}</h1>
<div class="subtitle">${escapeHtml(report.root)}</div>
${report.query ? `<p>Query: <code>${escapeHtml(report.query)}</code></p>` : ""}
<section class="metrics" aria-label="Summary">
${metric(summary.baselines, "Baselines")}
${metric(summary.diagnostics, "Diagnostics")}
${metric(summary.uniqueCodes, "Diagnostic codes")}
${metric(summary.sourceFiles, "Source files")}
${report.policy ? metric(report.policy.suppressed.length, "Suppressed diagnostics") : ""}
${report.comparison ? metric(report.comparison.added.length, "Added diagnostics") + metric(report.comparison.removed.length, "Removed diagnostics") : ""}
</section>
${report.issues.length ? `<p class="notice">${report.issues.length} parsing or scanning issues. Select the Issues view to inspect them.</p>` : ""}
<section class="controls" aria-label="Report filters">
<label>Search<input id="search" type="search" placeholder="Search report rows" autocomplete="off"></label>
<label>View<select id="view"><option value="diagnostics">Diagnostics</option><option value="groups">Groups</option><option value="added">Added</option><option value="removed">Removed</option><option value="changes">Code changes</option><option value="issues">Issues</option><option value="suppressed">Suppressed</option></select></label>
<label>Category<select id="category"><option value="">All categories</option></select></label>
<label>Suite<select id="suite"><option value="">All suites</option></select></label>
<label>Rows<select id="page-size"><option>25</option><option selected>50</option><option>100</option><option>250</option></select></label>
<button type="button" id="reset">Reset filters</button>
</section>
<p id="count" aria-live="polite"></p>
<div class="table-wrap"><table aria-label="Baseline report"><thead id="columns"></thead><tbody id="rows"></tbody></table></div>
<p id="empty" hidden>No rows match these filters.</p>
<nav class="pagination" aria-label="Report pages"><button type="button" id="previous">Previous</button><span id="position" aria-live="polite"></span><button type="button" id="next">Next</button></nav>
<pre id="details" tabindex="0" hidden aria-label="Selected row details"></pre>
<noscript><p>Enable JavaScript to explore this report. Summary values above remain available.</p></noscript>
<footer>Offline baseline report. Click a row for details. Press / to search or Escape to close details. All data is embedded in this file.</footer>
</main>
<script>${script}</script>
</body>
</html>
`;
}

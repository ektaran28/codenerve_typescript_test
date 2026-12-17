import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import vm from "node:vm";
import {
    escapeHtml,
    renderHtml,
    scriptJson,
} from "./html.mts";
import { parseOptions } from "./options.mts";
import {
    csvCell,
    diagnosticPreview,
    renderCsv,
    renderJson,
    renderReport,
    renderTable,
    renderText,
    singleLine,
    truncate,
} from "./render.mts";
import { buildReport } from "./report.mts";
import {
    baseline,
    catalog,
    diagnostic,
    sampleCatalog,
} from "./testing.mts";

function report() {
    return buildReport(sampleCatalog(), undefined, parseOptions([], "/root")).report;
}

test("text output includes summary counts, distribution, and group rows", () => {
    const output = renderText(report());
    assert.match(output, /Baselines: 3/);
    assert.match(output, /Diagnostics: 5/);
    assert.match(output, /codes: 4/);
    assert.match(output, /median=2/);
    assert.match(output, /TS2322/);
    assert.ok(output.endsWith("\n"));
});

test("text display limits do not alter the report data", () => {
    const value = report();
    value.limit = 1;
    const output = renderText(value);
    assert.match(output, /showing 1 of 4/);
    assert.equal(value.groups.length, 4);
    assert.equal(value.diagnostics.length, 5);
    assert.equal(JSON.parse(renderJson(value)).diagnostics.length, 5);
});

test("text comparison includes diagnostic and baseline changes", () => {
    const options = parseOptions(["--compare", "/old"], "/new");
    const old = catalog([baseline("a", [diagnostic({ code: 1001 })])]);
    const current = catalog([baseline("b", [diagnostic({ code: 1002 })])]);
    const { report } = buildReport(current, old, options);
    const output = renderText(report);
    assert.match(output, /Added: 1; removed: 1; unchanged: 0/);
    assert.match(output, /Diagnostic code changes/);
    assert.match(output, /Baseline changes/);
    assert.match(output, /TS1001/);
    assert.match(output, /-100%/);
});

test("text reports include sanitized parse issues", () => {
    const value = report();
    value.issues.push({ baseline: "a.errors.txt", line: 2, severity: "warning", message: "unexpected\ntext" });
    const output = renderText(value);
    assert.match(output, /Issues \(1\)/);
    assert.match(output, /a.errors.txt:2: warning: unexpected text/);
});

test("terminal text strips control sequences and flattens rows", () => {
    assert.equal(singleLine("a\nb\tc\rd"), "a b c d");
    assert.equal(singleLine("a\u0000b\u001bc"), "abc");
    const value = report();
    value.title = "title\nforged line";
    assert.ok(renderText(value).startsWith("title forged line\n"));
});

test("Unicode truncation does not split surrogate pairs", () => {
    assert.equal(truncate("😀😀😀", 2), "😀…");
    assert.equal(truncate("abc", 1), "…");
    assert.equal(truncate("ab", 2), "ab");
    assert.throws(() => truncate("text", 0), RangeError);
});

test("tables align numeric values and cap long columns", () => {
    const output = renderTable([{ label: "long label", value: 1 }, { label: "short", value: 123 }], [{ title: "Name", value: row => row.label, width: 6 }, { title: "N", value: row => String(row.value), align: "right" }]);
    assert.match(output, /long …/);
    assert.match(output, /\s+1\n/);
    assert.match(output, /123$/);
});

test("empty tables retain headers and reject invalid column widths", () => {
    assert.equal(renderTable([], []), "");
    assert.match(renderTable([], [{ title: "Name", value: () => "" }]), /Name\n----/);
    assert.throws(() => renderTable([], [{ title: "Name", value: () => "", width: 0 }]), RangeError);
});

test("CSV follows quoting rules for commas, quotes, and newlines", () => {
    assert.equal(csvCell("simple"), "simple");
    assert.equal(csvCell("a,b"), '"a,b"');
    assert.equal(csvCell('say "hello"'), '"say ""hello"""');
    assert.equal(csvCell("a\nb"), '"a\nb"');
    assert.equal(csvCell(undefined), "");
    assert.equal(csvCell(42), "42");
});

test("CSV neutralizes spreadsheet formulas in string cells", () => {
    for (const value of ["=1+1", "+cmd", "-cmd", "@command", "  =formula", "\t=1"]) {
        assert.ok(csvCell(value).startsWith("'"), value);
    }
    assert.equal(csvCell(-1), "-1");
    assert.equal(csvCell("normal text"), "normal text");
});

test("CSV includes all diagnostics and source locations", () => {
    const output = renderCsv(report());
    assert.ok(output.startsWith("change,baseline,suite,file,line,column,category,code,message,related\r\n"));
    assert.ok(output.includes("a.ts,1,5,error,2322"));
    assert.equal(output.split("\r\n").filter(Boolean).length, 6);
    assert.ok(output.endsWith("\r\n"));
});

test("comparison CSV contains added and removed diagnostics only", () => {
    const options = parseOptions(["--compare", "/old"], "/new");
    const old = catalog([baseline("a", [diagnostic({ message: "old" })])]);
    const current = catalog([baseline("a", [diagnostic({ message: "new" })])]);
    const output = renderCsv(buildReport(current, old, options).report);
    assert.ok(output.includes("\r\nadded,"));
    assert.ok(output.includes("\r\nremoved,"));
    assert.equal(output.includes("\r\ncurrent,"), false);
});

test("JSON is a stable versioned representation of the complete report", () => {
    const value = report();
    const output = renderJson(value);
    assert.equal(JSON.parse(output).version, 1);
    assert.deepEqual(JSON.parse(output).summary, value.summary);
    assert.equal(output, renderJson(value));
});

test("HTML escapes text and attribute metacharacters", () => {
    assert.equal(escapeHtml('<a title="x">&\'</a>'), "&lt;a title=&quot;x&quot;&gt;&amp;&#39;&lt;/a&gt;");
    const value = report();
    value.title = "<script>alert('x')</script>";
    value.root = '" onload="bad';
    const output = renderHtml(value);
    assert.ok(output.includes("&lt;script&gt;"));
    assert.equal(output.includes("<title><script>"), false);
    assert.equal(output.includes('class="subtitle">" onload='), false);
});

test("embedded JSON cannot terminate a script element", () => {
    const payload = "</script><script>alert('x')</script>&\u2028\u2029";
    const output = scriptJson({ payload });
    assert.equal(output.includes("<"), false);
    assert.equal(output.includes("&"), false);
    assert.equal(output.includes("\u2028"), false);
    assert.equal(output.includes("\u2029"), false);
    assert.deepEqual(JSON.parse(output), { payload });
    assert.throws(() => scriptJson(undefined), TypeError);
});

test("HTML CSP authorizes exactly the emitted report script", () => {
    const output = renderHtml(report());
    const script = /<script>([\s\S]*)<\/script>/.exec(output)?.[1];
    assert.ok(script);
    const hash = createHash("sha256").update(script).digest("base64");
    assert.ok(output.includes(`sha256-${hash}`));
    assert.ok(output.includes("default-src &#39;none&#39;"));
    assert.ok(output.includes("base-uri &#39;none&#39;"));
    assert.doesNotThrow(() => new vm.Script(script));
});

test("HTML remains a standalone document with no remote script or stylesheet", () => {
    const output = renderHtml(report());
    assert.ok(output.startsWith("<!doctype html>"));
    assert.equal(/<script[^>]+src=/.test(output), false);
    assert.equal(/<link[^>]+stylesheet/.test(output), false);
    assert.ok(output.includes("<noscript>"));
    assert.ok(output.includes('aria-live="polite"'));
    assert.ok(output.includes('id="previous"'));
    assert.ok(output.includes('id="next"'));
});

test("untrusted messages remain embedded data rather than additional script tags", () => {
    const source = catalog([baseline("a", [diagnostic({ message: "</script><img src=x onerror=alert(1)>" })])]);
    const value = buildReport(source, undefined, parseOptions([], "/root")).report;
    const output = renderHtml(value);
    assert.equal((output.match(/<script>/g) ?? []).length, 1);
    assert.equal(output.includes("<img src=x"), false);
});

test("format dispatch covers each supported renderer", () => {
    const value = report();
    assert.equal(renderReport(value, "text"), renderText(value));
    assert.equal(renderReport(value, "json"), renderJson(value));
    assert.equal(renderReport(value, "csv"), renderCsv(value));
    assert.equal(renderReport(value, "html"), renderHtml(value));
    assert.equal(JSON.parse(renderReport(value, "sarif")).version, "2.1.0");
});

test("diagnostic previews include location and respect the display width", () => {
    const value = diagnostic({ file: "a.ts", line: 2, column: 3, message: "long message" });
    assert.equal(diagnosticPreview(value), "a.ts(2,3) TS2322: long message");
    assert.equal(Array.from(diagnosticPreview(value, 10)).length, 10);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
    baselineDiagnostics,
    diagnosticLabel,
    diagnosticLocation,
    normalizeMessage,
    parseBaseline,
    parseDiagnosticHeader,
    stripAnsi,
} from "./parser.mts";
import { diagnostic } from "./testing.mts";

test("reads diagnostic headers without counting annotated copies", () => {
    const result = parseBaseline(
        "compiler/example.errors.txt",
        [
            "example.ts(2,4): error TS2322: Type 'string' is not assignable to type 'number'.",
            "",
            "==== example.ts (1 errors) ====",
            "    const x: number = 'text';",
            "!!! error TS2322: Type 'string' is not assignable to type 'number'.",
        ].join("\n"),
    );
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0]?.code, 2322);
    assert.equal(result.diagnostics[0]?.line, 2);
    assert.equal(result.diagnostics[0]?.column, 4);
    assert.equal(result.sections.length, 1);
});

test("parses every diagnostic category", () => {
    for (const category of ["error", "warning", "suggestion", "message"]) {
        const header = parseDiagnosticHeader(`test.ts(12,34): ${category} TS1234: A message`);
        assert.equal(header?.category, category);
        assert.equal(header?.file, "test.ts");
        assert.equal(header?.message, "A message");
    }
});

test("parses global diagnostics without inventing locations", () => {
    const result = parseBaseline("global.errors.txt", "error TS18003: No inputs were found.");
    assert.equal(result.suite, "root");
    assert.equal(result.diagnostics[0]?.file, undefined);
    assert.equal(result.diagnostics[0]?.line, undefined);
    assert.equal(result.diagnostics[0]?.column, undefined);
    assert.equal(result.diagnostics[0]?.code, 18003);
});

test("retains spaces, parentheses, and drive letters in source paths", () => {
    const paths = [
        "C:/work/project (copy)/a.ts",
        "//server/share/a.ts",
        "folder with spaces/(entry).tsx",
        "file:///project/a.ts",
        "C:\\work\\project\\a.ts",
        "^/~ts-uri~/custom/host/a.ts",
    ];
    for (const file of paths) {
        assert.equal(parseDiagnosticHeader(`${file}(1,2): error TS1005: Expected token.`)?.file, file);
    }
});

test("does not accept zero, negative, or unsafe diagnostic coordinates", () => {
    for (const header of [
        "a.ts(0,1): error TS1234: text",
        "a.ts(1,0): error TS1234: text",
        "a.ts(-1,1): error TS1234: text",
        "a.ts(9007199254740992,1): error TS1234: text",
        "a.ts(1,1): error TS0: text",
        "error TS9007199254740992: text",
        "notice TS1234: text",
    ]) {
        assert.equal(parseDiagnosticHeader(header), undefined, header);
    }
});

test("normalizes Windows baseline names while preserving source names", () => {
    const result = parseBaseline("compiler\\nested\\case.errors.txt", "a\\b.ts(1,1): error TS1234: text");
    assert.equal(result.name, "compiler/nested/case.errors.txt");
    assert.equal(result.suite, "compiler");
    assert.equal(result.diagnostics[0]?.file, "a\\b.ts");
});

test("retains diagnostic message chains with indentation", () => {
    const result = parseBaseline(
        "case.errors.txt",
        [
            "a.ts(1,1): error TS2322: Types are incompatible.",
            "  Property 'a' is incompatible.",
            "    Type 'string' is not assignable to type 'number'.",
            "",
        ].join("\n"),
    );
    assert.equal(
        result.diagnostics[0]?.message,
        [
            "Types are incompatible.",
            "  Property 'a' is incompatible.",
            "    Type 'string' is not assignable to type 'number'.",
        ].join("\n"),
    );
});

test("keeps related locations separate from the primary message", () => {
    const result = parseBaseline(
        "case.errors.txt",
        [
            "a.ts(1,1): error TS2451: Cannot redeclare variable.",
            "  b.ts(2,3): The variable was declared here.",
        ].join("\n"),
    );
    assert.equal(result.diagnostics[0]?.message, "Cannot redeclare variable.");
    assert.deepEqual(result.diagnostics[0]?.related, ["b.ts(2,3): The variable was declared here."]);
});

test("accepts empty diagnostic messages", () => {
    const result = parseBaseline("empty-message.errors.txt", "message TS1234:");
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0]?.message, "");
});

test("strips terminal colors and an initial byte order mark", () => {
    const input = "\uFEFF\u001b[31ma.ts(1,1): error TS1234: colored\u001b[0m\r\n";
    const result = parseBaseline("case.errors.txt", input);
    assert.equal(result.diagnostics[0]?.message, "colored");
    assert.equal(result.diagnostics[0]?.headerLine, 1);
    assert.equal(result.lineCount, 1);
    assert.equal(result.bytes, Buffer.byteLength(input));
});

test("counts source sections after the diagnostic prelude", () => {
    const result = parseBaseline(
        "case.errors.txt",
        [
            "a.ts(1,1): error TS1234: first",
            "b.ts(1,1): error TS2345: second",
            "==== a.ts (1 errors) ====",
            "    x",
            "    ~",
            "!!! error TS1234: first",
            "!!! error TS1234:   continuation",
            "==== b.ts (1 error) ====",
            "    y",
            "    ~",
            "!!! error TS2345: second",
        ].join("\n"),
        { checkSectionCounts: true },
    );
    assert.equal(result.sections.length, 2);
    assert.equal(result.sections[0]?.annotatedErrors, 1);
    assert.equal(result.sections[1]?.annotatedErrors, 1);
    assert.equal(result.issues.length, 0);
});

test("flags a section count mismatch when requested", () => {
    const result = parseBaseline("case.errors.txt", "==== a.ts (2 errors) ====\n!!! error TS1234: one", { checkSectionCounts: true });
    assert.equal(result.issues.length, 1);
    assert.match(result.issues[0]!.message, /declares 2/);
});

test("ignores source text that resembles a diagnostic after annotations start", () => {
    const result = parseBaseline(
        "case.errors.txt",
        [
            "==== a.ts (0 errors) ====",
            "a.ts(1,1): error TS1234: this is source text",
            "error TS5678: also source text",
        ].join("\n"),
    );
    assert.equal(result.diagnostics.length, 0);
    assert.equal(result.issues.length, 0);
});

test("enforces a per-baseline diagnostic limit without repeated limit warnings", () => {
    const result = parseBaseline(
        "case.errors.txt",
        [
            "error TS1001: one",
            "error TS1002: two",
            "error TS1003: three",
        ].join("\n"),
        { maxDiagnostics: 1 },
    );
    assert.equal(result.diagnostics.length, 1);
    assert.equal(result.diagnostics[0]?.code, 1001);
    assert.equal(result.issues.length, 1);
    assert.equal(result.issues[0]?.severity, "error");
});

test("truncates a long header message with an issue", () => {
    const result = parseBaseline("case.errors.txt", "error TS1234: abcdef", { maxMessageLength: 3 });
    assert.equal(result.diagnostics[0]?.message, "abc");
    assert.match(result.issues[0]!.message, /truncated/);
});

test("does not grow messages beyond the continuation limit", () => {
    const result = parseBaseline("case.errors.txt", "error TS1234: abc\n  defgh", { maxMessageLength: 4 });
    assert.equal(result.diagnostics[0]?.message, "abc");
    assert.equal(result.issues[0]?.severity, "error");
});

test("rejects invalid parser limits", () => {
    for (const value of [0, -1, 1.5, NaN, Infinity]) {
        assert.throws(() => parseBaseline("a", "", { maxDiagnostics: value }), RangeError);
        assert.throws(() => parseBaseline("a", "", { maxMessageLength: value }), RangeError);
    }
});

test("reports unrecognized headers instead of silently inventing a diagnostic", () => {
    const result = parseBaseline("case.errors.txt", "a.ts(0,0): error TS1234: invalid");
    assert.equal(result.diagnostics.length, 0);
    assert.match(result.issues[0]!.message, /Unrecognized diagnostic header/);
});

test("reports stray prelude text and accepts the empty-content sentinel", () => {
    assert.equal(parseBaseline("a", "unexpected text").issues.length, 1);
    assert.equal(parseBaseline("a", "<no content>").issues.length, 0);
});

test("handles empty input and final newlines consistently", () => {
    assert.equal(parseBaseline("a", "").lineCount, 0);
    assert.equal(parseBaseline("a", "\n").lineCount, 1);
    assert.equal(parseBaseline("a", "\n\n").lineCount, 2);
    assert.equal(parseBaseline("a", "error TS1234: x").lineCount, 1);
    assert.equal(parseBaseline("a", "error TS1234: x\n").lineCount, 1);
});

test("retains duplicate diagnostics as distinct occurrences", () => {
    const header = "a.ts(1,1): error TS1234: repeated";
    const result = parseBaseline("a", `${header}\n${header}`);
    assert.equal(result.diagnostics.length, 2);
    assert.equal(result.diagnostics[1]?.headerLine, 2);
});

test("formats diagnostic locations and labels", () => {
    const located = diagnostic({ file: "a.ts", line: 4, column: 8, message: "message" });
    assert.equal(diagnosticLocation(located), "a.ts(4,8)");
    assert.equal(diagnosticLabel(located), "a.ts(4,8): error TS2322: message");
    assert.equal(diagnosticLocation(diagnostic({ file: undefined, line: undefined, column: undefined })), "<global>");
    assert.equal(diagnosticLocation(diagnostic({ file: "a.ts", line: undefined, column: undefined })), "a.ts");
});

test("normalizes trailing message whitespace without flattening indentation", () => {
    assert.equal(normalizeMessage("first  \r\n  second\t\r\n"), "first\n  second");
    assert.equal(stripAnsi("\u001b[1;31mred\u001b[0m"), "red");
});

test("flattens baseline diagnostics in input order", () => {
    const first = parseBaseline("first", "error TS1001: first");
    const second = parseBaseline("second", "error TS1002: second");
    assert.deepEqual(baselineDiagnostics([first, second]).map(diagnostic => diagnostic.code), [1001, 1002]);
    assert.deepEqual(baselineDiagnostics([]), []);
});

test("global annotation copies can precede every source-section heading", () => {
    const result = parseBaseline(
        "global.errors.txt",
        [
            "error TS2318: Cannot find global type 'Array'.",
            "error TS2318: Cannot find global type 'Boolean'.",
            "",
            "!!! error TS2318: Cannot find global type 'Array'.",
            "!!! error TS2318: Cannot find global type 'Boolean'.",
            "==== a.ts (0 errors) ====",
            "    const x = 1;",
        ].join("\n"),
    );
    assert.equal(result.diagnostics.length, 2);
    assert.equal(result.sections.length, 1);
    assert.deepEqual(result.issues, []);
});

test("parses pretty diagnostics and related locations while skipping source excerpts", () => {
    const result = parseBaseline(
        "pretty.errors.txt",
        [
            "\u001b[96mC:/work/a.ts\u001b[0m:\u001b[93m22\u001b[0m:\u001b[93m17\u001b[0m - \u001b[91merror\u001b[0m TS2741: Property 'a' is missing.",
            "",
            "22                 thing: {}",
            "                   ~~~~~",
            "",
            "  C:/work/a.ts:2:5 - 'a' is declared here.",
            "    2     a: number;",
            "          ~",
            "",
            "C:/work/a.ts:25:17 - error TS2741: Another property is missing.",
            "",
            "25                 another: {}",
            "                   ~~~~~~~",
            "==== C:/work/a.ts (2 errors) ====",
        ].join("\n"),
    );
    assert.equal(result.diagnostics.length, 2);
    assert.equal(result.diagnostics[0]?.file, "C:/work/a.ts");
    assert.equal(result.diagnostics[0]?.line, 22);
    assert.equal(result.diagnostics[0]?.column, 17);
    assert.equal(result.diagnostics[0]?.message, "Property 'a' is missing.");
    assert.deepEqual(result.diagnostics[0]?.related, ["C:/work/a.ts(2,5): 'a' is declared here."]);
    assert.deepEqual(result.issues, []);
});

test("retains library diagnostics with intentionally redacted source coordinates", () => {
    const result = parseBaseline(
        "library.errors.txt",
        [
            "lib.es5.d.ts(--,--): error TS2300: Duplicate identifier 'eval'.",
            "lib.dom.d.ts(--,--): error TS2430: Interface incorrectly extends another interface.",
            "  Property types are incompatible.",
        ].join("\n"),
    );
    assert.equal(result.diagnostics.length, 2);
    assert.equal(result.diagnostics[0]?.file, "lib.es5.d.ts");
    assert.equal(result.diagnostics[0]?.line, undefined);
    assert.equal(result.diagnostics[0]?.column, undefined);
    assert.match(result.diagnostics[1]!.message, /Property types are incompatible/);
    assert.deepEqual(result.issues, []);
});

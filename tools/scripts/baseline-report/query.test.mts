import assert from "node:assert/strict";
import { test } from "node:test";
import {
    compileGlob,
    compileQuery,
    parseQuery,
    QueryError,
    tokenizeQuery,
} from "./query.mts";
import {
    diagnostic,
    sampleCatalog,
} from "./testing.mts";

function selected(source: string): number[] {
    return sampleCatalog().baselines.flatMap(baseline => baseline.diagnostics).filter(compileQuery(source).matches).map(diagnostic => diagnostic.code);
}

test("an empty query selects all diagnostics", () => {
    assert.deepEqual(selected(""), [2322, 2304, 6133, 2322, 9001]);
    assert.deepEqual(selected("   \t\n"), selected(""));
    assert.deepEqual(parseQuery(""), { kind: "all" });
});

test("searches message text case-insensitively", () => {
    assert.deepEqual(selected("ASSIGNABLE"), [2322, 2322]);
    assert.deepEqual(selected("missing"), [2304]);
    assert.deepEqual(selected("no-such-text"), []);
});

test("free terms also match source names, baseline names, and diagnostic codes", () => {
    assert.deepEqual(selected("TS6133"), [6133]);
    assert.deepEqual(selected("component.tsx"), [2322]);
    assert.deepEqual(selected("jsx.errors"), [2322, 9001]);
});

test("accepts diagnostic codes with and without the TS prefix", () => {
    assert.deepEqual(selected("code:2322"), [2322, 2322]);
    assert.deepEqual(selected("code:TS2322"), [2322, 2322]);
    assert.deepEqual(selected("code:ts2322"), [2322, 2322]);
    assert.deepEqual(selected("code=2322"), [2322, 2322]);
});

test("supports each numeric comparison operator", () => {
    assert.deepEqual(selected("code>9000"), [9001]);
    assert.deepEqual(selected("code>=9001"), [9001]);
    assert.deepEqual(selected("code<2305"), [2304]);
    assert.deepEqual(selected("code<=2304"), [2304]);
    assert.deepEqual(selected("code!=2322"), [2304, 6133, 9001]);
});

test("numeric location queries omit global diagnostics", () => {
    assert.deepEqual(selected("line>=3"), [2304, 2322]);
    assert.deepEqual(selected("column>2"), [2322, 2322]);
    assert.deepEqual(selected("line!=1"), [2304, 6133, 2322]);
});

test("adjacent predicates imply conjunction", () => {
    assert.deepEqual(selected("code:2322 suite:compiler"), [2322]);
    assert.deepEqual(selected("code:2322 and suite:compiler"), [2322]);
    assert.deepEqual(selected("code:2322 && suite:compiler"), [2322]);
});

test("conjunction binds more tightly than disjunction", () => {
    assert.deepEqual(selected("code:2322 or code:2304 and line>2"), [2322, 2304, 2322]);
    assert.deepEqual(selected("(code:2322 or code:2304) and line>2"), [2304, 2322]);
});

test("supports symbolic and keyword disjunction", () => {
    assert.deepEqual(selected("code:2304 || code:6133"), [2304, 6133]);
    assert.deepEqual(selected("code:2304 OR code:6133"), [2304, 6133]);
});

test("negation applies to a single primary expression", () => {
    assert.deepEqual(selected("not category:error"), [6133, 9001]);
    assert.deepEqual(selected("!category:error"), [6133, 9001]);
    assert.deepEqual(selected("not (code:2322 or code:2304)"), [6133, 9001]);
    assert.deepEqual(selected("not not code:6133"), [6133]);
});

test("text equality is exact while colon searches substrings", () => {
    assert.deepEqual(selected("suite=compiler"), [2322, 2304, 6133]);
    assert.deepEqual(selected("suite=comp"), []);
    assert.deepEqual(selected("suite:comp"), [2322, 2304, 6133]);
    assert.deepEqual(selected("category!=error"), [6133, 9001]);
});

test("quoted values preserve spaces and punctuation", () => {
    assert.deepEqual(selected('message:"not assignable"'), [2322, 2322]);
    assert.deepEqual(selected("message:'Cannot find'"), [2304]);
    assert.deepEqual(selected('"Informational diagnostic."'), [9001]);
});

test("quoted reserved words are treated as text", () => {
    const value = diagnostic({ message: "and or not" });
    assert.equal(compileQuery('"and"').matches(value), true);
    assert.equal(compileQuery('message="and or not"').matches(value), true);
});

test("supports escapes in quoted values", () => {
    const value = diagnostic({ message: 'a\nb\tc"d\\e' });
    assert.equal(compileQuery('message="a\\nb\\tc\\"d\\\\e"').matches(value), true);
    assert.equal(compileQuery("message:'c\\\"d'").matches(value), true);
});

test("path predicates support case-insensitive globs", () => {
    assert.deepEqual(selected("file:*.tsx"), [2322]);
    assert.deepEqual(selected("baseline:COMPILER/*.errors.txt"), [2322, 2304, 6133]);
    assert.deepEqual(selected("baseline:**/jsx.errors.txt"), [2322, 9001]);
});

test("missing files do not match file predicates", () => {
    const value = diagnostic({ file: undefined, line: undefined, column: undefined });
    assert.equal(compileQuery("file:*").matches(value), false);
    assert.equal(compileQuery("file!=example.ts").matches(value), false);
    assert.equal(compileQuery("not file:example.ts").matches(value), true);
});

test("token positions refer to the original source", () => {
    const source = ' code:2322 and message:"hello world"';
    const tokens = tokenizeQuery(source);
    assert.equal(tokens[0]?.position, 1);
    assert.equal(tokens[1]?.position, 5);
    assert.equal(tokens[2]?.position, 6);
    assert.equal(tokens.at(-1)?.kind, "end");
    assert.equal(tokens.at(-1)?.position, source.length);
});

test("reports unknown fields with an actionable location", () => {
    assert.throws(() => compileQuery("unknown:value"), error => {
        assert.ok(error instanceof QueryError);
        assert.equal(error.position, 0);
        assert.match(error.message, /Unknown field unknown/);
        return true;
    });
});

test("rejects numeric predicates with nonnumeric values", () => {
    for (const source of ["code:wat", "line:-1", "column:1.2", 'code:""', "code:Infinity", "code:9007199254740992"]) {
        assert.throws(() => compileQuery(source), QueryError, source);
    }
});

test("rejects ordered comparisons for text fields", () => {
    for (const source of ["message>abc", "file<=a.ts", "suite>=compiler", "category<error"]) {
        assert.throws(() => compileQuery(source), /Text fields support/);
    }
});

test("rejects malformed expressions rather than ignoring trailing input", () => {
    for (const source of [
        "code:",
        "code:2322 and",
        "or code:2322",
        "code:2322 or",
        "()",
        "(code:2322",
        "code:2322)",
        "code:2322 & code:2304",
        "code:2322 | code:2304",
        'message:"unterminated',
        'message:"bad\\xescape"',
        'message:"bad\\',
        ":value",
    ]) {
        assert.throws(() => compileQuery(source), QueryError, source);
    }
});

test("bounds query length and recursive nesting", () => {
    assert.throws(() => compileQuery("a".repeat(16_385)), /exceeds 16384/);
    assert.throws(() => compileQuery("(".repeat(65) + "code:1" + ")".repeat(65)), /nesting exceeds/);
    assert.throws(() => compileQuery("not ".repeat(65) + "code:1"), /nesting exceeds/);
});

test("one-star globs do not cross directory boundaries", () => {
    const matches = compileGlob("compiler/*.errors.txt");
    assert.equal(matches("compiler/a.errors.txt"), true);
    assert.equal(matches("compiler/nested/a.errors.txt"), false);
    assert.equal(matches("conformance/a.errors.txt"), false);
});

test("recursive globs match zero or more directories", () => {
    const matches = compileGlob("**/*.errors.txt");
    assert.equal(matches("a.errors.txt"), true);
    assert.equal(matches("compiler/a.errors.txt"), true);
    assert.equal(matches("compiler/nested/a.errors.txt"), true);
    assert.equal(matches("compiler/a.types"), false);
});

test("a recursive middle component can match no directory", () => {
    const matches = compileGlob("compiler/**/a.errors.txt");
    assert.equal(matches("compiler/a.errors.txt"), true);
    assert.equal(matches("compiler/nested/a.errors.txt"), true);
});

test("question marks match one nonseparator character", () => {
    const matches = compileGlob("a?.ts");
    assert.equal(matches("ab.ts"), true);
    assert.equal(matches("a.ts"), false);
    assert.equal(matches("abc.ts"), false);
    assert.equal(matches("a/.ts"), false);
});

test("glob regular expression metacharacters are literal", () => {
    const matches = compileGlob("a[1]+(x).errors.txt");
    assert.equal(matches("a[1]+(x).errors.txt"), true);
    assert.equal(matches("a1xxx.errors.txt"), false);
});

test("globs normalize separators and honor explicit case sensitivity", () => {
    assert.equal(compileGlob("compiler\\*.txt")("compiler/a.txt"), true);
    assert.equal(compileGlob("compiler/*.txt")("compiler\\a.txt"), true);
    assert.equal(compileGlob("A.txt")("a.txt"), false);
    assert.equal(compileGlob("A.txt", false)("a.txt"), true);
});

test("oversized glob patterns are rejected", () => {
    assert.throws(() => compileGlob("*".repeat(1025)), RangeError);
});

test("compilation retains the source and parsed tree", () => {
    const query = compileQuery("code:2322 and suite:compiler");
    assert.equal(query.source, "code:2322 and suite:compiler");
    assert.equal(query.tree.kind, "and");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import {
    helpText,
    OptionError,
    parseOptions,
} from "./options.mts";

test("default options scan reference baselines without a comparison", () => {
    const options = parseOptions([], "/reference");
    assert.equal(options.root, "/reference");
    assert.equal(options.compare, undefined);
    assert.equal(options.inputSnapshot, undefined);
    assert.equal(options.format, "text");
    assert.equal(options.group, "code");
    assert.equal(options.sort, "count");
    assert.equal(options.ascending, false);
    assert.equal(options.limit, 30);
    assert.equal(options.query, "");
    assert.deepEqual(options.scan, {});
    assert.deepEqual(options.budget, {});
});

test("accepts separate and equals forms for valued options", () => {
    const options = parseOptions(["--root=/current", "--compare", "/old", "--format=json", "--limit", "12"], "/default");
    assert.equal(options.root, "/current");
    assert.equal(options.compare, "/old");
    assert.equal(options.format, "json");
    assert.equal(options.limit, 12);
});

test("accepts every supported output format", () => {
    for (const format of ["text", "json", "csv", "html"]) {
        assert.equal(parseOptions(["--format", format], "/root").format, format);
    }
    assert.throws(() => parseOptions(["--format", "xml"], "/root"), /must be one of/);
});

test("accepts every grouping field", () => {
    for (const field of ["code", "category", "suite", "file", "baseline"]) {
        assert.equal(parseOptions(["--group", field], "/root").group, field);
    }
    assert.throws(() => parseOptions(["--group", "message"], "/root"), OptionError);
});

test("sort direction and field are independent", () => {
    const options = parseOptions(["--sort", "key", "--ascending"], "/root");
    assert.equal(options.sort, "key");
    assert.equal(options.ascending, true);
    assert.throws(() => parseOptions(["--sort", "file"], "/root"), OptionError);
});

test("preserves paths and titles containing spaces", () => {
    const options = parseOptions(["--root", "C:/work with spaces/reference", "--output", "C:/reports/my report.html", "--title", "Custom report"], "/root");
    assert.equal(options.root, "C:/work with spaces/reference");
    assert.equal(options.output, "C:/reports/my report.html");
    assert.equal(options.title, "Custom report");
});

test("query strings are forwarded without re-tokenizing", () => {
    const expression = 'code:2322 and message:"not assignable"';
    assert.equal(parseOptions(["--query", expression], "/root").query, expression);
});

test("include and exclude patterns can be repeated", () => {
    const options = parseOptions(["--include", "compiler/**", "--include=conformance/**", "--exclude", "**/old*", "--exclude=**/skip*"], "/root");
    assert.deepEqual(options.scan.include, ["compiler/**", "conformance/**"]);
    assert.deepEqual(options.scan.exclude, ["**/old*", "**/skip*"]);
});

test("all scan limits are parsed as positive integers", () => {
    const options = parseOptions([
        "--concurrency",
        "4",
        "--max-files",
        "100",
        "--max-file-bytes",
        "1024",
        "--max-total-bytes",
        "4096",
        "--max-diagnostics",
        "20",
        "--max-message-length",
        "80",
    ], "/root");
    assert.deepEqual(options.scan, {
        concurrency: 4,
        maxFiles: 100,
        maxFileBytes: 1024,
        maxTotalBytes: 4096,
        maxDiagnostics: 20,
        maxMessageLength: 80,
    });
});

test("invalid integer spellings do not silently truncate or coerce", () => {
    for (const value of ["-1", "1.5", "NaN", "Infinity", "1e3", "0x10", " 2", "2 ", "9007199254740992"]) {
        assert.throws(() => parseOptions(["--limit", value], "/root"), OptionError, value);
    }
});

test("limits reject zero and values above explicit maxima", () => {
    for (const option of ["limit", "concurrency", "max-files", "max-file-bytes", "max-total-bytes", "max-diagnostics", "max-message-length"]) {
        assert.throws(() => parseOptions([`--${option}`, "0"], "/root"), OptionError);
    }
    assert.throws(() => parseOptions(["--concurrency", "257"], "/root"), OptionError);
    assert.throws(() => parseOptions(["--limit", "1000001"], "/root"), OptionError);
});

test("accepts scan concurrency at both inclusive bounds", () => {
    assert.equal(parseOptions(["--concurrency", "1"], "/root").scan.concurrency, 1);
    assert.equal(parseOptions(["--concurrency", "256"], "/root").scan.concurrency, 256);
});

test("comparison flags require an old input", () => {
    for (const option of ["--fail-on-regression", "--ignore-locations", "--ignore-whitespace", "--include-unchanged"]) {
        assert.throws(() => parseOptions([option], "/root"), /require --compare/);
        assert.doesNotThrow(() => parseOptions([option, "--compare", "/old"], "/root"));
        assert.doesNotThrow(() => parseOptions([option, "--compare-snapshot", "/old.json"], "/root"));
    }
});

test("snapshot and directory inputs are mutually exclusive", () => {
    assert.throws(() => parseOptions(["--root", "/root", "--snapshot", "input.json"], "/root"), /cannot be combined/);
    assert.throws(() => parseOptions(["--compare", "/old", "--compare-snapshot", "old.json"], "/root"), /cannot be combined/);
    const options = parseOptions(["--snapshot", "input.json", "--compare-snapshot", "old.json"], "/root");
    assert.equal(options.inputSnapshot, "input.json");
    assert.equal(options.compareSnapshot, "old.json");
});

test("save and report output files must be different", () => {
    assert.throws(() => parseOptions(["--output", "report.json", "--save-snapshot", "report.json"], "/root"), /paths must differ/);
    assert.doesNotThrow(() => parseOptions(["--output", "report.json", "--save-snapshot", "snapshot.json"], "/root"));
});

test("total and per-code budgets are independent and repeatable", () => {
    const options = parseOptions(["--compare", "/old", "--budget", "total=10", "--budget", "TS2322=3", "--budget=TS2304=0"], "/root");
    assert.equal(options.budget.total, 10);
    assert.deepEqual([...options.budget.perCode!], [[2322, 3], [2304, 0]]);
});

test("budget duplicates are rejected even with alternate code spellings", () => {
    assert.throws(() => parseOptions(["--compare", "/old", "--budget", "total=1", "--budget", "total=2"], "/root"), /Duplicate total/);
    assert.throws(() => parseOptions(["--compare", "/old", "--budget", "TS2322=1", "--budget", "TS02322=2"], "/root"), /Duplicate budget/);
});

test("malformed budgets report an option error", () => {
    for (const budget of ["all=1", "ts2322=1", "TS0=1", "TS2322=-1", "TS2322=1.5", "TS2322", "total=Infinity"]) {
        assert.throws(() => parseOptions(["--compare", "/old", "--budget", budget], "/root"), OptionError, budget);
    }
    assert.throws(() => parseOptions(["--budget", "total=0"], "/root"), /require --compare/);
});

test("singleton options cannot be repeated", () => {
    assert.throws(() => parseOptions(["--root", "/a", "--root", "/b"], "/root"), /Duplicate option/);
    assert.throws(() => parseOptions(["--strict", "--strict"], "/root"), /Duplicate option/);
    assert.throws(() => parseOptions(["--format=text", "--format=json"], "/root"), /Duplicate option/);
});

test("boolean flags reject attached values", () => {
    for (const flag of ["strict", "ascending", "help", "fail-on-regression", "ignore-locations", "ignore-whitespace", "include-unchanged"]) {
        assert.throws(() => parseOptions([`--${flag}=false`], "/root"), /does not take a value/);
    }
});

test("missing values, unknown options, and positional arguments are errors", () => {
    for (const args of [
        ["--root"],
        ["--root="],
        ["--root", "--strict"],
        ["--unknown", "value"],
        ["unexpected"],
        ["--"],
        ["-q", "value"],
    ]) {
        assert.throws(() => parseOptions(args, "/root"), OptionError, args.join(" "));
    }
});

test("help has a short alias and bypasses cross-option validation", () => {
    assert.equal(parseOptions(["-h"], "/root").help, true);
    assert.equal(parseOptions(["--help", "--fail-on-regression"], "/root").help, true);
    assert.equal(parseOptions(["--help", "--root", "/root", "--snapshot", "a.json"], "/root").help, true);
});

test("help explains complete-catalog comparison and exit statuses", () => {
    assert.match(helpText, /complete catalogs/);
    assert.match(helpText, /never overwritten/);
    assert.match(helpText, /Exit codes/);
    assert.match(helpText, /adjacent terms imply AND/);
    assert.match(helpText, /--compare-snapshot/);
});

test("new parses do not share mutable option collections", () => {
    const first = parseOptions(["--include", "first"], "/root");
    const second = parseOptions([], "/root");
    assert.deepEqual(first.scan.include, ["first"]);
    assert.equal(second.scan.include, undefined);
    first.scan.maxFiles = 1;
    assert.equal(second.scan.maxFiles, undefined);
});

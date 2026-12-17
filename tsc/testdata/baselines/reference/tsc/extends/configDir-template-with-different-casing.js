currentDirectory::/home/src/projects/project
useCaseSensitiveFileNames::true
Input::
//// [/home/src/projects/project/base.json] *new* 
{
    "files": ["${CONFIGDIR}/main.ts"],
    "compilerOptions": {
        "outDir": "${configdir}/out",
    },
}
//// [/home/src/projects/project/main.ts] *new* 
export const x = 1;
//// [/home/src/projects/project/tsconfig.json] *new* 
{
    "extends": "./base.json",
}

tsc --explainFiles
ExitStatus:: Success
Output::
../../tslibs/TS/Lib/lib.es2026.full.d.ts
   Default library for target 'ES2026'
main.ts
   Part of 'files' list in tsconfig.json
//// [/home/src/projects/project/out/main.js] *new* 
export const x = 1;

//// [/home/src/tslibs/TS/Lib/lib.es2026.full.d.ts] *Lib*
/// <reference no-default-lib="true"/>
interface Boolean {}
interface Function {}
interface CallableFunction {}
interface NewableFunction {}
interface IArguments {}
interface Number { toExponential: any; }
interface Object {}
interface RegExp {}
interface String { charAt: any; }
interface Array<T> { length: number; [n: number]: T; }
interface ReadonlyArray<T> {}
interface SymbolConstructor {
    (desc?: string | number): symbol;
    for(name: string): symbol;
    readonly toStringTag: symbol;
}
declare var Symbol: SymbolConstructor;
interface Symbol {
    readonly [Symbol.toStringTag]: string;
}
declare const console: { log(msg: any): void; };


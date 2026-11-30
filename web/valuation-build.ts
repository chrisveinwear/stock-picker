import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

export type ValuationSource = Record<string,string>;

export function sourceHash(source: ValuationSource) {
  const digest = createHash("sha256");
  for (const file of Object.keys(source).sort()) digest.update(file).update("\0").update(source[file]).update("\0");
  return digest.digest("hex");
}

/** The archived tree contains application code and locked dependencies only. */
export function valuationBuild() {
  const files = ["package.json", "package-lock.json", "tsconfig.json", "valuation-build.ts", "scripts/replay-valuation.ts",
    "src/app/api/research/generate/route.ts"];
  for (const dir of ["src/lib","src/db","filings"]) {
    for (const name of readdirSync(dir,{recursive:true,encoding:"utf8"})) {
      if (/\.(ts|json)$/.test(name) && !name.endsWith(".test.ts")) files.push(path.join(dir,name));
    }
  }
  const source: ValuationSource = Object.fromEntries(files.map(file => [file,readFileSync(file,"utf8")]));
  const id = sourceHash(source);
  return { id, source };
}

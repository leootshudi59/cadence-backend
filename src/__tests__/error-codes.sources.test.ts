import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name.startsWith("._")) return [];
    const path = join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);

    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

// The coded error classes take an `ErrorCode`, so the compiler already refuses
// a code that is not in the list; this only catches a stale lowercase literal.
describe("error codes used in the code", () => {
  const SRC = join(__dirname, "..");
  const production = sourceFiles(SRC).filter((file) => {
    const path = relative(SRC, file).split("\\").join("/");

    return (
      !path.endsWith(".test.ts") &&
      !path.startsWith("__tests__/") &&
      !path.includes("/testing/") &&
      !path.startsWith("generated/") &&
      path !== "domain/errors/error-codes.ts"
    );
  });

  it("has no snake_case code left in production code", () => {
    for (const file of production) {
      const text = readFileSync(file, "utf8");

      expect(text, file).not.toMatch(
        /"(traveler_required|iata_code_unknown|coordinates_no_zone|coordinates_ambiguous_zone|destination_no_nearby_place)"/,
      );
    }
  });
});

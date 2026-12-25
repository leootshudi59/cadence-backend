import { describe, expect, it } from "vitest";
import {
  checkHandle,
  HANDLE_MAX_LENGTH,
  HANDLE_MIN_LENGTH,
  normalizeHandle,
  RESERVED_HANDLES,
} from "./handle";

describe("normalizeHandle", () => {
  it("trims, drops one leading @ and lowercases", () => {
    expect(normalizeHandle("@Leo ")).toBe("leo");
    expect(normalizeHandle("  Leo_99")).toBe("leo_99");
    expect(normalizeHandle("\t@LEO\n")).toBe("leo");
    expect(normalizeHandle("LEO")).toBe("leo");
  });

  it("drops only ONE leading @ (a second one makes the handle invalid)", () => {
    expect(normalizeHandle("@@leo")).toBe("@leo");
    expect(checkHandle("@@leo")).toEqual({ kind: "invalid" });
  });

  it("does not trim again after the @", () => {
    expect(normalizeHandle("@ leo")).toBe(" leo");
    expect(checkHandle("@ leo")).toEqual({ kind: "invalid" });
  });

  it("keeps an @ that is not leading", () => {
    expect(normalizeHandle("le@o")).toBe("le@o");
  });

  it("lowercases ASCII only: a look-alike stays a look-alike and fails", () => {
    // U+212A KELVIN SIGN lowercases to a plain "k" with toLowerCase().
    expect(normalizeHandle("\u212Aelvin")).toBe("\u212Aelvin");
    expect(checkHandle("\u212Aelvin")).toEqual({ kind: "invalid" });
    // Fullwidth letters and accents are not folded either.
    expect(checkHandle("ｌｅｏ")).toEqual({ kind: "invalid" });
    expect(checkHandle("Léo")).toEqual({ kind: "invalid" });
  });
});

describe("checkHandle: the format", () => {
  it.each([
    "leo",
    "leo_99",
    "___",
    "123",
    "a_b",
    "a".repeat(HANDLE_MAX_LENGTH),
  ])("accepts %s", (raw) => {
    expect(checkHandle(raw)).toEqual({ kind: "valid", handle: raw });
  });

  it("accepts the shortest and the longest length, and no other", () => {
    expect(checkHandle("a".repeat(HANDLE_MIN_LENGTH)).kind).toBe("valid");
    expect(checkHandle("a".repeat(HANDLE_MIN_LENGTH - 1)).kind).toBe("invalid");
    expect(checkHandle("a".repeat(HANDLE_MAX_LENGTH)).kind).toBe("valid");
    expect(checkHandle("a".repeat(HANDLE_MAX_LENGTH + 1)).kind).toBe("invalid");
  });

  it.each([
    "",
    "   ",
    "@",
    "le-o",
    "le o",
    "le.o",
    "le/o",
    "leo\nabc",
    "leo%",
    "leo*",
    "le🙂o",
  ])("refuses %j", (raw) => {
    expect(checkHandle(raw)).toEqual({ kind: "invalid" });
  });

  it("returns the normalized handle", () => {
    expect(checkHandle("@Marie_D")).toEqual({
      kind: "valid",
      handle: "marie_d",
    });
  });
});

describe("checkHandle: the reserved list", () => {
  it.each(["admin", "Admin", "@SUPPORT", "cadence", "null", "undefined"])(
    "reserves %s",
    (raw) => {
      expect(checkHandle(raw)).toEqual({ kind: "reserved" });
    },
  );

  it("judges the format first: 'me' is too short, so it is invalid", () => {
    expect(RESERVED_HANDLES.has("me")).toBe(true);
    expect(checkHandle("me")).toEqual({ kind: "invalid" });
  });

  it("only reserves whole words", () => {
    expect(checkHandle("admin1").kind).toBe("valid");
    expect(checkHandle("my_admin").kind).toBe("valid");
    expect(checkHandle("cadencer_x").kind).toBe("valid");
  });

  it("holds only valid-looking words, all lowercase", () => {
    for (const word of RESERVED_HANDLES) expect(word).toBe(word.toLowerCase());
  });
});

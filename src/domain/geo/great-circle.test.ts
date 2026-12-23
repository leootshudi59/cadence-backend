import { describe, expect, it } from "vitest";
import { greatCircleKm } from "./great-circle";

describe("greatCircleKm", () => {
  it("is zero between a point and itself", () => {
    expect(greatCircleKm(48.8566, 2.3522, 48.8566, 2.3522)).toBe(0);
  });

  it("measures Paris to London at about 344 km", () => {
    expect(greatCircleKm(48.8566, 2.3522, 51.5074, -0.1278)).toBeCloseTo(
      344,
      0,
    );
  });

  it("measures one degree of latitude at about 111 km", () => {
    expect(greatCircleKm(10, 20, 11, 20)).toBeCloseTo(111.2, 0);
  });

  it("is symmetric and handles the antimeridian", () => {
    const there = greatCircleKm(0, 179.5, 0, -179.5);
    expect(there).toBeCloseTo(111.2, 0);
    expect(greatCircleKm(0, -179.5, 0, 179.5)).toBeCloseTo(there, 6);
  });
});

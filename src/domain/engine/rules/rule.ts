import type { TripContext } from "../context";
import type { Violation } from "../types";

/** The eight rule families of PRODUCT.md's catalogue. */
export type RuleFamily = "A" | "B" | "C" | "D" | "E" | "F" | "G" | "H";

export type RuleDefinition = {
  /**
   * Stable identifier, `<family>.<UPPER_SNAKE_NAME>`. It is the contract with
   * clients, so it never contains a date, a trip id or any random value.
   */
  readonly id: string;
  readonly family: RuleFamily;
  /**
   * Pure and deterministic: reads only `ctx`, never the clock, a network or a
   * database. Returns zero or more violations for the whole trip.
   */
  readonly evaluate: (ctx: TripContext) => Violation[];
};

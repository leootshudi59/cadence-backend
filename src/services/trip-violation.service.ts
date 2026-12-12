import { Injectable } from "@nestjs/common";
import type { RequestAuth } from "../auth/types";
import { evaluateTrip } from "../domain/engine/evaluate";
import type { Violation } from "../domain/engine/types";
import { now as clockNow, type Instant } from "../domain/time";
import { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import { TripEvaluationContextLoader } from "./trip-evaluation-context.loader";

@Injectable()
export class TripViolationService {
  constructor(
    private readonly rlsUnitOfWork: RlsUnitOfWork,
    private readonly contextLoader: TripEvaluationContextLoader,
  ) {}

  /**
   * Computes a trip's rule violations on read; nothing is stored.
   *
   * The whole context is loaded in one RLS transaction, then the pure engine
   * runs after the transaction has closed, so no database connection is held
   * while rules execute.
   *
   * @param auth Verified authentication context.
   * @param tripId Trip identifier.
   * @param at The instant treated as "now"; defaults to the current time.
   *   Injectable so callers and tests control it.
   * @returns The trip's violations, most severe first, in a stable order.
   * @throws NotFoundError When the trip does not exist or is not visible to
   *   the caller — the same error as every other trip route, so the response
   *   never reveals whether a hidden trip exists.
   */
  async findByTripId(
    auth: RequestAuth,
    tripId: string,
    at: Instant = clockNow("UTC"),
  ): Promise<Violation[]> {
    const context = await this.rlsUnitOfWork.execute(auth, (transaction) =>
      this.contextLoader.load(transaction, tripId, at),
    );

    return evaluateTrip(context);
  }
}

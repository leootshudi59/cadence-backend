import { afterEach, describe, expect, it, vi } from "vitest";
import type { RequestAuth } from "../auth/types";
import type { TripContext } from "../domain/engine/context";
import { NotFoundError } from "../domain/errors";
import { createInstant } from "../domain/time";
import {
  buildContext,
  lodging,
  TOKYO,
} from "../domain/engine/testing/context-builder";
import type { RlsUnitOfWork } from "../repositories/rls-unit-of-work";
import type { RlsTransactionClient } from "../repositories/types";
import type { TripEvaluationContextLoader } from "./trip-evaluation-context.loader";
import { TripViolationService } from "./trip-violation.service";

const accountId = "00000000-0000-4000-8000-000000000001";
const auth: RequestAuth = {
  accountId,
  claims: {
    aud: "authenticated",
    exp: 4_102_444_800,
    iss: "https://abcdefghijklmnopqrst.supabase.co/auth/v1",
    role: "authenticated",
    sub: accountId,
  },
  travelerProfileId: null,
  userId: accountId,
};
const transaction = {} as RlsTransactionClient;

function setup(context: TripContext | Error) {
  const events: string[] = [];

  const rlsUnitOfWork = {
    execute: vi.fn(
      async (
        _auth: RequestAuth,
        operation: (client: RlsTransactionClient) => Promise<unknown>,
      ) => {
        events.push("transaction-open");
        try {
          return await operation(transaction);
        } finally {
          events.push("transaction-closed");
        }
      },
    ),
  };
  const loader = {
    load: vi.fn<TripEvaluationContextLoader["load"]>(() => {
      events.push("load");
      return context instanceof Error
        ? Promise.reject(context)
        : Promise.resolve(context);
    }),
  };

  return {
    events,
    loader,
    rlsUnitOfWork,
    service: new TripViolationService(
      rlsUnitOfWork as unknown as RlsUnitOfWork,
      loader as unknown as TripEvaluationContextLoader,
    ),
  };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("TripViolationService", () => {
  it("loads the context in one RLS transaction and returns the engine's violations", async () => {
    const context = buildContext({
      bookings: [
        lodging(
          "hotel",
          ["2027-03-10T15:00", TOKYO],
          ["2027-03-12T10:00", TOKYO],
        ),
      ],
    });
    const { loader, rlsUnitOfWork, service } = setup(context);
    const at = createInstant({ local: "2027-01-01T09:00", ianaZone: "UTC" });

    const violations = await service.findByTripId(auth, "trip-1", at);

    expect(rlsUnitOfWork.execute).toHaveBeenCalledTimes(1);
    expect(rlsUnitOfWork.execute.mock.calls[0]?.[0]).toBe(auth);
    expect(loader.load).toHaveBeenCalledExactlyOnceWith(
      transaction,
      "trip-1",
      at,
    );
    expect(violations.map((violation) => violation.ruleId)).toEqual([
      "A.NIGHT_WITHOUT_LODGING",
    ]);
  });

  it("runs the engine after the transaction has closed", async () => {
    const { events, service } = setup(buildContext());

    await service.findByTripId(auth, "trip-1");

    expect(events).toEqual(["transaction-open", "load", "transaction-closed"]);
  });

  it("returns no violations for a complete or empty trip", async () => {
    const { service } = setup(buildContext());

    await expect(service.findByTripId(auth, "trip-1")).resolves.toEqual([]);
  });

  it("injects the current time as the context's now by default", async () => {
    vi.useFakeTimers();
    vi.setSystemTime("2027-06-15T12:30:00Z");
    const { loader, service } = setup(buildContext());

    await service.findByTripId(auth, "trip-1");

    expect(loader.load.mock.calls[0]?.[2].toUTC().toISO()).toBe(
      "2027-06-15T12:30:00.000Z",
    );
  });

  it("lets NotFoundError through unchanged for a missing or hidden trip", async () => {
    const { service } = setup(new NotFoundError("Trip"));

    await expect(service.findByTripId(auth, "trip-1")).rejects.toThrow(
      new NotFoundError("Trip"),
    );
  });
});

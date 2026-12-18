import { describe, expect, it } from "vitest";
import { dateOnlyToStoredDate } from "../domain/time";
import { createTripResponseSchema } from "../dtos/trip";
import type { TripRecord } from "../repositories/interfaces/ITripRepository";
import { tripResponse } from "./api-response.mapper";

const WHEN = dateOnlyToStoredDate("2026-12-15");

function record(overrides: Partial<TripRecord> = {}): TripRecord {
  return {
    id: "30000000-0000-4000-8000-000000000001",
    ownerId: "10000000-0000-4000-8000-000000000001",
    title: "Tokyo",
    destinationCity: "Narita",
    destinationCountry: "JP",
    placeId: "40000000-0000-4000-8000-000000000001",
    ianaZone: "Asia/Tokyo",
    startDate: dateOnlyToStoredDate("2027-06-01"),
    endDate: dateOnlyToStoredDate("2027-06-08"),
    status: "PLANNED",
    budgetAmount: null,
    budgetCurrency: null,
    baseCurrency: "EUR",
    coverImageUrl: null,
    createdAt: WHEN,
    updatedAt: WHEN,
    place: { category: "AIRPORT", iataCode: "NRT" },
    participants: [
      {
        id: "50000000-0000-4000-8000-000000000001",
        tripId: "30000000-0000-4000-8000-000000000001",
        travelerId: "20000000-0000-4000-8000-000000000001",
        role: "OWNER",
        inviteStatus: "ACCEPTED",
        canViewDocuments: false,
        invitedAt: WHEN,
        respondedAt: WHEN,
      },
      {
        id: "50000000-0000-4000-8000-000000000002",
        tripId: "30000000-0000-4000-8000-000000000001",
        travelerId: "20000000-0000-4000-8000-000000000002",
        role: "VIEWER",
        inviteStatus: "PENDING",
        canViewDocuments: false,
        invitedAt: WHEN,
        respondedAt: null,
      },
    ],
    ...overrides,
  };
}

describe("tripResponse", () => {
  it("exposes the airport code and the place id of an airport destination", () => {
    const response = tripResponse(record());

    expect(response.destinationIataCode).toBe("NRT");
    expect(response.placeId).toBe("40000000-0000-4000-8000-000000000001");
  });

  it("has no airport code when the destination is not an airport", () => {
    expect(
      tripResponse(record({ place: { category: "STATION", iataCode: "XYZ" } }))
        .destinationIataCode,
    ).toBeNull();
    expect(
      tripResponse(record({ place: null, placeId: null })).destinationIataCode,
    ).toBeNull();
  });

  it("lists each participant with role, status, traveler id and the name the caller may see", () => {
    const response = tripResponse(
      record(),
      new Map([["50000000-0000-4000-8000-000000000001", "Ada Owner"]]),
    );

    expect(response.participants).toEqual([
      {
        id: "50000000-0000-4000-8000-000000000001",
        travelerId: "20000000-0000-4000-8000-000000000001",
        role: "owner",
        inviteStatus: "accepted",
        displayName: "Ada Owner",
      },
      {
        id: "50000000-0000-4000-8000-000000000002",
        travelerId: "20000000-0000-4000-8000-000000000002",
        role: "viewer",
        inviteStatus: "pending",
        displayName: null,
      },
    ]);
  });

  it("exposes nothing else of a participant: not the document flag, not the timestamps", () => {
    for (const participant of tripResponse(record()).participants) {
      expect(Object.keys(participant).sort()).toEqual([
        "displayName",
        "id",
        "inviteStatus",
        "role",
        "travelerId",
      ]);
    }
  });

  it("produces something the response schema accepts", () => {
    expect(() =>
      createTripResponseSchema.parse(tripResponse(record())),
    ).not.toThrow();
  });
});

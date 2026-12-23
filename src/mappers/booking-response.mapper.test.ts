import { describe, expect, it } from "vitest";
import { dateOnlyToStoredDate } from "../domain/time";
import { Prisma } from "../generated/prisma";
import { createBookingResponseSchema } from "../dtos/booking";
import type { BookingRecord } from "../repositories/interfaces/IBookingRepository";
import { bookingResponse } from "./api-response.mapper";

const WHEN = dateOnlyToStoredDate("2027-06-01");
const place = (lat: number, lng: number) => ({
  lat: new Prisma.Decimal(lat),
  lng: new Prisma.Decimal(lng),
});

function record(overrides: Partial<BookingRecord> = {}): BookingRecord {
  return {
    id: "60000000-0000-4000-8000-000000000001",
    tripId: "30000000-0000-4000-8000-000000000001",
    type: "ACCOMMODATION",
    title: "Hotel",
    providerName: null,
    confirmationNumber: null,
    status: "CONFIRMED",
    startAt: WHEN,
    startIanaZone: "Europe/Paris",
    startPlaceId: null,
    endAt: null,
    endIanaZone: null,
    endPlaceId: null,
    details: { type: "lodging" },
    verificationStatus: "VERIFIED",
    extractionConfidence: null,
    rawIngestionId: null,
    createdAt: WHEN,
    updatedAt: WHEN,
    startPlace: null,
    endPlace: null,
    ...overrides,
  } as unknown as BookingRecord;
}

describe("bookingResponse coordinates", () => {
  it("gives a place's own coordinates for an endpoint that has a place", () => {
    const response = bookingResponse(
      record({
        startPlaceId: "40000000-0000-4000-8000-000000000001",
        startPlace: place(35.76, 140.38),
      }),
    );

    expect(response.startCoordinates).toEqual({
      latitude: 35.76,
      longitude: 140.38,
    });
    expect(response.endCoordinates).toBeNull();
  });

  it("gives the kept coordinates for an endpoint located by coordinates, and hides them from details", () => {
    const response = bookingResponse(
      record({
        details: {
          type: "lodging",
          coordinates: {
            start: { latitude: 48.8566, longitude: 2.3522 },
            end: { latitude: 48.9, longitude: 2.4 },
          },
        },
      }),
    );

    expect(response.startCoordinates).toEqual({
      latitude: 48.8566,
      longitude: 2.3522,
    });
    expect(response.endCoordinates).toEqual({ latitude: 48.9, longitude: 2.4 });
    expect(response.details).toEqual({ type: "lodging" });
  });

  it("prefers the place over a kept value, and never invents one", () => {
    const withPlace = bookingResponse(
      record({
        startPlace: place(1, 2),
        details: {
          type: "lodging",
          coordinates: { start: { latitude: 9, longitude: 9 } },
        },
      }),
    );
    const nothing = bookingResponse(record());

    expect(withPlace.startCoordinates).toEqual({ latitude: 1, longitude: 2 });
    expect(nothing.startCoordinates).toBeNull();
    expect(nothing.endCoordinates).toBeNull();
  });

  it("produces something the response schema accepts", () => {
    expect(() =>
      createBookingResponseSchema.parse(
        bookingResponse(
          record({
            details: {
              type: "lodging",
              coordinates: { start: { latitude: 1, longitude: 2 } },
            },
          }),
        ),
      ),
    ).not.toThrow();
  });
});

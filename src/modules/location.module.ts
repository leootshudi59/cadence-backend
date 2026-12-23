import { Module } from "@nestjs/common";
import { TIMEZONE_RESOLVER } from "../constants/timezone.constants";
import { GeoTzTimezoneResolver } from "../reference-data/geo/timezone/timezone-resolver";
import { LocationService } from "../services/location.service";

/** Location resolution (airports and coordinates), shared by trips and bookings. */
@Module({
  providers: [
    LocationService,
    {
      provide: TIMEZONE_RESOLVER,
      useFactory: () => new GeoTzTimezoneResolver(),
    },
  ],
  exports: [LocationService],
})
export class LocationModule {}

import { Module } from "@nestjs/common";
import { BookingTravelerController } from "../controllers/booking-traveler.controller";
import { BookingController } from "../controllers/booking.controller";
import { BookingTravelerService } from "../services/booking-traveler.service";
import { BookingService } from "../services/booking.service";
import { LocationModule } from "./location.module";

@Module({
  imports: [LocationModule],
  controllers: [BookingController, BookingTravelerController],
  providers: [BookingService, BookingTravelerService],
})
export class BookingModule {}

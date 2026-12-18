import { Module } from "@nestjs/common";
import { ParticipantController } from "../controllers/participant.controller";
import { TripViolationController } from "../controllers/trip-violation.controller";
import { TripController } from "../controllers/trip.controller";
import { ParticipantService } from "../services/participant.service";
import { TripEvaluationContextLoader } from "../services/trip-evaluation-context.loader";
import { TripViolationService } from "../services/trip-violation.service";
import { TripService } from "../services/trip.service";
import { LocationModule } from "./location.module";

@Module({
  imports: [LocationModule],
  controllers: [TripController, ParticipantController, TripViolationController],
  providers: [
    TripService,
    ParticipantService,
    TripEvaluationContextLoader,
    TripViolationService,
  ],
})
export class TripModule {}

import { Module } from "@nestjs/common";
import { PeopleController } from "../controllers/people.controller";
import { PeopleService } from "../services/people.service";
import { AccountRateLimitModule } from "./account-rate-limit.module";

@Module({
  imports: [AccountRateLimitModule],
  controllers: [PeopleController],
  providers: [PeopleService],
})
export class PeopleModule {}

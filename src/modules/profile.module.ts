import { Module } from "@nestjs/common";
import { ProfileController } from "../controllers/profile.controller";
import { ProfileService } from "../services/profile.service";
import { AccountRateLimitModule } from "./account-rate-limit.module";

@Module({
  imports: [AccountRateLimitModule],
  controllers: [ProfileController],
  providers: [ProfileService],
})
export class ProfileModule {}

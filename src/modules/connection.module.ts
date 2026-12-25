import { Module } from "@nestjs/common";
import { ConnectionController } from "../controllers/connection.controller";
import { ConnectionService } from "../services/connection.service";
import { ConnectionRequestRateLimitModule } from "./connection-request-rate-limit.module";

@Module({
  imports: [ConnectionRequestRateLimitModule],
  controllers: [ConnectionController],
  providers: [ConnectionService],
})
export class ConnectionModule {}

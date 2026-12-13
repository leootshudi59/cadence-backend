import { Module } from "@nestjs/common";
import { ConfigModule } from "@nestjs/config";
import { emailConfig } from "../config/email.config";
import { EMAIL_SENDER } from "./email-sender";
import { ResendEmailSender } from "./resend-email-sender";

/** Provides the app's `EmailSender`; today that is Resend. */
@Module({
  imports: [ConfigModule.forFeature(emailConfig)],
  providers: [{ provide: EMAIL_SENDER, useClass: ResendEmailSender }],
  exports: [EMAIL_SENDER],
})
export class EmailModule {}

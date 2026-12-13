import { Inject, Injectable } from "@nestjs/common";
import { type ConfigType } from "@nestjs/config";
import { EMAIL_PROVIDER_TIMEOUT_MS } from "../constants/auth.constants";
import { emailConfig } from "../config/email.config";
import {
  EmailDeliveryError,
  type EmailMessage,
  type EmailSender,
} from "./email-sender";

export const RESEND_EMAILS_URL = "https://api.resend.com/emails";

/**
 * Sends email through Resend's HTTP API with plain `fetch`: one POST, an 8 s
 * timeout, no SDK. The API key is only ever put in the Authorization header.
 *
 * Failures carry the HTTP status at most. The provider's response body is never
 * read, because it can repeat the recipient.
 */
@Injectable()
export class ResendEmailSender implements EmailSender {
  constructor(
    @Inject(emailConfig.KEY)
    private readonly configuration: ConfigType<typeof emailConfig>,
  ) {}

  async send(message: EmailMessage): Promise<void> {
    let response: Response;

    try {
      response = await fetch(RESEND_EMAILS_URL, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.configuration.apiKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: this.configuration.from,
          to: [message.to],
          subject: message.subject,
          text: message.text,
          html: message.html,
        }),
        signal: AbortSignal.timeout(EMAIL_PROVIDER_TIMEOUT_MS),
      });
    } catch {
      // Unreachable, timed out or aborted: the cause is dropped on purpose.
      throw new EmailDeliveryError();
    }

    // Release the connection without looking at what the provider said.
    await response.body?.cancel().catch(() => undefined);

    if (!response.ok) {
      throw new EmailDeliveryError(response.status);
    }
  }
}

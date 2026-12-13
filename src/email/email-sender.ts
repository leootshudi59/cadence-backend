/** Everything a transactional email needs; no templating, no attachments. */
export interface EmailMessage {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly html: string;
}

/** The only thing the app asks of an email provider. */
export interface EmailSender {
  /**
   * Hands one message to the provider.
   *
   * @throws EmailDeliveryError When the provider could not be reached or did
   *   not accept the message.
   */
  send(message: EmailMessage): Promise<void>;
}

export const EMAIL_SENDER = Symbol("EmailSender");

/**
 * The provider could not be reached or refused the message. It carries the
 * HTTP status when there was one and NOTHING else: no provider message, address
 * or body, any of which can echo what was being sent.
 */
export class EmailDeliveryError extends Error {
  constructor(readonly status?: number) {
    super("Email delivery failed");
    this.name = "EmailDeliveryError";
  }
}

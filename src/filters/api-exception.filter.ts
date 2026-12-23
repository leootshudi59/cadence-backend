import {
  ArgumentsHost,
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ExceptionFilter,
} from "@nestjs/common";
import type { Request, Response } from "express";
import { ZodValidationException } from "nestjs-zod";
import { ZodError } from "zod";
import {
  AuthenticationFailedError,
  AuthRateLimitedError,
  AuthServiceUnavailableError,
  ConflictError,
  fieldPath,
  ForbiddenActionError,
  InvalidInputError,
  InvalidRequestError,
  NotFoundError,
  SignupRejectedError,
  type ErrorCode,
} from "../domain/errors";

interface MappedError {
  code?: ErrorCode;
  error: string;
  field?: string | undefined;
  status: number;
}

function httpExceptionMessage(exception: HttpException): string {
  const response = exception.getResponse();
  if (typeof response === "string") return response;
  if (
    typeof response === "object" &&
    response !== null &&
    "message" in response
  ) {
    const message = response.message;
    if (typeof message === "string") return message;
    if (Array.isArray(message)) return message.join("; ");
  }
  return exception.message;
}

/** The first thing the validation found wrong, as a path from the body root. */
function firstInvalidField(error: unknown): string | undefined {
  if (!(error instanceof ZodError)) return undefined;

  const issue = error.issues[0];
  if (issue === undefined) return undefined;

  // An unknown key is reported on its parent; name the key itself.
  const unknownKey =
    issue.code === "unrecognized_keys" ? issue.keys[0] : undefined;

  return fieldPath(
    unknownKey === undefined ? issue.path : [...issue.path, unknownKey],
  );
}

function validationFailed(error: unknown): MappedError {
  return {
    status: HttpStatus.BAD_REQUEST,
    error: "Validation failed",
    code: "VALIDATION_FAILED",
    field: firstInvalidField(error),
  };
}

/** A body that is not parseable JSON, as the body parser reports it. */
function isUnparseableBody(exception: unknown): boolean {
  return (
    typeof exception === "object" &&
    exception !== null &&
    "type" in exception &&
    exception.type === "entity.parse.failed"
  );
}

/**
 * Every error answers `{ error, code?, field? }`:
 *
 * - `error` is the human text (kept for compatibility; clients must not parse it);
 * - `code` is a stable UPPER_SNAKE_CASE value from `ERROR_CODE_INFO`;
 * - `field` is a path from the body root, only when ONE input is at fault.
 *
 * 401, 429, 503 and 5xx answers carry neither, and NOTHING under `/auth/` ever
 * does: those routes keep their generic answers, with no field and no hint
 * about whether an account exists. Messages are fixed or written by this API;
 * a parser's or a database's own text is never passed on.
 */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(ApiExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const context = host.switchToHttp();
    const response = context.getResponse<Response>();
    const mapped = this.map(exception);

    if (mapped.status >= 500) {
      const errorName =
        exception instanceof Error ? exception.name : "UnknownError";
      this.logger.error(`Unhandled API failure (${errorName})`);
    }

    const path = context.getRequest<Request | undefined>()?.path ?? "";

    if (path.startsWith("/auth/")) {
      response.status(mapped.status).json({ error: mapped.error });
      return;
    }

    response.status(mapped.status).json({
      error: mapped.error,
      ...(mapped.code === undefined ? {} : { code: mapped.code }),
      ...(mapped.field === undefined ? {} : { field: mapped.field }),
    });
  }

  private map(exception: unknown): MappedError {
    if (exception instanceof NotFoundError) {
      return {
        status: HttpStatus.NOT_FOUND,
        error: exception.message,
        code: exception.code,
      };
    }
    // One fixed message per outcome, whatever the cause, so a response never
    // reveals whether an account exists or what exactly was wrong.
    if (exception instanceof AuthenticationFailedError) {
      return { status: HttpStatus.UNAUTHORIZED, error: "Unauthorized" };
    }
    if (exception instanceof AuthRateLimitedError) {
      return {
        status: HttpStatus.TOO_MANY_REQUESTS,
        error: "Too many requests",
      };
    }
    if (exception instanceof AuthServiceUnavailableError) {
      return {
        status: HttpStatus.SERVICE_UNAVAILABLE,
        error: "Service unavailable",
      };
    }
    if (exception instanceof SignupRejectedError) {
      return {
        status: HttpStatus.BAD_REQUEST,
        error:
          exception.reason === "weak_password"
            ? "Password does not meet the requirements"
            : "Email address is not accepted",
      };
    }
    if (exception instanceof ConflictError) {
      return {
        status: HttpStatus.CONFLICT,
        error: exception.message,
        code: exception.code,
        field: exception.field,
      };
    }
    if (exception instanceof InvalidRequestError) {
      return {
        status: HttpStatus.BAD_REQUEST,
        error: exception.message,
        code: exception.code,
        field: exception.field,
      };
    }
    if (exception instanceof ForbiddenActionError) {
      return {
        status: HttpStatus.FORBIDDEN,
        error: exception.message,
        code: exception.code,
      };
    }
    if (exception instanceof InvalidInputError) {
      return {
        status: HttpStatus.UNPROCESSABLE_ENTITY,
        error: exception.message,
        code: exception.code,
        field: exception.field,
      };
    }
    if (exception instanceof ZodValidationException) {
      return validationFailed(exception.getZodError());
    }
    if (exception instanceof ZodError) {
      return validationFailed(exception);
    }
    if (isUnparseableBody(exception)) {
      return {
        status: HttpStatus.BAD_REQUEST,
        error: "Malformed request",
        code: "MALFORMED_REQUEST",
      };
    }
    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      if (status === 401) {
        return { status, error: "Unauthorized" };
      }
      if (status === 503) {
        return { status, error: "Service unavailable" };
      }
      if (status === 429) {
        return { status, error: "Too many requests" };
      }
      if (status >= 500) {
        return { status, error: "Internal server error" };
      }
      if (status === 403) {
        return {
          status,
          error: httpExceptionMessage(exception),
          code: "FORBIDDEN",
        };
      }
      if (status === 404) {
        return {
          status,
          error: httpExceptionMessage(exception),
          code: "NOT_FOUND",
        };
      }
      return { status, error: httpExceptionMessage(exception) };
    }
    return {
      status: HttpStatus.INTERNAL_SERVER_ERROR,
      error: "Internal server error",
    };
  }
}

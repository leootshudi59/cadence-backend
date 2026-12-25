import { applyDecorators } from "@nestjs/common";
import { ApiBearerAuth, ApiOperation, ApiResponse } from "@nestjs/swagger";
import { BEARER_AUTH_SCHEME } from "../constants/auth.constants";
import { ErrorResponseDto } from "../dtos/common";

interface ProtectedOperationMetadata {
  operationId: string;
  summary: string;
}

export function ApiProtectedOperation(
  metadata: ProtectedOperationMetadata,
  options: { readonly rateLimited?: boolean } = {},
): MethodDecorator {
  return applyDecorators(
    ApiBearerAuth(BEARER_AUTH_SCHEME),
    ApiOperation(metadata),
    ApiResponse({ status: 400, type: ErrorResponseDto }),
    ApiResponse({ status: 401, type: ErrorResponseDto }),
    ApiResponse({ status: 403, type: ErrorResponseDto }),
    ApiResponse({ status: 404, type: ErrorResponseDto }),
    ApiResponse({ status: 409, type: ErrorResponseDto }),
    ApiResponse({ status: 422, type: ErrorResponseDto }),
    // A per-account request budget: `Too many requests`, no code, `Retry-After`.
    ...(options.rateLimited === true
      ? [ApiResponse({ status: 429, type: ErrorResponseDto })]
      : []),
  );
}

/**
 * OpenAPI metadata for a PUBLIC operation (no bearer token). The 401 here means
 * "wrong credentials", not "missing token".
 */
export function ApiPublicOperation(
  metadata: ProtectedOperationMetadata,
  options: { readonly documentUnauthorized?: boolean } = {},
): MethodDecorator {
  return applyDecorators(
    ApiOperation(metadata),
    ApiResponse({ status: 400, type: ErrorResponseDto }),
    // Sign-up and resend never answer 401, so they leave it out.
    ...(options.documentUnauthorized === false
      ? []
      : [ApiResponse({ status: 401, type: ErrorResponseDto })]),
    ApiResponse({ status: 429, type: ErrorResponseDto }),
    ApiResponse({ status: 503, type: ErrorResponseDto }),
  );
}

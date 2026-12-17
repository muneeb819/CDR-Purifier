/** Spec §16.1 standard error categories, returned as { error: { code, message, correlationId } }. */
export type ErrorCode =
  | "AUTHENTICATION_FAILED" | "AUTHORIZATION_FAILED" | "INVALID_INPUT" | "INVALID_PHONE" | "NOT_FOUND"
  | "CONFLICT" | "PROVIDER_TIMEOUT" | "PROVIDER_RATE_LIMIT" | "PROVIDER_UNAVAILABLE" | "PROVIDER_MALFORMED_RESPONSE"
  | "DATABASE_ERROR" | "QUEUE_FAILURE" | "FILE_PROCESSING_FAILURE" | "INTERNAL_ERROR" | "POLICY_EVALUATION_FAILURE"
  | "LIMIT_EXCEEDED";

const STATUS: Partial<Record<ErrorCode, number>> = {
  AUTHENTICATION_FAILED: 401, AUTHORIZATION_FAILED: 403, INVALID_INPUT: 400, INVALID_PHONE: 400, NOT_FOUND: 404,
  CONFLICT: 409, LIMIT_EXCEEDED: 429, PROVIDER_UNAVAILABLE: 502, PROVIDER_TIMEOUT: 504, FILE_PROCESSING_FAILURE: 422,
};

export class ApiError extends Error {
  constructor(public code: ErrorCode, message: string, public details?: unknown) {
    super(message);
  }
  get status() {
    return STATUS[this.code] ?? 500;
  }
}

export const bad = (msg: string, details?: unknown) => new ApiError("INVALID_INPUT", msg, details);
export const notFound = (what = "resource") => new ApiError("NOT_FOUND", `${what} not found`);
export const forbidden = (msg = "you do not have permission for this action") => new ApiError("AUTHORIZATION_FAILED", msg);

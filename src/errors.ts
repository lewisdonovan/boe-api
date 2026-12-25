/** Base class for every error thrown by this package. */
export class BoeApiError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = new.target.name;
  }
}

/** The remote server answered with a non-2xx status. */
export class HttpError extends BoeApiError {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly body: string,
  ) {
    super(`HTTP ${status} for ${url}`);
  }
}

/** The remote server answered, but the payload was not what we expected. */
export class ParseError extends BoeApiError {}

/** A caller passed an invalid argument (bad date, missing key, ...). */
export class ValidationError extends BoeApiError {}

/** The requested resource does not exist (HTTP 404, or an empty result). */
export class NotFoundError extends BoeApiError {
  constructor(
    message: string,
    readonly url?: string,
  ) {
    super(message);
  }
}

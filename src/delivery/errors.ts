export interface DeliveryErrorOptions {
  permanent: boolean;
  code: string;
  cause?: unknown;
}

// Thrown by a channel sender. Permanent errors (e.g. invalid push token) are never retried.
// Any other error is treated as temporary.
export class DeliveryError extends Error {
  override name = 'DeliveryError';
  readonly permanent: boolean;
  readonly code: string;

  constructor(message: string, options: DeliveryErrorOptions) {
    super(message, { cause: options.cause });
    this.permanent = options.permanent;
    this.code = options.code;
  }
}

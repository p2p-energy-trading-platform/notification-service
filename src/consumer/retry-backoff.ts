export class RetryBackoff {
  readonly #attempts = new Map<string, number>();

  constructor(
    private readonly initialMs = 1_000,
    private readonly maxMs = 30_000,
  ) {}

  next(key: string): number {
    const attempt = (this.#attempts.get(key) ?? 0) + 1;
    this.#attempts.set(key, attempt);

    return Math.min(this.initialMs * 2 ** (attempt - 1), this.maxMs);
  }

  reset(key: string): void {
    this.#attempts.delete(key);
  }
}

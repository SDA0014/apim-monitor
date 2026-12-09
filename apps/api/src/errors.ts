// Erreur dont le message peut être montré tel quel au client.
export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

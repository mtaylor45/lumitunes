// An HTTP-facing error with a machine-readable code. src/server.js passes `code` through when it matches
// /^(MA|PROP|PROFILE|LAYOUT|PACK|UPDATE|UPDATER)_[A-Z_]+$/ (plus RATE_LIMITED); other codes keep the generic status mapping.
export class ApiError extends Error {
  /** @param {number} status @param {string} code @param {string} message */
  constructor(status, code, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

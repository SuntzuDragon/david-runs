export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** base64 32-byte key: AES-GCM for stored secrets, HMAC for the admin cookie. */
  ENC_KEY: string;
  /** One-time code Ian gives Dad to open /setup. */
  SETUP_CODE: string;
  /** Bearer token the GitHub build uses to read /api/export. */
  EXPORT_TOKEN: string;
  /**
   * Workers Builds deploy hook for this Worker. POSTing to it rebuilds the
   * site from main with fresh data. The URL itself is the credential.
   */
  DEPLOY_HOOK_URL?: string;
  /** Email Routing send binding, for failed-build alerts. */
  ALERT?: SendEmail;
  /** Where alerts go: a verified Email Routing destination. A secret, so it stays out of the repo. */
  ALERT_EMAIL?: string;
  SITE_URL: string;
}

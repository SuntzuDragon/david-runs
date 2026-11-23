export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** base64 32-byte key: AES-GCM for stored secrets, HMAC for the admin cookie. */
  ENC_KEY: string;
  /** One-time code Ian gives Dad to open /setup. */
  SETUP_CODE: string;
  /** Bearer token the GitHub build uses to read /api/export. */
  EXPORT_TOKEN: string;
  /** Fine-grained GitHub token, this repo only, Contents: write, for repository_dispatch. */
  GH_DISPATCH_TOKEN?: string;
  GH_REPO: string;
  SITE_URL: string;
}

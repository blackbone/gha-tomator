export interface Env {
  ASSETS: Fetcher;
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  GITHUB_APP_SLUG?: string;
  SESSION_KEY: string;
  WEB_BOT_AUTH_KEY?: string;
  RL_API?: RateLimit;
  RL_AUTH?: RateLimit;
  RL_WRITE?: RateLimit;
}
export interface Session { tok: string; exp: number; uid: number; login: string }
export type HonoEnv = { Bindings: Env; Variables: { session: Session; staticAsset?: boolean } };

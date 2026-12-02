/** Where this plugin lives; used for the User-Agent that chess.com and Lichess ask API clients to send. */
export const PLUGIN_VERSION = "0.2.0";
export const REPO_URL = "https://github.com/Yosef-Adel/learnharness-chess-coach";

export function userAgent(): string {
  return `LearnHarness-ChessCoach/${PLUGIN_VERSION}${REPO_URL ? ` (+${REPO_URL})` : " (personal learning plugin)"}`;
}

/** Where the test server listens: a fixed port that nothing else of this project uses. */
export const PORT = Number(process.env.E2E_PORT ?? 4317);
/** The server's API_AUTH_TOKEN in the tests. */
export const TOKEN = "e2e-token";
export const BASE_URL = `http://127.0.0.1:${PORT}`;
/**
 * A fake OpenAI-compatible endpoint the start script runs next to the server,
 * for the Settings → AI test's Test button: it answers only this key. A test
 * value, not a secret.
 */
export const FAKE_AI_PORT = PORT + 1;
export const FAKE_AI_URL = `http://127.0.0.1:${FAKE_AI_PORT}/v1`;
export const FAKE_AI_KEY = "e2e-fake-endpoint-key";

/**
 * The second server, in sign-in mode (decision 51), with its own database,
 * and the fake OpenID Connect provider it signs people in with. Test values,
 * not secrets.
 */
export const SIGNIN_PORT = PORT + 2;
export const SIGNIN_URL = `http://127.0.0.1:${SIGNIN_PORT}`;
export const OIDC_PORT = PORT + 3;
export const OIDC_URL = `http://127.0.0.1:${OIDC_PORT}`;
export const OIDC_CLIENT_ID = "there-and-back-e2e";
export const OIDC_CLIENT_SECRET = "e2e-fake-client-secret";
/** The trip in the sign-in server's database from before users: the first to sign in gets it. */
export const OLD_TRIP_TITLE = "From before sign-in";

/**
 * A small MCP tool server the start script runs next to the server, offering
 * a search and a page reader under the names a gateway would give them, for
 * the Settings → Tool servers test: it answers only this key. A test value,
 * not a secret.
 */
export const TOOL_SERVER_PORT = PORT + 4;
export const TOOL_SERVER_URL = `http://127.0.0.1:${TOOL_SERVER_PORT}/mcp`;
export const TOOL_SERVER_KEY = "e2e-tool-server-key";

/**
 * A second small MCP tool server, offering only GitHub-like issue tools
 * (create and search, kept in memory), for the feature-request test. Kept
 * apart from the one above so the other tests see the same tools as
 * before. PORT + 5 stays free: the Tool servers test uses it as an address
 * where nothing answers. Test values, not secrets.
 */
export const ISSUE_SERVER_PORT = PORT + 6;
export const ISSUE_SERVER_URL = `http://127.0.0.1:${ISSUE_SERVER_PORT}/mcp`;
export const ISSUE_SERVER_KEY = "e2e-issue-server-key";
/** The server's FEATURE_REQUESTS_REPO in the tests. */
export const FEATURE_REQUESTS_REPO = "example-org/there-and-back";

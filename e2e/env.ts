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

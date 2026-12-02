/** Where the test server listens: a fixed port that nothing else of this project uses. */
export const PORT = Number(process.env.E2E_PORT ?? 4317);
/** The server's API_AUTH_TOKEN in the tests. */
export const TOKEN = "e2e-token";
export const BASE_URL = `http://127.0.0.1:${PORT}`;

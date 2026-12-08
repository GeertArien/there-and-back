/**
 * Helpers for tests, in core and in the other packages (the adapters' tests
 * can run the real services on a test database with these fakes). Not for
 * production code.
 */
export { createTestDb, type TestDb } from "./test-db.js";
export { createTestServices, type TestServices } from "./harness.js";
export { FakeLegService, encodePolyline, haversineMeters, type FakeLegServiceOptions } from "./fake-legs.js";
export { FakeGeocoder, SAMPLE_PLACES } from "./fake-geocoder.js";
export { fakeAiEndpoint, type FakeAiCall, type FakeAiEndpointOptions } from "./fake-ai-endpoint.js";
export { startFakeToolServer, type FakeToolServer, type FakeToolServerOptions, type FakeToolServerRequest } from "./fake-tool-server.js";
export { FakeOidcProvider, type FakeOidcOptions, type FakeOidcUser } from "./fake-oidc-provider.js";

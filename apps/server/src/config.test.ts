import { describe, expect, it } from "vitest";
import { ConfigError, describeFeatureRequests, loadConfig } from "./config.js";

describe("FEATURE_REQUESTS_REPO", () => {
  it("is off when unset or empty (compose passes an empty value)", () => {
    for (const env of [{}, { FEATURE_REQUESTS_REPO: "" }, { FEATURE_REQUESTS_REPO: "  " }]) {
      const config = loadConfig(env);
      expect(config.featureRequestsRepo).toBeNull();
      expect(describeFeatureRequests(config)).toBe("feature requests: off");
    }
  });

  it("reads owner/name, and names it in the start-up line", () => {
    const config = loadConfig({ FEATURE_REQUESTS_REPO: " octo-org/there-and-back " });
    expect(config.featureRequestsRepo).toEqual({ owner: "octo-org", repo: "there-and-back" });
    expect(describeFeatureRequests(config)).toBe("feature requests: octo-org/there-and-back");
  });

  it("refuses anything that is not a GitHub repository, naming the variable", () => {
    for (const bad of ["there-and-back", "https://github.com/octo-org/there-and-back", "a/b/c", "own er/repo"]) {
      expect(() => loadConfig({ FEATURE_REQUESTS_REPO: bad }), bad).toThrow(ConfigError);
      expect(() => loadConfig({ FEATURE_REQUESTS_REPO: bad }), bad).toThrow(/^FEATURE_REQUESTS_REPO must be a GitHub repository as owner\/name/);
    }
  });
});

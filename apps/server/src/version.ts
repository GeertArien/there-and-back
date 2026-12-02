/**
 * Which build is running, baked into the image by the Dockerfile's build
 * arguments. All null in a local build, which is how "dev" is recognised.
 */
export interface BuildVersion {
  commit: string | null;
  buildDate: string | null;
  tag: string | null;
}

export function versionFromEnv(env: NodeJS.ProcessEnv = process.env): BuildVersion {
  return {
    commit: env.GIT_COMMIT?.trim() || null,
    buildDate: env.BUILD_DATE?.trim() || null,
    tag: env.GIT_TAG?.trim() || null,
  };
}

/** The short commit for the first log line, or "dev" for a local build. */
export function shortVersion(version: BuildVersion): string {
  return version.commit ? version.commit.slice(0, 7) : "dev";
}

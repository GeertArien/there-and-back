// A small OpenID Connect provider on localhost, for tests of sign-in
// without the network or a real Authelia: discovery, an authorize page,
// the token endpoint (authorization code with PKCE), userinfo and JWKS.
// ID tokens are RS256, signed with node:crypto.
//
// Only node: imports and erasable TypeScript, so the browser tests' start
// script can import this file straight from source.
//
// Like Authelia since 4.39, the ID token carries only the essentials; name,
// username, email and groups come from userinfo (set `claimsInIdToken` to
// put them in the token too).
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeOidcUser {
  sub: string;
  preferred_username: string;
  name: string;
  email?: string;
  groups?: string[];
}

export interface FakeOidcOptions {
  clientId: string;
  clientSecret: string;
  /** People who can sign in; the authorize page lists them. */
  users: FakeOidcUser[];
  /** 0 picks a free port. */
  port?: number;
  host?: string;
  claimsInIdToken?: boolean;
}

interface CodeGrant {
  redirectUri: string;
  nonce: string | null;
  challenge: string | null;
  user: FakeOidcUser;
}

const b64url = (data: Buffer | string) => Buffer.from(data).toString("base64url");

function form(body: string): Record<string, string> {
  return Object.fromEntries(new URLSearchParams(body));
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = "";
  for await (const chunk of req) body += String(chunk);
  return body;
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export class FakeOidcProvider {
  readonly server: Server;
  /** Who the next authorization is for, without the page (server tests). null: show the page. */
  autoUser: string | null = null;
  /** Break one check on purpose, for tests: the next ID token gets this nonce. */
  nextNonce: string | null = null;
  /** Every token request (for tests that look at client authentication). */
  readonly tokenRequests: Array<{ authorization: string | null; body: Record<string, string> }> = [];

  private readonly options: FakeOidcOptions;
  private readonly key: KeyObject;
  private readonly kid = "fake-1";
  private readonly codes = new Map<string, CodeGrant>();
  private readonly accessTokens = new Map<string, FakeOidcUser>();
  private issuerUrl = "";

  constructor(options: FakeOidcOptions) {
    this.options = options;
    this.key = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((err: unknown) => {
        res.writeHead(500, { "content-type": "text/plain" }).end(String(err));
      });
    });
  }

  get issuer(): string {
    return this.issuerUrl;
  }

  /** Users can be added or changed between sign-ins (groups, say). */
  get users(): FakeOidcUser[] {
    return this.options.users;
  }

  async start(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(this.options.port ?? 0, this.options.host ?? "127.0.0.1", resolve));
    const { port } = this.server.address() as AddressInfo;
    this.issuerUrl = `http://${this.options.host ?? "127.0.0.1"}:${port}`;
    return this.issuerUrl;
  }

  close(): Promise<void> {
    return new Promise((resolve) => this.server.close(() => resolve()));
  }

  private json(res: ServerResponse, status: number, body: unknown): void {
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
  }

  private idToken(user: FakeOidcUser, nonce: string | null): string {
    const now = Math.floor(Date.now() / 1000);
    const payload: Record<string, unknown> = {
      iss: this.issuerUrl,
      sub: user.sub,
      aud: this.options.clientId,
      iat: now,
      exp: now + 300,
      auth_time: now,
      ...(nonce !== null ? { nonce } : {}),
      ...(this.options.claimsInIdToken ? this.profile(user) : {}),
    };
    const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: this.kid }));
    const body = b64url(JSON.stringify(payload));
    const signature = sign("RSA-SHA256", Buffer.from(`${head}.${body}`), this.key);
    return `${head}.${body}.${b64url(signature)}`;
  }

  private profile(user: FakeOidcUser): Record<string, unknown> {
    return {
      preferred_username: user.preferred_username,
      name: user.name,
      ...(user.email ? { email: user.email, email_verified: true } : {}),
      groups: user.groups ?? [],
    };
  }

  private approve(res: ServerResponse, params: URLSearchParams, username: string): void {
    const user = this.options.users.find((u) => u.preferred_username === username);
    const redirectUri = params.get("redirect_uri") ?? "";
    if (!user) {
      res.writeHead(400, { "content-type": "text/plain" }).end(`Unknown user ${username}`);
      return;
    }
    const code = b64url(randomBytes(24));
    this.codes.set(code, {
      redirectUri,
      nonce: params.get("nonce"),
      challenge: params.get("code_challenge"),
      user,
    });
    const back = new URL(redirectUri);
    back.searchParams.set("code", code);
    if (params.get("state") !== null) back.searchParams.set("state", params.get("state")!);
    back.searchParams.set("iss", this.issuerUrl);
    res.writeHead(302, { location: back.href }).end();
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", this.issuerUrl);

    if (url.pathname === "/.well-known/openid-configuration") {
      return this.json(res, 200, {
        issuer: this.issuerUrl,
        authorization_endpoint: `${this.issuerUrl}/authorize`,
        token_endpoint: `${this.issuerUrl}/token`,
        userinfo_endpoint: `${this.issuerUrl}/userinfo`,
        jwks_uri: `${this.issuerUrl}/jwks`,
        response_types_supported: ["code"],
        subject_types_supported: ["public"],
        id_token_signing_alg_values_supported: ["RS256"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        scopes_supported: ["openid", "profile", "email", "groups"],
        authorization_response_iss_parameter_supported: true,
      });
    }

    if (url.pathname === "/jwks") {
      const jwk = createPublicKey(this.key).export({ format: "jwk" });
      return this.json(res, 200, { keys: [{ ...jwk, kid: this.kid, alg: "RS256", use: "sig" }] });
    }

    if (url.pathname === "/authorize" && req.method === "GET") {
      const params = url.searchParams;
      if (params.get("client_id") !== this.options.clientId || params.get("response_type") !== "code") {
        res.writeHead(400, { "content-type": "text/plain" }).end("Bad client or response type");
        return;
      }
      if (this.autoUser) return this.approve(res, params, this.autoUser);
      // A sign-in page: one button per user, like picking an account.
      const hidden = [...params].map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(v)}">`).join("");
      const buttons = this.options.users
        .map((u) => `<button name="username" value="${escapeHtml(u.preferred_username)}">Sign in as ${escapeHtml(u.name)}</button>`)
        .join("");
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(
        `<!doctype html><title>Fake sign-in</title><h1>Fake identity provider</h1><form method="post" action="/authorize">${hidden}${buttons}</form>`,
      );
      return;
    }

    if (url.pathname === "/authorize" && req.method === "POST") {
      const body = new URLSearchParams(await readBody(req));
      return this.approve(res, body, body.get("username") ?? "");
    }

    if (url.pathname === "/token" && req.method === "POST") {
      const body = form(await readBody(req));
      const authorization = req.headers.authorization ?? null;
      this.tokenRequests.push({ authorization, body });
      let clientId = body.client_id;
      let secret = body.client_secret;
      if (authorization?.startsWith("Basic ")) {
        const [id, pass] = Buffer.from(authorization.slice(6), "base64").toString().split(":");
        clientId = decodeURIComponent(id ?? "");
        secret = decodeURIComponent(pass ?? "");
      }
      if (clientId !== this.options.clientId || secret !== this.options.clientSecret) {
        return this.json(res, 401, { error: "invalid_client" });
      }
      const grant = body.code ? this.codes.get(body.code) : undefined;
      if (body.code) this.codes.delete(body.code);
      if (body.grant_type !== "authorization_code" || !grant || grant.redirectUri !== body.redirect_uri) {
        return this.json(res, 400, { error: "invalid_grant" });
      }
      const verifier = body.code_verifier ?? "";
      if (!grant.challenge || b64url(createHash("sha256").update(verifier).digest()) !== grant.challenge) {
        return this.json(res, 400, { error: "invalid_grant", error_description: "PKCE check failed" });
      }
      const accessToken = b64url(randomBytes(24));
      this.accessTokens.set(accessToken, grant.user);
      const nonce = this.nextNonce ?? grant.nonce;
      this.nextNonce = null;
      return this.json(res, 200, {
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 300,
        scope: "openid profile email groups",
        id_token: this.idToken(grant.user, nonce),
      });
    }

    if (url.pathname === "/userinfo") {
      const header = req.headers.authorization ?? "";
      const user = header.startsWith("Bearer ") ? this.accessTokens.get(header.slice(7)) : undefined;
      if (!user) return this.json(res, 401, { error: "invalid_token" });
      return this.json(res, 200, { sub: user.sub, ...this.profile(user) });
    }

    res.writeHead(404).end();
  }
}

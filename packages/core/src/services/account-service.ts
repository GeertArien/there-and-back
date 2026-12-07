// Accounts in sign-in mode (decision 51): who someone is after the identity
// provider let them in, their browser sessions and their personal access
// tokens. Not part of `Services`, like the AI settings: no tool, and so no
// LLM, can sign someone in or make a token. The server's auth routes are
// the only callers.
import { createHash, randomBytes } from "node:crypto";
import type { AccessTokenRecord, Store, UserRecord } from "../repositories/types.js";

/** What the identity provider says about a person, already checked by the server. */
export interface SignInClaims {
  issuer: string;
  /** `sub`: the stable id at the provider. */
  subject: string;
  /** `preferred_username`; with lldap, the login name. */
  username: string;
  /** `name`; the label in the change log. */
  displayName: string;
  email: string | null;
  /** `groups`; empty when the provider sends none. */
  groups: string[];
}

export interface SignInOptions {
  /**
   * OIDC_ADMIN_GROUP: a user is admin exactly when their groups contain it,
   * decided again at every sign-in. Unset: the first user ever to sign in
   * is admin, and stays so.
   */
  adminGroup?: string | undefined;
}

export interface SignInResult {
  user: UserRecord;
  /** Trips without an owner that this sign-in made this user's (trips from before users). */
  adoptedTripIds: string[];
}

export type AccountErrorCode = "username_taken" | "invalid_input";

export class AccountError extends Error {
  override name = "AccountError";
  constructor(
    readonly code: AccountErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** A user as the app itself shows them (`/api/auth/me`). */
export interface UserView {
  id: string;
  username: string;
  displayName: string;
  email: string | null;
  isAdmin: boolean;
}

export function userView(u: UserRecord): UserView {
  return { id: u.id, username: u.username, displayName: u.displayName, email: u.email, isAdmin: u.isAdmin };
}

export interface AccessTokenView {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

function tokenView(t: AccessTokenRecord): AccessTokenView {
  return { id: t.id, name: t.name, createdAt: t.createdAt.toISOString(), lastUsedAt: t.lastUsedAt?.toISOString() ?? null };
}

/** Personal access tokens start with this, so they are easy to recognise (and to find in a leak). */
export const TOKEN_PREFIX = "tab_";
/** A session lasts this long after it was last used. */
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** A session's expiry moves at most this often, so not every request writes. */
const SESSION_EXTEND_EVERY_MS = 60 * 60 * 1000;
/** A token's lastUsedAt moves at most this often. */
const TOKEN_TOUCH_EVERY_MS = 60 * 1000;
const TOKEN_NAME_MAX = 80;

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const random = () => randomBytes(32).toString("base64url");

export class AccountService {
  constructor(
    private readonly store: Store,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /**
   * After the identity provider let someone in: finds or creates their user,
   * refreshes their name, email and admin flag, and gives them every trip
   * that has no owner yet (the trips from before users), all in one
   * transaction, so two people signing in at once cannot both adopt them.
   */
  async signIn(claims: SignInClaims, options: SignInOptions = {}): Promise<SignInResult> {
    return this.store.transaction(async (repos) => {
      const now = this.now();
      const existing = await repos.users.findBySubject(claims.issuer, claims.subject);
      const holder = await repos.users.findByUsername(claims.username);
      if (holder && holder.id !== existing?.id) {
        throw new AccountError(
          "username_taken",
          `Another account already uses the username "${claims.username}" in this app.`,
        );
      }
      const inGroup = options.adminGroup ? claims.groups.includes(options.adminGroup) : null;
      let user: UserRecord;
      if (existing) {
        user = await repos.users.update(existing.id, {
          username: claims.username,
          displayName: claims.displayName,
          email: claims.email,
          isAdmin: inGroup ?? existing.isAdmin,
          lastSeenAt: now,
        });
      } else {
        const first = (await repos.users.count()) === 0;
        user = await repos.users.create({
          issuer: claims.issuer,
          subject: claims.subject,
          username: claims.username,
          displayName: claims.displayName,
          email: claims.email,
          isAdmin: inGroup ?? first,
        });
      }
      const adoptedTripIds = await repos.members.adoptOwnerless(user.id);
      return { user, adoptedTripIds };
    });
  }

  async findUser(id: string): Promise<UserRecord | null> {
    return this.store.users.findById(id);
  }

  /** For the stdio MCP program's `--user`. */
  async findUserByUsername(username: string): Promise<UserRecord | null> {
    return this.store.users.findByUsername(username.trim());
  }

  // --- Sessions --------------------------------------------------------------

  /** A new session; `cookie` is the value for the session cookie, stored only as its hash. */
  async createSession(userId: string): Promise<{ cookie: string; expiresAt: Date }> {
    const cookie = random();
    const expiresAt = new Date(this.now().getTime() + SESSION_TTL_MS);
    await this.store.sessions.create({ id: sha256(cookie), userId, expiresAt });
    return { cookie, expiresAt };
  }

  /**
   * The user behind a session cookie, or null (unknown or expired; an
   * expired one is deleted). A session in use is extended to 30 days from
   * now, at most once an hour.
   */
  async resolveSession(cookie: string): Promise<{ user: UserRecord; expiresAt: Date } | null> {
    if (!cookie) return null;
    const id = sha256(cookie);
    const session = await this.store.sessions.find(id);
    if (!session) return null;
    const now = this.now();
    if (session.expiresAt.getTime() <= now.getTime()) {
      await this.store.sessions.delete(id);
      return null;
    }
    const user = await this.store.users.findById(session.userId);
    if (!user) return null;
    let expiresAt = session.expiresAt;
    if (expiresAt.getTime() - now.getTime() < SESSION_TTL_MS - SESSION_EXTEND_EVERY_MS) {
      expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
      await this.store.sessions.extend(id, expiresAt);
      await this.store.users.update(user.id, { lastSeenAt: now });
    }
    return { user, expiresAt };
  }

  async deleteSession(cookie: string): Promise<void> {
    if (cookie) await this.store.sessions.delete(sha256(cookie));
  }

  /** Removes expired sessions; the server calls it now and then. */
  deleteExpiredSessions(): Promise<number> {
    return this.store.sessions.deleteExpired(this.now());
  }

  // --- Personal access tokens ------------------------------------------------

  /** A new token; `secret` is shown once and never stored, only its hash. */
  async createToken(userId: string, name: string): Promise<{ token: AccessTokenView; secret: string }> {
    // eslint-disable-next-line no-control-regex
    const clean = name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, TOKEN_NAME_MAX).trim();
    if (!clean) throw new AccountError("invalid_input", "Give the token a name, such as the program that will use it.");
    const secret = `${TOKEN_PREFIX}${random()}`;
    const token = await this.store.tokens.create({ userId, name: clean, tokenHash: sha256(secret) });
    return { token: tokenView(token), secret };
  }

  async listTokens(userId: string): Promise<AccessTokenView[]> {
    return (await this.store.tokens.listByUser(userId)).map(tokenView);
  }

  /** False when the user has no token with this id. */
  revokeToken(userId: string, tokenId: string): Promise<boolean> {
    return this.store.tokens.delete(userId, tokenId);
  }

  /** The user a bearer token belongs to, or null. Notes the use at most once a minute. */
  async resolveToken(secret: string): Promise<UserRecord | null> {
    if (!secret.startsWith(TOKEN_PREFIX)) return null;
    const hash = sha256(secret);
    // Looked up by its hash: what is compared is not the secret itself.
    const token = await this.store.tokens.findByHash(hash);
    if (!token) return null;
    const now = this.now();
    if (!token.lastUsedAt || now.getTime() - token.lastUsedAt.getTime() >= TOKEN_TOUCH_EVERY_MS) {
      await this.store.tokens.touch(token.id, now);
    }
    return this.store.users.findById(token.userId);
  }
}

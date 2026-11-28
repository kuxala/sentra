import type { CloudError, GithubIdentity } from "@sentra/contracts";
import { GithubIdentitySchema } from "@sentra/contracts";
import type { MiddlewareHandler } from "hono";
import { createMiddleware } from "hono/factory";
import type { GithubOidcVerifier } from "./github-oidc";

/**
 * Authentication for every `/v1` request. Only GitHub Actions OIDC tokens are accepted, and only
 * from the `Authorization: Bearer` header: never a query string, never a cookie, never an API key.
 *
 * `devAuth` is the local-only bypass. It exists so acceptance checks can use curl against a local
 * server, is disabled unless the operator explicitly enables it, and is never enabled in deploy.
 */

/** A Hono env whose `identity` is always set by `createAuthMiddleware` before the handler runs. */
export type CloudEnv = {
  Variables: {
    identity: GithubIdentity;
  };
};

export interface AuthMiddlewareOptions {
  verifier: GithubOidcVerifier;
  /** Local-only dev identity header. False everywhere except an explicit local check. */
  devAuth: boolean;
}

const DEV_IDENTITY_HEADER = "x-sentra-dev-identity";
const DEV_AUTH_WARNING = "[cloud] DEV AUTH ENABLED: never use in production";

/** One line per process start, however many middleware instances the app builds. */
let devAuthWarningLogged = false;

export function createAuthMiddleware({
  verifier,
  devAuth,
}: AuthMiddlewareOptions): MiddlewareHandler<CloudEnv> {
  if (devAuth && !devAuthWarningLogged) {
    devAuthWarningLogged = true;
    console.warn(DEV_AUTH_WARNING);
  }

  return createMiddleware<CloudEnv>(async (c, next) => {
    const devIdentityHeader = devAuth ? c.req.header(DEV_IDENTITY_HEADER) : undefined;
    if (devIdentityHeader !== undefined) {
      const identity = parseDevIdentity(devIdentityHeader);
      if (identity === null) {
        return c.json({ error: "unauthorized", message: "bad_claims" } satisfies CloudError, 401);
      }
      c.set("identity", identity);
      await next();
      return;
    }

    const token = readBearerToken({ header: c.req.header("Authorization") });
    if (token === null) {
      return c.json({ error: "unauthorized" } satisfies CloudError, 401);
    }

    const result = await verifier.verify({ token });
    if (result.status === "rejected") {
      return c.json(
        { error: "unauthorized", message: result.reason } satisfies CloudError,
        401,
      );
    }

    c.set("identity", result.identity);
    await next();
  });
}

/** `Authorization: Bearer <token>` only. Any other scheme, or an empty token, is unauthenticated. */
function readBearerToken({ header }: { header: string | undefined }): string | null {
  if (header === undefined) {
    return null;
  }
  const separator = header.indexOf(" ");
  if (separator < 0) {
    return null;
  }
  const scheme = header.slice(0, separator);
  const token = header.slice(separator + 1).trim();
  if (scheme.toLowerCase() !== "bearer" || token.length === 0) {
    return null;
  }
  return token;
}

/** Dev-only: the caller supplies a whole `GithubIdentity` as JSON. Still validated by the schema. */
function parseDevIdentity(header: string): GithubIdentity | null {
  let value: unknown;
  try {
    value = JSON.parse(header);
  } catch {
    return null;
  }
  const parsed = GithubIdentitySchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

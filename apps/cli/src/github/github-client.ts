import * as z from "zod";
import { SUMMARY_MARKER } from "./pr-comment-render";

/**
 * Minimal GitHub REST client for the PR bot. It reads and writes PR comments, adds the eyes
 * reaction and reads one pull request. HTTP and network failures come back as values, never
 * as throws, and the token exists only in the Authorization header.
 */

const GITHUB_API_VERSION = "2022-11-28";
const DEFAULT_API_URL = "https://api.github.com";
const COMMENTS_PER_PAGE = 100;
const MAX_COMMENT_PAGES = 10;

const GithubUserSchema = z
  .object({
    login: z.string(),
    type: z.string(),
  })
  .nullable();

const GithubIssueCommentSchema = z.object({
  id: z.number().int(),
  body: z.string().nullable(),
  html_url: z.string(),
  user: GithubUserSchema,
});

const GithubIssueCommentListSchema = z.array(GithubIssueCommentSchema);

const GithubPullRequestSchema = z.object({
  head: z.object({
    sha: z.string(),
    ref: z.string(),
    repo: z.object({ full_name: z.string() }).nullable(),
  }),
  base: z.object({
    repo: z.object({ full_name: z.string() }).nullable(),
  }),
});

const GithubErrorBodySchema = z.object({
  message: z.string().optional(),
});

type FetchLike = typeof fetch;

export interface GithubClientOptions {
  token: string;
  repository: string;
  /** Defaults to `https://api.github.com`; callers pass `GITHUB_API_URL` when set. */
  apiUrl?: string;
  fetchImpl?: FetchLike;
}

export interface GithubOk<T> {
  ok: true;
  value: T;
}

export interface GithubFailed {
  ok: false;
  /** HTTP status, or null for a network or transport failure. */
  status: number | null;
  message: string;
}

export type GithubResult<T> = GithubOk<T> | GithubFailed;

export interface GithubComment {
  id: number;
  body: string;
  url: string;
}

export interface GithubCreatedComment {
  commentId: number;
  url: string;
}

export interface GithubUpsertedComment extends GithubCreatedComment {
  created: boolean;
}

export interface GithubReaction {
  reactionId: number;
}

export interface GithubPullRequestInfo {
  headSha: string;
  headRepoFullName: string;
  baseRepoFullName: string;
  headRef: string;
}

export interface FindSummaryCommentInput {
  prNumber: number;
}

export interface UpsertSummaryCommentInput {
  prNumber: number;
  body: string;
}

export interface CreateCommentInput {
  prNumber: number;
  body: string;
}

export interface AddReactionInput {
  commentId: number;
  content: "eyes";
}

export interface GetPullRequestInput {
  prNumber: number;
}

interface GithubRequest {
  method: "GET" | "POST" | "PATCH";
  path: string;
  body?: unknown;
}

/** Collapses whitespace and removes every occurrence of the token from an error message. */
function redactToken(value: string, token: string): string {
  const secrets = [token, token.trim(), token.replace(/\s+/g, " ").trim()]
    .filter((secret) => secret.length > 0)
    .sort((left, right) => right.length - left.length);
  return secrets.reduce((text, secret) => text.replaceAll(secret, "[redacted]"), value);
}

function failureMessage(value: string, token: string): string {
  return redactToken(value.replace(/\s+/g, " "), token).slice(0, 300);
}

export class GithubClient {
  private readonly token: string;
  private readonly repositoryPath: string;
  private readonly apiUrl: string;
  private readonly fetchImpl: FetchLike;

  constructor({ token, repository, apiUrl = DEFAULT_API_URL, fetchImpl = fetch }: GithubClientOptions) {
    const [owner, name, ...rest] = repository.split("/");
    if (owner === undefined || name === undefined || rest.length > 0) {
      throw new Error("repository must be owner/name");
    }
    this.token = token;
    this.repositoryPath = `/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;
    this.apiUrl = apiUrl.replace(/\/+$/, "");
    this.fetchImpl = fetchImpl;
  }

  /** Pages through the PR comments and returns the newest summary comment written by a bot. */
  async findSummaryComment({ prNumber }: FindSummaryCommentInput): Promise<GithubResult<GithubComment | null>> {
    let newest: GithubComment | null = null;
    for (let page = 1; page <= MAX_COMMENT_PAGES; page += 1) {
      const result = await this.request({
        method: "GET",
        path: `${this.repositoryPath}/issues/${prNumber}/comments?per_page=${COMMENTS_PER_PAGE}&page=${page}`,
      });
      if (!result.ok) {
        return result;
      }
      const parsed = GithubIssueCommentListSchema.safeParse(result.value);
      if (!parsed.success) {
        return { ok: false, status: 200, message: "unexpected comment list response from GitHub" };
      }
      for (const comment of parsed.data) {
        if (comment.body !== null && comment.body.startsWith(SUMMARY_MARKER) && comment.user?.type === "Bot") {
          newest = { id: comment.id, body: comment.body, url: comment.html_url };
        }
      }
      if (parsed.data.length < COMMENTS_PER_PAGE) {
        break;
      }
    }
    return { ok: true, value: newest };
  }

  /** Updates the existing summary comment or creates the first one, so a PR always has exactly one. */
  async upsertSummaryComment({
    prNumber,
    body,
  }: UpsertSummaryCommentInput): Promise<GithubResult<GithubUpsertedComment>> {
    const found = await this.findSummaryComment({ prNumber });
    if (!found.ok) {
      return found;
    }
    if (found.value === null) {
      const created = await this.createComment({ prNumber, body });
      if (!created.ok) {
        return created;
      }
      return { ok: true, value: { ...created.value, created: true } };
    }
    const result = await this.request({
      method: "PATCH",
      path: `${this.repositoryPath}/issues/comments/${found.value.id}`,
      body: { body },
    });
    if (!result.ok) {
      return result;
    }
    const parsed = GithubIssueCommentSchema.safeParse(result.value);
    if (!parsed.success) {
      return { ok: false, status: 200, message: "unexpected comment response from GitHub" };
    }
    return { ok: true, value: { commentId: parsed.data.id, url: parsed.data.html_url, created: false } };
  }

  async createComment({ prNumber, body }: CreateCommentInput): Promise<GithubResult<GithubCreatedComment>> {
    const result = await this.request({
      method: "POST",
      path: `${this.repositoryPath}/issues/${prNumber}/comments`,
      body: { body },
    });
    if (!result.ok) {
      return result;
    }
    const parsed = GithubIssueCommentSchema.safeParse(result.value);
    if (!parsed.success) {
      return { ok: false, status: 201, message: "unexpected comment response from GitHub" };
    }
    return { ok: true, value: { commentId: parsed.data.id, url: parsed.data.html_url } };
  }

  async addReaction({ commentId, content }: AddReactionInput): Promise<GithubResult<GithubReaction>> {
    const result = await this.request({
      method: "POST",
      path: `${this.repositoryPath}/issues/comments/${commentId}/reactions`,
      body: { content },
    });
    if (!result.ok) {
      return result;
    }
    const parsed = z.object({ id: z.number().int() }).safeParse(result.value);
    if (!parsed.success) {
      return { ok: false, status: 200, message: "unexpected reaction response from GitHub" };
    }
    return { ok: true, value: { reactionId: parsed.data.id } };
  }

  async getPullRequest({ prNumber }: GetPullRequestInput): Promise<GithubResult<GithubPullRequestInfo>> {
    const result = await this.request({ method: "GET", path: `${this.repositoryPath}/pulls/${prNumber}` });
    if (!result.ok) {
      return result;
    }
    const parsed = GithubPullRequestSchema.safeParse(result.value);
    if (!parsed.success) {
      return { ok: false, status: 200, message: "unexpected pull request response from GitHub" };
    }
    const { head, base } = parsed.data;
    if (head.repo === null || base.repo === null) {
      return { ok: false, status: 200, message: "pull request repository is not available" };
    }
    return {
      ok: true,
      value: {
        headSha: head.sha,
        headRepoFullName: head.repo.full_name,
        baseRepoFullName: base.repo.full_name,
        headRef: head.ref,
      },
    };
  }

  private async request({ method, path, body }: GithubRequest): Promise<GithubResult<unknown>> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.apiUrl}${path}`, {
        method,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${this.token}`,
          "X-GitHub-Api-Version": GITHUB_API_VERSION,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      return { ok: false, status: null, message: "network error: GitHub request failed" };
    }
    const value = await this.readJson(response);
    if (!response.ok) {
      const parsed = GithubErrorBodySchema.safeParse(value);
      const detail = parsed.success && parsed.data.message ? parsed.data.message : `HTTP ${response.status}`;
      return { ok: false, status: response.status, message: failureMessage(detail, this.token) };
    }
    return { ok: true, value };
  }

  private async readJson(response: Response): Promise<unknown> {
    try {
      return await response.json();
    } catch {
      return undefined;
    }
  }
}

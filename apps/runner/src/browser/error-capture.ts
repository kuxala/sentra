import type { ConsoleMessage, Page, Request } from "playwright";
import type { ObservedError } from "@sentra/contracts";
import { redactText, redactUrl } from "./redact";

export interface InjectionOracle {
  isInjectedRequest(request: Request): boolean;
  isInjectedUrl(url: string): boolean;
}

export interface DenialOracle {
  isDenied(request: Request): boolean;
}

export interface ErrorCaptureParams {
  page: Page;
  injection: InjectionOracle;
  denials: DenialOracle;
}

const MAX_ERROR_TEXT = 500;

function clip(text: string): string {
  const redacted = redactText(text);
  return redacted.length > MAX_ERROR_TEXT ? `${redacted.slice(0, MAX_ERROR_TEXT)}...` : redacted;
}

/**
 * Console errors, uncaught page errors, failed requests and HTTP error responses of one execution, redacted.
 * A response or console line caused by an injected fault is annotated `injected: true`; policy-denied requests
 * are not product errors and are reported through the policy's denial log instead.
 */
export class ErrorCapture {
  private readonly captured: ObservedError[] = [];
  private cursor = 0;

  constructor({ page, injection, denials }: ErrorCaptureParams) {
    page.on("console", (message: ConsoleMessage) => {
      if (message.type() !== "error") {
        return;
      }
      const url = message.location().url;
      this.captured.push({
        kind: "console",
        text: clip(message.text()),
        injected: url !== "" && injection.isInjectedUrl(url),
      });
    });
    page.on("pageerror", (error: Error) => {
      this.captured.push({ kind: "page", text: clip(error.message), injected: false });
    });
    page.on("requestfailed", (request: Request) => {
      if (denials.isDenied(request)) {
        return;
      }
      const reason = request.failure()?.errorText ?? "request failed";
      this.captured.push({
        kind: "request",
        text: clip(`${request.method()} ${redactUrl(request.url())}: ${reason}`),
        injected: injection.isInjectedRequest(request),
      });
    });
    page.on("response", (response) => {
      if (response.status() < 400) {
        return;
      }
      const request = response.request();
      this.captured.push({
        kind: "request",
        text: clip(`${request.method()} ${redactUrl(response.url())}: HTTP ${response.status()}`),
        injected: injection.isInjectedRequest(request),
      });
    });
  }

  /** Everything captured so far (copy). */
  all(): ObservedError[] {
    return [...this.captured];
  }

  /** Errors captured since the previous drain; P4 calls it once per step. */
  drain(): ObservedError[] {
    const next = this.captured.slice(this.cursor);
    this.cursor = this.captured.length;
    return next;
  }
}

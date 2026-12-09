import { describe, expect, it } from "vitest";
import { checkRequest, isLoopbackHost } from "./request-guard";

const JSON_TYPE = "application/json";
function check(method: string, pathname: string, headers: Record<string, string>) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return checkRequest({ method, pathname, header: (name) => lower[name] ?? null });
}
const sameOrigin = { host: "localhost:3000", origin: "http://localhost:3000", "sec-fetch-site": "same-origin" };

describe("host check", () => {
  it("accepts loopback names on any port", () => {
    for (const host of ["localhost", "localhost:3000", "127.0.0.1:3001", "[::1]:3000", "app.localhost:3000", "LOCALHOST:3000"]) {
      expect(isLoopbackHost(host)).toBe(true);
    }
  });
  it("refuses other names, including look-alikes used for DNS rebinding", () => {
    for (const host of [null, "", "evil.example", "localhost.evil.example", "127.0.0.1.evil.example:3000", "192.168.1.20:3000"]) {
      expect(isLoopbackHost(host)).toBe(false);
    }
    expect(check("GET", "/portfolio", { host: "evil.example" })).toMatchObject({ status: 403 });
    expect(check("GET", "/api/portfolio", { host: "evil.example:3000" })).toMatchObject({ status: 403 });
  });
});

describe("reads", () => {
  it("lets pages and GET routes through, even when opened from another site", () => {
    expect(check("GET", "/", { host: "localhost:3000", "sec-fetch-site": "cross-site" })).toBeNull();
    expect(check("GET", "/api/portfolio", { host: "localhost:3000", "sec-fetch-site": "cross-site" })).toBeNull();
    // Sharesight redirects the browser back here after sign-in.
    expect(check("GET", "/api/sharesight/callback", { host: "localhost:3000", "sec-fetch-site": "cross-site" })).toBeNull();
  });
  it("refuses a cross-site GET to a route that changes stored tokens", () => {
    expect(check("GET", "/api/sharesight/exchange", { host: "localhost:3000", "sec-fetch-site": "cross-site" }))
      .toMatchObject({ status: 403 });
    expect(check("GET", "/api/sharesight/exchange", { host: "localhost:3000", "sec-fetch-site": "none" })).toBeNull();
  });
});

describe("writes", () => {
  const body = { "content-type": JSON_TYPE, "content-length": "20" };

  it("accepts the app's own JSON requests", () => {
    expect(check("POST", "/api/research/generate", { ...sameOrigin, ...body })).toBeNull();
    expect(check("PUT", "/api/valuation/assumptions", { ...sameOrigin, ...body, "content-type": "application/json; charset=utf-8" })).toBeNull();
  });
  it("accepts the app's own requests that carry no body", () => {
    expect(check("DELETE", "/api/watchlist/3", sameOrigin)).toBeNull();
    expect(check("POST", "/api/alerts/check", { ...sameOrigin, "content-length": "0" })).toBeNull();
  });
  it("refuses another site's page, whatever it sends", () => {
    for (const path of ["/api/research/delete", "/api/research/generate", "/api/portfolio", "/api/picks",
      "/api/watchlist", "/api/valuation/assumptions", "/api/sharesight/sync"]) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
        expect(check(method, path, { host: "localhost:3000", origin: "https://evil.example", "sec-fetch-site": "cross-site", ...body }))
          .toMatchObject({ status: 403 });
      }
    }
    // Same machine, different port is still a different origin.
    expect(check("POST", "/api/picks", { host: "localhost:3000", origin: "http://localhost:8080", ...body })).toMatchObject({ status: 403 });
    expect(check("POST", "/api/picks", { host: "localhost:3000", origin: "http://127.0.0.1:3000", ...body })).toMatchObject({ status: 403 });
    // Sandboxed frames and file:// pages send the literal string "null".
    expect(check("POST", "/api/picks", { host: "localhost:3000", origin: "null", ...body })).toMatchObject({ status: 403 });
    // An older browser that sends Origin but no Sec-Fetch-Site.
    expect(check("DELETE", "/api/research/delete", { host: "localhost:3000", origin: "https://evil.example" })).toMatchObject({ status: 403 });
    expect(check("POST", "/api/alerts/check", { host: "localhost:3000", "sec-fetch-site": "same-site" })).toMatchObject({ status: 403 });
  });
  it("refuses bodies that are not declared as JSON", () => {
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x", ""]) {
      const headers: Record<string, string> = { ...sameOrigin, "content-length": "12" };
      if (type) headers["content-type"] = type;
      expect(check("POST", "/api/portfolio", headers)).toMatchObject({ status: 415 });
    }
    expect(check("POST", "/api/portfolio", { ...sameOrigin, "transfer-encoding": "chunked", "content-type": "text/plain" }))
      .toMatchObject({ status: 415 });
  });
  it("lets the Morningstar import take a spreadsheet or CSV, and nothing else does", () => {
    const xlsx = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
    expect(check("POST", "/api/morningstar", { ...sameOrigin, "content-length": "900", "content-type": xlsx })).toBeNull();
    expect(check("POST", "/api/morningstar", { ...sameOrigin, "content-length": "900", "content-type": "text/csv" })).toBeNull();
    expect(check("POST", "/api/portfolio", { ...sameOrigin, "content-length": "900", "content-type": xlsx })).toMatchObject({ status: 415 });
  });
  it("lets command-line clients on this machine through", () => {
    expect(check("POST", "/api/alerts/check", { host: "127.0.0.1:3000" })).toBeNull();
    expect(check("POST", "/api/picks", { host: "127.0.0.1:3000", ...body })).toBeNull();
  });
});

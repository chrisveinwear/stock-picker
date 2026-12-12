import { describe, expect, it } from "vitest";
import { unratedNewsWarning } from "./news-health-message";

describe("unratedNewsWarning", () => {
  it("says nothing when every headline is rated or health is unknown", () => {
    expect(unratedNewsWarning(null)).toBeNull();
    expect(unratedNewsWarning({ unclassified: 0, classifierError: "old failure" })).toBeNull();
  });

  it("names the count and the classifier failure, with sign-in help when that is the cause", () => {
    expect(unratedNewsWarning({ unclassified: 12, classifierError: "Claude CLI is not signed in." })).toEqual({
      headline: "12 recent news items have not been rated for impact.",
      detail: "Impact and thesis flags below are missing for them. The last rating attempt failed: Claude CLI is not signed in.",
      signIn: true,
    });
    expect(unratedNewsWarning({ unclassified: 1, classifierError: null })).toMatchObject({
      headline: "1 recent news item has not been rated for impact.", signIn: false,
    });
  });
});

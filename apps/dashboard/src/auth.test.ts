import { describe, it, expect } from "vitest";
import type { Session } from "./auth";
import { initiateAuthRequest, parseAuthResponse, requestUrl, requestHeaders, isValid, newPasswordRequest, forgotPasswordRequest, confirmForgotPasswordRequest, parseForgotResponse } from "./auth";

const cfg = { region: "ap-south-1", clientId: "abc123" };

describe("pilot sign-in", () => {
  it("builds a Cognito InitiateAuth call with USER_PASSWORD_AUTH", () => {
    const { url, init } = initiateAuthRequest(cfg, "a@b.c", "pw");
    expect(url).toBe("https://cognito-idp.ap-south-1.amazonaws.com/");
    expect((init.headers as Record<string, string>)["X-Amz-Target"]).toBe("AWSCognitoIdentityProviderService.InitiateAuth");
    expect(JSON.parse(init.body as string)).toEqual({
      AuthFlow: "USER_PASSWORD_AUTH",
      ClientId: "abc123",
      AuthParameters: { USERNAME: "a@b.c", PASSWORD: "pw" },
    });
  });

  it("turns a successful reply into a session that expires", () => {
    const s = parseAuthResponse(200, { AuthenticationResult: { IdToken: "tok", ExpiresIn: 3600 } }, "a@b.c", 1000) as Session;
    expect(s).toEqual({ idToken: "tok", email: "a@b.c", expiresAt: 1000 + 3600_000 });
    expect(isValid(s, 2000)).toBe(true);
    expect(isValid(s, 1000 + 3600_000)).toBe(false);
  });

  it("gives a plain message for a wrong password", () => {
    expect(() => parseAuthResponse(400, { __type: "NotAuthorizedException" }, "a")).toThrow("Wrong email or password.");
    expect(() => parseAuthResponse(400, { __type: "InvalidPasswordException", message: "Password does not conform to policy" }, "a")).toThrow(/policy/);
  });

  it("asks for a new password when signing in with the temporary one AWS emailed", () => {
    expect(parseAuthResponse(200, { ChallengeName: "NEW_PASSWORD_REQUIRED", Session: "sess" }, "a")).toEqual({ newPasswordRequired: true, session: "sess" });
    expect(() => parseAuthResponse(200, { ChallengeName: "SMS_MFA", Session: "s" }, "a")).toThrow();
  });

  it("answers the new-password challenge with RespondToAuthChallenge", () => {
    const { url, init } = newPasswordRequest(cfg, "a@b.c", "NewPassword123", "sess");
    expect(url).toBe("https://cognito-idp.ap-south-1.amazonaws.com/");
    expect((init.headers as Record<string, string>)["X-Amz-Target"]).toBe("AWSCognitoIdentityProviderService.RespondToAuthChallenge");
    expect(JSON.parse(init.body as string)).toEqual({
      ChallengeName: "NEW_PASSWORD_REQUIRED",
      ClientId: "abc123",
      Session: "sess",
      ChallengeResponses: { USERNAME: "a@b.c", NEW_PASSWORD: "NewPassword123" },
    });
  });

  it("sends signed-in requests to the protected route with the token, others to the public demo", () => {
    const s = { idToken: "tok", email: "a", expiresAt: 10_000_000 };
    expect(requestUrl("https://x/prod/", s, 0)).toBe("https://x/prod/pilot/request");
    expect(requestHeaders(s, 0).Authorization).toBe("tok");
    expect(requestUrl("https://x/prod", null, 0)).toBe("https://x/prod/request");
    expect(requestHeaders(null, 0).Authorization).toBeUndefined();
  });
});

describe("feedbackUrl (RT1)", () => {
  it("posts a participant's judgement to the authenticated pilot route", async () => {
    const { feedbackUrl } = await import("./auth");
    expect(feedbackUrl("https://x/prod/", "req 1")).toBe("https://x/prod/pilot/requests/req%201/feedback");
  });
});

describe("forgot password", () => {
  it("asks Cognito to email a reset code", () => {
    const { init } = forgotPasswordRequest(cfg, "a@b.c");
    expect((init.headers as Record<string, string>)["X-Amz-Target"]).toBe("AWSCognitoIdentityProviderService.ForgotPassword");
    expect(JSON.parse(init.body as string)).toEqual({ ClientId: "abc123", Username: "a@b.c" });
  });

  it("sets the new password with the emailed code", () => {
    const { init } = confirmForgotPasswordRequest(cfg, "a@b.c", "123456", "NewPassword123");
    expect((init.headers as Record<string, string>)["X-Amz-Target"]).toBe("AWSCognitoIdentityProviderService.ConfirmForgotPassword");
    expect(JSON.parse(init.body as string)).toEqual({ ClientId: "abc123", Username: "a@b.c", ConfirmationCode: "123456", Password: "NewPassword123" });
  });

  it("explains the failures a person can act on", () => {
    expect(() => parseForgotResponse(200, {})).not.toThrow();
    expect(() => parseForgotResponse(400, { __type: "CodeMismatchException" })).toThrow(/code/i);
    expect(() => parseForgotResponse(400, { __type: "ExpiredCodeException" })).toThrow(/expired/i);
    expect(() => parseForgotResponse(400, { __type: "NotAuthorizedException" })).toThrow(/temporary password/i);
    expect(() => parseForgotResponse(400, { __type: "LimitExceededException" })).toThrow(/later/i);
    expect(() => parseForgotResponse(400, { __type: "InvalidPasswordException", message: "too short" })).toThrow(/too short/);
  });
});

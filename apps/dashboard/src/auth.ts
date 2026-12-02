// Pilot sign-in against Cognito (T2.1), without an SDK: one InitiateAuth call with
// USER_PASSWORD_AUTH. The ID token goes in the Authorization header of /pilot/* calls,
// which API Gateway's Cognito authorizer checks. Kept in sessionStorage only, so it is
// gone when the tab closes.

export interface CognitoConfig {
  region: string;
  clientId: string;
}

export interface Session {
  idToken: string;
  email: string;
  expiresAt: number;
}

// First sign-in with the temporary password AWS emailed: Cognito asks for a new one.
export interface NewPasswordChallenge {
  newPasswordRequired: true;
  session: string;
}

function cognitoCall(cfg: CognitoConfig, target: string, body: object): { url: string; init: RequestInit } {
  return {
    url: `https://cognito-idp.${cfg.region}.amazonaws.com/`,
    init: {
      method: "POST",
      headers: { "Content-Type": "application/x-amz-json-1.1", "X-Amz-Target": `AWSCognitoIdentityProviderService.${target}` },
      body: JSON.stringify(body),
    },
  };
}

export function newPasswordRequest(cfg: CognitoConfig, email: string, newPassword: string, session: string): { url: string; init: RequestInit } {
  return cognitoCall(cfg, "RespondToAuthChallenge", {
    ChallengeName: "NEW_PASSWORD_REQUIRED",
    ClientId: cfg.clientId,
    Session: session,
    ChallengeResponses: { USERNAME: email, NEW_PASSWORD: newPassword },
  });
}

// Forgotten password: Cognito emails a code, then the code and a new password are sent back.
export function forgotPasswordRequest(cfg: CognitoConfig, email: string): { url: string; init: RequestInit } {
  return cognitoCall(cfg, "ForgotPassword", { ClientId: cfg.clientId, Username: email });
}

export function confirmForgotPasswordRequest(cfg: CognitoConfig, email: string, code: string, newPassword: string): { url: string; init: RequestInit } {
  return cognitoCall(cfg, "ConfirmForgotPassword", { ClientId: cfg.clientId, Username: email, ConfirmationCode: code, Password: newPassword });
}

export function parseForgotResponse(status: number, body: any): void {
  if (status === 200) return;
  const type = String(body?.__type ?? "");
  if (type.includes("CodeMismatchException")) throw new Error("That code is not right; check the latest email.");
  if (type.includes("ExpiredCodeException")) throw new Error("That code has expired; ask for a new one.");
  if (type.includes("NotAuthorizedException")) throw new Error("This account still has its temporary password: sign in with the one AWS emailed you, or reply to your invitation for a new one.");
  if (type.includes("LimitExceededException") || type.includes("TooManyRequestsException")) throw new Error("Too many attempts; please try again later.");
  if (type.includes("InvalidPasswordException")) throw new Error(`New password not accepted: ${body?.message ?? "use at least 12 characters with upper and lower case letters and a digit"}.`);
  if (type.includes("UserNotFoundException")) throw new Error("No pilot account uses that email.");
  throw new Error(body?.message ?? `Request failed (HTTP ${status}).`);
}

export function initiateAuthRequest(cfg: CognitoConfig, email: string, password: string): { url: string; init: RequestInit } {
  return {
    url: `https://cognito-idp.${cfg.region}.amazonaws.com/`,
    init: {
      method: "POST",
      headers: {
        "Content-Type": "application/x-amz-json-1.1",
        "X-Amz-Target": "AWSCognitoIdentityProviderService.InitiateAuth",
      },
      body: JSON.stringify({
        AuthFlow: "USER_PASSWORD_AUTH",
        ClientId: cfg.clientId,
        AuthParameters: { USERNAME: email, PASSWORD: password },
      }),
    },
  };
}

// Turns Cognito's reply into a session, or throws a message a person can act on.
export function parseAuthResponse(status: number, body: any, email: string, now = Date.now()): Session | NewPasswordChallenge {
  if (status !== 200) {
    const type = String(body?.__type ?? "");
    if (type.includes("NotAuthorizedException") || type.includes("UserNotFoundException")) {
      throw new Error("Wrong email or password.");
    }
    if (type.includes("InvalidPasswordException")) throw new Error(`New password not accepted: ${body?.message ?? "use at least 12 characters with upper and lower case letters and a digit"}.`);
    if (type.includes("PasswordResetRequiredException")) throw new Error("A password reset is required; ask the operator.");
    throw new Error(body?.message ?? `Sign-in failed (HTTP ${status}).`);
  }
  if (body?.ChallengeName === "NEW_PASSWORD_REQUIRED" && body?.Session) {
    return { newPasswordRequired: true, session: body.Session };
  }
  if (body?.ChallengeName) throw new Error("This sign-in needs a step the dashboard does not support; ask the operator.");
  const result = body?.AuthenticationResult;
  if (!result?.IdToken) throw new Error("Sign-in failed: no token returned.");
  return { idToken: result.IdToken, email, expiresAt: now + (result.ExpiresIn ?? 3600) * 1000 };
}

export function isValid(session: Session | null, now = Date.now()): session is Session {
  return !!session && session.expiresAt - 30_000 > now;
}

// Pilot requests go through the authorised route; everyone else uses the public demo.
export function requestUrl(apiBase: string, session: Session | null, now = Date.now()): string {
  const base = apiBase.replace(/\/$/, "");
  return isValid(session, now) ? `${base}/pilot/request` : `${base}/request`;
}

// RT1: a signed-in participant's judgement of an answer goes to the pilot route only.
export function feedbackUrl(apiBase: string, requestId: string): string {
  return `${apiBase.replace(/\/$/, "")}/pilot/requests/${encodeURIComponent(requestId)}/feedback`;
}

export function requestHeaders(session: Session | null, now = Date.now()): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json" };
  if (isValid(session, now)) h.Authorization = session.idToken;
  return h;
}

const KEY = "sage.pilotSession";
export function loadSession(): Session | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Session) : null;
  } catch {
    return null;
  }
}
export function saveSession(s: Session | null): void {
  try {
    if (s) sessionStorage.setItem(KEY, JSON.stringify(s));
    else sessionStorage.removeItem(KEY);
  } catch {
    // storage unavailable: the session just lasts until reload
  }
}

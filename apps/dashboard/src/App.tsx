import { useCallback, useEffect, useState } from "react";
import "./App.css";
import { ReviewPage } from "./ReviewPage";
import { parseReviewHash } from "./review";
import { chainView, type ChainResult } from "./chain";
import {
  initiateAuthRequest, newPasswordRequest, parseAuthResponse,
  forgotPasswordRequest, confirmForgotPasswordRequest, parseForgotResponse, isValid, requestUrl, requestHeaders, feedbackUrl,
  loadSession, saveSession, type Session,
} from "./auth";

// Set at build time (VITE_COGNITO_CLIENT_ID); without it the pilot sign-in is hidden.
const COGNITO = {
  region: (import.meta.env.VITE_COGNITO_REGION as string | undefined) ?? "ap-south-1",
  clientId: import.meta.env.VITE_COGNITO_CLIENT_ID as string | undefined,
};

function PilotSignIn({ session, onChange }: { session: Session | null; onChange: (s: Session | null) => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [reset, setReset] = useState<null | "ask" | "code">(null);
  const [code, setCode] = useState("");
  const [notice, setNotice] = useState<string | null>(null);
  if (!COGNITO.clientId) return null;

  if (isValid(session)) {
    return (
      <section className="panel pilot pilot-signed-in">
        <span className="pilot-badge">Pilot</span>
        <span>Signed in as <strong>{session.email}</strong>. After each answer, please say whether it was right.</span>
        <button type="button" className="secondary" onClick={() => onChange(null)}>Sign out</button>
      </section>
    );
  }

  async function resetPassword(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const cfg = { region: COGNITO.region, clientId: COGNITO.clientId! };
      const { url, init } = reset === "ask"
        ? forgotPasswordRequest(cfg, email)
        : confirmForgotPasswordRequest(cfg, email, code.trim(), newPassword);
      const res = await fetch(url, init);
      parseForgotResponse(res.status, await res.json().catch(() => ({})));
      if (reset === "ask") {
        setReset("code");
        setNotice("If that email has a pilot account, a code is on its way (check spam).");
      } else {
        setReset(null);
        setCode("");
        setNewPassword("");
        setNotice("Password changed. Sign in with your new password.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed.");
    } finally {
      setBusy(false);
    }
  }

  if (reset) {
    return (
      <section className="panel pilot">
        <h2>Reset your pilot password</h2>
        <p className="pilot-intro">
          {reset === "ask"
            ? "Enter your pilot email and we will send you a code."
            : "Enter the code from the email and choose a new password (12+ characters, upper and lower case, a digit)."}
        </p>
        <form className="pilot-form" onSubmit={resetPassword}>
          {reset === "ask" ? (
            <label>Email<input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
          ) : (
            <>
              <label>Code<input inputMode="numeric" autoComplete="one-time-code" value={code} onChange={(e) => setCode(e.target.value)} required /></label>
              <label>New password<input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} minLength={12} required /></label>
            </>
          )}
          <div className="pilot-actions">
            <button type="submit" disabled={busy}>{busy ? "Please wait..." : reset === "ask" ? "Email me a code" : "Set password"}</button>
            <button type="button" className="link" onClick={() => { setReset(null); setError(null); setNotice(null); }}>Back to sign in</button>
          </div>
          {notice && <p className="notice">{notice}</p>}
          {error && <p className="error">{error}</p>}
        </form>
      </section>
    );
  }

  async function signIn(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const cfg = { region: COGNITO.region, clientId: COGNITO.clientId! };
      const { url, init } = challenge
        ? newPasswordRequest(cfg, email, newPassword, challenge)
        : initiateAuthRequest(cfg, email, password);
      const res = await fetch(url, init);
      const out = parseAuthResponse(res.status, await res.json(), email);
      if ("newPasswordRequired" in out) {
        setChallenge(out.session);
      } else {
        setChallenge(null);
        onChange(out);
      }
      setPassword("");
      setNewPassword("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Sign-in failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="panel pilot">
      <h2>{challenge ? "Choose your password" : "Pilot sign-in"}</h2>
      <p className="pilot-intro">
        {challenge
          ? "Welcome! Choose your own password to finish setting up (12+ characters, upper and lower case, a digit)."
          : <>For invited pilot participants. Anyone can try SAGE below without signing in. <a href="pilot.html">Pilot guide</a></>}
      </p>
      <form className="pilot-form" onSubmit={signIn}>
        {challenge ? (
          <label>New password<input type="password" autoComplete="new-password" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} minLength={12} required /></label>
        ) : (
          <>
            <label>Email<input type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} required /></label>
            <label>Password<input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></label>
          </>
        )}
        <div className="pilot-actions">
          <button type="submit" disabled={busy}>{busy ? "Please wait..." : challenge ? "Set password" : "Sign in"}</button>
          {!challenge && (
            <button type="button" className="link" onClick={() => { setReset("ask"); setError(null); setNotice(null); }}>Forgot password?</button>
          )}
        </div>
        {notice && <p className="notice">{notice}</p>}
        {error && <p className="error">{error}</p>}
      </form>
    </section>
  );
}

interface AuditStep {
  agent: string;
  timestamp: string;
  reasoning?: string;
  input?: unknown;
  output?: unknown;
}

interface PipelineResponse {
  requestId: string;
  status?: "completed" | "paused_for_review" | "failed";
  result?: ChainResult & { explanation: string };
  escalation?: { explanation: string };
  error?: string;
}

// The API address can be set at build time (VITE_API_BASE) so the same dashboard build works
// on any host, such as GitHub Pages; the field in the page still overrides it per browser.
const DEFAULT_API_BASE =
  (import.meta.env.VITE_API_BASE as string | undefined) ||
  "https://hiz4sheyl5.execute-api.ap-south-1.amazonaws.com/prod";
const REPO_URL = "https://github.com/Hikunokyojin/SAGE_Cloud_Project_2026";
const API_BASE_STORAGE_KEY = "sage-dashboard-api-base";

function loadApiBase(): string {
  try {
    return localStorage.getItem(API_BASE_STORAGE_KEY) || DEFAULT_API_BASE;
  } catch {
    return DEFAULT_API_BASE;
  }
}

function formatTimestamp(ts: string): string {
  const d = new Date(ts);
  return Number.isNaN(d.getTime()) ? ts : d.toLocaleString();
}

// T4.1e: a chain result as a graph (columns by dependency depth) and a step table.
function ChainPanel({ result }: { result: ChainResult }) {
  const view = chainView(result);
  if (!view) return null;
  return (
    <div className="chain">
      <div className="chain-graph" aria-label="Service chain graph">
        {view.columns.map((col, c) => (
          <div className="chain-column-wrap" key={c}>
            {c > 0 && <span className="chain-arrow" aria-hidden="true">&rarr;</span>}
            <div className="chain-column">
              {col.map((s) => (
                <div className="chain-node" key={s.step}>
                  <span className="chain-step">Step {s.step}</span>
                  <strong>{s.name}</strong>
                  <span className="chain-cap">{s.capability}</span>
                  {s.uses.length > 0 && <span className="chain-cap">uses step {s.uses.join(", ")}</span>}
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <table className="chain-table">
        <thead>
          <tr><th>Step</th><th>Service</th><th>Price / month</th><th>Uptime</th><th>Latency</th><th>Volume</th></tr>
        </thead>
        <tbody>
          {view.steps.map((s) => (
            <tr key={s.step}>
              <td>{s.step}</td><td>{s.name}</td><td>{s.price}</td><td>{s.uptime}</td>
              <td>{s.latency ?? "-"}</td><td>{s.note ?? "-"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="chain-totals">Chain total: {view.totals}</p>
    </div>
  );
}

function JsonBlock({ label, value }: { label: string; value: unknown }) {
  if (value === undefined) return null;
  return (
    <details className="json-block">
      <summary>{label}</summary>
      <pre>{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
}

function Trace({ requestId, steps }: { requestId: string; steps: AuditStep[] }) {
  if (steps.length === 0) {
    return <p className="empty">No audit records found for {requestId} yet.</p>;
  }
  return (
    <ol className="trace">
      {steps.map((step, i) => (
        <li key={i} className="trace-step">
          <div className="trace-step-header">
            <span className="agent-badge">{step.agent}</span>
            <span className="timestamp">{formatTimestamp(step.timestamp)}</span>
          </div>
          {step.reasoning && <p className="reasoning">{step.reasoning}</p>}
          <div className="json-blocks">
            <JsonBlock label="input" value={step.input} />
            <JsonBlock label="output" value={step.output} />
          </div>
        </li>
      ))}
    </ol>
  );
}

type BackendStatus = "checking" | "online" | "paused";

// The live backend (EC2 + Lambda) can be switched off to save cost. The dashboard is hosted
// separately and stays up, so it checks /health and explains the state instead of failing.
function useBackendStatus(apiBase: string): { status: BackendStatus; recheck: () => void } {
  const [status, setStatus] = useState<BackendStatus>("checking");
  const [tick, setTick] = useState(0);
  const recheck = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    setStatus("checking");
    fetch(`${apiBase.replace(/\/$/, "")}/health`, { signal: controller.signal })
      .then((res) => setStatus(res.ok ? "online" : "paused"))
      .catch(() => setStatus("paused"))
      .finally(() => clearTimeout(timer));
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [apiBase, tick]);

  return { status, recheck };
}

function StatusBanner({ status, recheck }: { status: BackendStatus; recheck: () => void }) {
  if (status === "checking") return <p className="status status-checking">Checking the live backend&hellip;</p>;
  if (status === "online") return <p className="status status-online">&#9679; Live backend online</p>;
  return (
    <div className="status status-paused">
      <strong>The live demo backend is paused to save cost.</strong> The dashboard is still up, and everything works
      again as soon as the backend is switched back on. You can read how it works and see results in the{" "}
      <a href={REPO_URL} target="_blank" rel="noreferrer">
        project repository
      </a>
      , or run it yourself from there.{" "}
      <button type="button" className="link-button" onClick={recheck}>
        Check again
      </button>
    </div>
  );
}

// RT1: after each answer a signed-in pilot participant says whether it was right.
function PilotFeedback({ apiBase, session, requestId }: { apiBase: string; session: Session; requestId: string }) {
  const [comment, setComment] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "done" | "error">("idle");
  async function send(correct: boolean) {
    setState("sending");
    try {
      const res = await fetch(feedbackUrl(apiBase, requestId), {
        method: "POST",
        headers: requestHeaders(session),
        body: JSON.stringify({ correct, ...(comment.trim() ? { comment: comment.trim() } : {}) }),
      });
      setState(res.ok ? "done" : "error");
    } catch {
      setState("error");
    }
  }
  if (state === "done") return <p className="feedback-done">Thank you, your answer is recorded.</p>;
  return (
    <div className="feedback">
      <p><strong>Was this the right answer for your request?</strong></p>
      <textarea placeholder="Optional: what was wrong or missing?" value={comment} maxLength={1000} onChange={(e) => setComment(e.target.value)} rows={2} />
      <div>
        <button type="button" disabled={state === "sending"} onClick={() => send(true)}>Yes, right</button>{" "}
        <button type="button" disabled={state === "sending"} onClick={() => send(false)}>No, not right</button>
      </div>
      {state === "error" && <p className="error">Could not record your answer. Please try again.</p>}
    </div>
  );
}

export function App() {
  const [apiBase, setApiBase] = useState(loadApiBase);
  const { status: backendStatus, recheck } = useBackendStatus(apiBase);
  // A review link from an alert email opens the human review page above the dashboard.
  const [reviewLink] = useState(() => parseReviewHash(window.location.hash));
  const [session, setSessionState] = useState<Session | null>(loadSession);
  const setSession = (s: Session | null) => {
    saveSession(s);
    setSessionState(s);
  };
  const [requestText, setRequestText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [pipelineResult, setPipelineResult] = useState<PipelineResponse | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const [lookupRequestId, setLookupRequestId] = useState("");
  const [traceSteps, setTraceSteps] = useState<AuditStep[]>([]);
  const [traceLoading, setTraceLoading] = useState(false);
  const [traceError, setTraceError] = useState<string | null>(null);

  function persistApiBase(value: string) {
    setApiBase(value);
    try {
      localStorage.setItem(API_BASE_STORAGE_KEY, value);
    } catch {
      // localStorage unavailable (private browsing, etc.) -- non-fatal, just won't persist.
    }
  }

  async function loadTrace(requestId: string) {
    setTraceLoading(true);
    setTraceError(null);
    setActiveRequestId(requestId);
    try {
      const res = await fetch(`${apiBase.replace(/\/$/, "")}/audit/${requestId}`);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      setTraceSteps(data.steps ?? []);
    } catch (err) {
      setTraceError(err instanceof Error ? err.message : "Unknown error");
      setTraceSteps([]);
    } finally {
      setTraceLoading(false);
    }
  }

  async function submitRequest(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setSubmitError(null);
    setPipelineResult(null);
    try {
      const res = await fetch(requestUrl(apiBase, session), {
        method: "POST",
        headers: requestHeaders(session),
        body: JSON.stringify({ text: requestText }),
      });
      if (res.status === 429) throw new Error("Too many requests right now; wait a few seconds and try again.");
      if (res.status === 401) {
        setSession(null);
        throw new Error("Your pilot sign-in has expired; sign in again.");
      }
      const data: PipelineResponse = await res.json();
      setPipelineResult(data);
      await loadTrace(data.requestId);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Unknown error");
    } finally {
      setSubmitting(false);
    }
  }

  async function lookupPastRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!lookupRequestId.trim()) return;
    setPipelineResult(null);
    await loadTrace(lookupRequestId.trim());
  }

  return (
    <div className="dashboard">
      <header>
        <h1>SAGE Observability Dashboard</h1>
        <p className="subtitle">
          Step-by-step, "time-travel debugging" view of the SAGE agent pipeline, sourced from the{" "}
          <code>agent_decisions</code> DynamoDB audit trail via Conductor's <code>GET /audit/:requestId</code>.
        </p>
        <label className="api-base">
          Conductor API base URL:
          <input value={apiBase} onChange={(e) => persistApiBase(e.target.value)} />
        </label>
        <StatusBanner status={backendStatus} recheck={recheck} />
      </header>
      <PilotSignIn session={session} onChange={setSession} />
      {reviewLink && <ReviewPage apiBase={apiBase} link={reviewLink} />}

      <section className="panel">
        <h2>Submit a request</h2>
        <form onSubmit={submitRequest}>
          <textarea
            placeholder='e.g. "I need a cheap image resizing service under $0.05 with 99% uptime"'
            value={requestText}
            onChange={(e) => setRequestText(e.target.value)}
            rows={3}
          />
          <button type="submit" disabled={submitting || !requestText.trim() || backendStatus === "paused"}>
            {submitting ? "Submitting..." : "Submit request"}
          </button>
        </form>
        {submitError && <p className="error">Error: {submitError}</p>}
        {pipelineResult && (
          <div className="result">
            <p>
              <strong>Request ID:</strong> {pipelineResult.requestId} &nbsp;
              <strong>Status:</strong> {pipelineResult.status}
            </p>
            {pipelineResult.result?.chain && <ChainPanel result={pipelineResult.result} />}
            {pipelineResult.result?.chain && <p>{pipelineResult.result.explanation}</p>}
            {pipelineResult.result && !pipelineResult.result.chain && (
              <p>
                Chosen: <strong>{pipelineResult.result.chosen.service.name}</strong> (
                {pipelineResult.result.chosen.service.price}, {pipelineResult.result.chosen.service.uptime}% uptime)
                <br />
                {pipelineResult.result.explanation}
              </p>
            )}
            {pipelineResult.escalation && (
              <p className="escalated">Escalated to Human-in-the-Loop: {pipelineResult.escalation.explanation}</p>
            )}
            {pipelineResult.error && <p className="error">{pipelineResult.error}</p>}
            {isValid(session) && pipelineResult.requestId && (
              <PilotFeedback key={pipelineResult.requestId} apiBase={apiBase} session={session} requestId={pipelineResult.requestId} />
            )}
          </div>
        )}
      </section>

      <section className="panel">
        <h2>Look up a past request</h2>
        <form onSubmit={lookupPastRequest}>
          <input
            placeholder="requestId"
            value={lookupRequestId}
            onChange={(e) => setLookupRequestId(e.target.value)}
          />
          <button type="submit" disabled={traceLoading || !lookupRequestId.trim()}>
            Load trace
          </button>
        </form>
      </section>

      <section className="panel">
        <h2>Agent decision trace {activeRequestId && <span className="request-id">({activeRequestId})</span>}</h2>
        {traceLoading && <p>Loading...</p>}
        {traceError && <p className="error">Error: {traceError}</p>}
        {!traceLoading && !traceError && activeRequestId && <Trace requestId={activeRequestId} steps={traceSteps} />}
        {!activeRequestId && <p className="empty">Submit a request or look one up above to see its trace.</p>}
      </section>
    </div>
  );
}

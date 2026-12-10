# Pilot run-book (RT1)

Target: 15 or more participants, mostly not students, 300 or more requests, at least 90% judged right.

## For participants

Invite and guide page: <https://hikunokyojin.github.io/SAGE_Cloud_Project_2026/pilot.html> (source `apps/dashboard/public/pilot.html`). It explains how to sign in, what to ask, how to judge an answer, what is recorded and how to withdraw. After each answer, the dashboard asks "Was this the right answer?" (Yes / No, optional comment).

## Inviting people

1. Put the participants' email addresses in a text file, one per line (keep it out of git).
2. Create the accounts and the invitations:

   ```powershell
   node scripts/pilot-invite.mjs participants.txt
   ```

   This creates each account in the `sage-pilot-users` Cognito pool. AWS emails the person a temporary password (subject "Your SAGE pilot sign-in", valid 7 days); at first sign-in the dashboard asks them to choose their own, so no password passes through the operator. The script also writes a personal invitation per person (no password) to `pilot-invitations.local.txt` (git-ignored). Existing accounts are skipped, so it can be re-run with new names; `--resend` re-sends AWS's email to existing addresses whose temporary password expired.
3. Send each invitation from your own mailbox. AWS's default sender allows 50 emails a day, enough for the pilot.

Aim for about 20 participants so that 15 complete; 20 requests each gives about 400.

## Forgotten passwords

Participants reset their own: **Forgot password?** next to Sign in emails a code (Cognito ForgotPassword), then they enter the code and a new password. This works once they have chosen their own password; before that, re-send the invitation with `--resend`.

## Status (2026-12-11)

5 participants invited, 2 signed in; 22 answers judged, 22 judged right (100%). One participant has completed 21 requests. Recruitment of the remaining participants is on hold.

## Following progress

```powershell
node scripts/rt1-report.mjs --out evaluation/results/rt1-pilot.json
```

Prints participants, judged requests and the share judged right, and lists every "not right" answer with its comment and request id (the full trace: dashboard, "Look up a past request"). Each wrong answer should be checked and, if it is a SAGE fault, logged in `docs/LOOPHOLES.md`.

## How it is recorded

The dashboard posts the judgement to `POST /pilot/requests/:requestId/feedback`. API Gateway checks the participant's Cognito token; the Conductor stores a `PilotParticipant` record in the audit table (`agent_decisions`), with the participant as a one-way hash of the token's subject, never the email. Feedback without a pilot sign-in is refused (401).

## Withdrawal and deletion

To remove a participant: `aws cognito-idp admin-delete-user --region ap-south-1 --user-pool-id <PilotUserPoolId> --username <email>`. Their judgements carry only the hashed id; to drop them from the results as well, find the hash from one of their request ids and exclude it in the report.

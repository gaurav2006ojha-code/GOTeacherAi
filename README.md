# GoTeacherAI

GoTeacherAI is a live-learning web app. It accepts typed or tap-to-speak questions, asks an Azure AI Foundry agent for an adaptive 2-10 step lesson, presents board notes as the narration plays, and uses Amazon Polly for sequential narration. Students can pause the class, ask a contextual doubt, hear a short clarification, resume the same lesson step, and answer a spoken comprehension check for feedback.

## Project layout

- `web/` — static classroom UI, served by AWS Amplify Hosting
- `backend/` — AWS SAM API using Lambda, Azure AI Foundry, Secrets Manager, and Polly

The browser never receives cloud credentials. Lambda reads an Azure Entra service principal from AWS Secrets Manager, invokes the configured Foundry agent, and uses Polly for narration.

## Current status

The updated SAM template provisions a per-user DynamoDB table and authenticated routes for saving lesson notes, current step, doubts, and answer feedback. After deploying it, students can reopen a saved class, regenerate narration through Polly, and print or save the complete notes and conversation as a PDF from the browser. Audio and microphone recordings are not stored. The table uses on-demand billing and retains its data if the stack is deleted. Voice input is tap-to-speak and depends on browser SpeechRecognition support; the site does not listen for a background wake word. Available narration choices are Hindi, Hinglish, Indian English, and English; other languages need a configured Polly voice and backend mapping. Browsers may require a separate user click to start lesson audio.

The SAM template protects lesson and class-history routes with the configured Cognito user pool and includes basic API-wide throttling. Per-user usage limits are not configured. Deploy the updated template and add the Amplify callback/sign-out URLs to Cognito before connecting a public site.

## Backend checks

Requires Node.js 24 or later. From `backend/`:

```powershell
npm install
npm test
```

Deploying the SAM stack also requires the AWS CLI and AWS SAM CLI, an AWS account, and an Azure AI Foundry agent. Configure these values for Lambda:

- `AZURE_AI_FOUNDRY_PROJECT_ENDPOINT` — the HTTPS Foundry project endpoint
- `AZURE_AI_FOUNDRY_AGENT_NAME` — the Foundry agent name
- `AZURE_AI_FOUNDRY_SECRET_ARN` — a Secrets Manager secret containing JSON fields `tenantId`, `clientId`, and `clientSecret`

The Entra service principal must have the required Azure AI project access. Never put its client secret in frontend code, source control, or chat. The Lambda role needs `secretsmanager:GetSecretValue` for the identity secret and `polly:SynthesizeSpeech`.

After deployment, the `LessonApiUrl` stack output is the API base URL. Set it as `apiUrl` in `web/config.js` before hosting the frontend.

The web app uses Cognito hosted sign-in with authorization code + PKCE. The user pool ID, app client ID, and managed-login domain are public client configuration; no Cognito app-client secret belongs in the browser. The API request sends the Cognito ID token as a bearer token, so configure API Gateway's Cognito authorizer before exposing `/lesson`.

For local development, from `web/` run:

```powershell
npm ci
npm run dev
```

The local URL is `http://localhost:3000/`, matching the current Cognito callback and sign-out URLs. Add the Amplify domain to both URL lists before production hosting.

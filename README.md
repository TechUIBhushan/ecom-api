# ecom-api

Phase 2 implements 32 operations under `/api/v1` for authentication, the current user, addresses, sessions, users, roles and permissions. Store membership and catalog APIs follow in Phase 3.

## Local setup

Use Node.js 24, npm and Docker Compose. Start from a fresh checkout. The command below creates a local environment once. Keep the same keys across restarts so queued email and enrolled TOTP secrets remain readable.

```sh
npm ci
docker compose up -d
docker compose ps
node <<'JS'
const fs = require('node:fs')
const crypto = require('node:crypto')
const template = fs.readFileSync('.env.example', 'utf8')
const contents = template.replace(/^(JWT_SECRET|DATA_KEY)=$/gm,
  (_, key) => key + '=' + crypto.randomBytes(32).toString('hex'))
fs.writeFileSync('.env', contents, { flag: 'wx', mode: 0o600 })
JS
npm run build
npm start
```

Wait for MongoDB to report healthy before starting Node. Compose initializes a persistent single-member rs0 and binds development services to loopback. Node connects directly to the published member. In a second terminal run `npm run worker` for SMTP delivery. Open [Mailpit](http://localhost:8025) for local verification and reset tokens. The [Swagger UI](http://localhost:3000/docs/) and [OpenAPI document](http://localhost:3000/openapi.json) are generated from route registration and request validators. Stop Node processes with Ctrl+C and use `docker compose down` to stop dependencies.

To bootstrap an administrator, run these commands in Bash after building. Choose a fresh email and a password of 12–128 characters. Repeating the seed synchronizes permission definitions and preserves existing administrator credentials. The seed rejects an existing ordinary account.

```bash
read -r -p "Administrator email " ADMIN_EMAIL
read -rs -p "Administrator password " ADMIN_PASSWORD
ADMIN_EMAIL="$ADMIN_EMAIL" ADMIN_PASSWORD="$ADMIN_PASSWORD" npm run seed
unset ADMIN_PASSWORD ADMIN_EMAIL
```

## Authentication and authorization

1. POST `/api/v1/auth/register` with name, email and password. POST the emailed token and your registration password as JSON to `/api/v1/auth/verify-email`.
2. POST email and password to `/api/v1/auth/login`. Send the accessToken in the Authorization header as Bearer. When login returns 202, POST challengeToken and the six-digit authenticator code to `/api/v1/auth/2fa/verify` instead to obtain credentials.
3. Access JWTs last up to 15 minutes. Each session expires after 30 days. Send refreshToken to `/api/v1/auth/refresh-token` once and store its replacement. Serialize refresh calls per session. Reusing a consumed refresh credential revokes that session.
4. To enroll, POST password with bearer auth to `/api/v1/auth/2fa/enable`. Import the returned URI into an authenticator and POST code with bearer auth to the verification endpoint within ten minutes. Enrollment, removal and password changes require a fresh login afterward. Verification tokens last one day, reset tokens 30 minutes and login challenges five minutes.
5. Global permissions are loaded from current roles for each admin request. Only verified users can exercise them. Treat access.write as an administrative grant because it allows editing and assigning permissions. The protected Administrator role must retain a verified active member. Customers get self-service access without a global role.

List routes accept limit (1–100), sort (createdAt or -createdAt) and a signed cursor from meta.nextCursor. Keep the same filters when paging. Admin user lists support status and exact normalized email. Successful responses carry data and meta.requestId, except empty 204 responses. Errors carry error.code, error.message, error.fields and meta.requestId.

## Tests and layout

Run `npm test` with the Compose dependencies running. It compiles TypeScript and runs Jest with Supertest against a random local test database on the real replica set, Redis DB 14 and local SMTP. Tests drop their database on completion. The test mail is delivered to Mailpit.

* `src/platform` owns configuration, schema constraints, indexes, transaction boundaries, pagination, Redis limits and OpenAPI registration.
* `src/modules/auth` manages Argon2id passwords, JWTs, hashed one-time tokens, TOTP and encrypted email jobs. The worker leases one job at a time. Failed delivery retries up to eight attempts, after which the record stays available for investigation.
* `src/modules/users` scopes session and address queries by owner and soft-deletes profiles and addresses.
* `src/modules/access` manages permissions and roles. Role and permission links are bounded ObjectId arrays. Separate sessions, tokens, addresses and audit records grow independently. Expiry checks are immediate, with TTL indexes for eventual cleanup.

This Compose configuration runs development dependencies. The API and worker run on the host for this phase. Production SMTP, deployment packaging, the commerce modules and their integration tests belong to later phases.

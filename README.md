# Notification Service

The **GridX Notification Service** sends notifications to users of the P2P Energy Trading Platform.

It is responsible for:

- Consuming domain events from Kafka (trades, order updates, device status, grid rules)
- Choosing who to notify based on user preferences
- Storing notifications in the user's inbox
- Delivering notifications by in-app, email and mobile push
- Retries, rate limits and de-duplication
- The inbox API (list, unread count, mark as read)

## 1. Architecture

```text
   Matching Engine   IoT Ingestion   Auth Service
          │                │              │
          └────────────────┼──────────────┘
                           │ Kafka
                           ▼
              ┌─────────────────────────┐
              │  Notification Service   │
              │  Fastify / TypeScript   │
              └──┬─────────┬─────────┬──┘
                 │         │         │
            PostgreSQL   Redis    Email / Push / In-app
```

Other services publish events to Kafka. The Notification Service turns them into notifications, stores them in PostgreSQL and delivers them through the user's channels.

The full design is in the docs repository under `plans/notification/`.

## 2. Repository structure

```text
notification-service/
├── src/
│   ├── config/           # Environment config and validation
│   ├── consumer/         # Kafka consumer and event handlers
│   ├── delivery/         # Delivery worker and channels
│   ├── features/         # Business logic
│   ├── transport/        # HTTP and gRPC
│   ├── infrastructure/   # PostgreSQL, Redis, Kafka and provider clients
│   ├── observability/    # Logging, metrics and tracing
│   ├── app.ts
│   └── main.ts
├── tests/
├── scripts/
├── Dockerfile
├── docker-compose.yml
├── .env.example
└── package.json
```

## 3. Prerequisites

- Git
- Node.js **24 or newer**
- npm
- Docker Engine
- Docker Compose
- `gridx-workspace` setup (configure the gridx-workspace repo before running the project)

## 4. Clone and install

Make sure the gridx-workspace is set up with the latest changes from the main branch and all repos have been pulled locally. From `gridx-workspace`, run:

```bash
go-task setup
```

or

```bash
task setup
```

Install dependencies:

```bash
npm install
```

## 5. Configure the environment

Create your local environment file:

```bash
cp .env.example .env
```

Every variable is described in `.env.example`. The config is validated at startup, and the service will not start if a value is missing or invalid.

Check your config without starting the service:

```bash
npm run check-config
```

## 6. Running the project

In the `gridx-workspace` directory, start the entire project along with notification-service:

```bash
go-task up
```

or

```bash
task up
```

To rebuild only `notification-service` while it is running in Docker:

```bash
go-task build -- notification-service
```

or

```bash
task build -- notification-service
```

You can also run the service locally (make sure it is not also running as a Docker container):

```bash
npm run dev
```

or

```bash
npm run build
npm run start
```

Health and metrics:

```bash
curl localhost:3000/health/live    # process is running
curl localhost:3000/health/ready   # PostgreSQL, migrations and Kafka 
curl localhost:3000/metrics        # Prometheus metrics
```

## 7. Database migrations

The service uses PostgreSQL (`notification_data` schema, `notification_service_user`) and Redis. Migrations are managed with [goose](https://github.com/pressly/goose) and live in `src/infrastructure/database/migrations/`.

Install goose:

```bash
brew install goose
```

With `task up`, migrations run automatically (the `notification-migrate` container) before the service starts. When running the service locally, the `gridx-infra` containers must be running. Then:

```bash
npm run db:status                      # show applied and pending migrations
npm run db:up                          # apply all pending migrations
npm run db:down                        # roll back the latest migration
npm run db:create -- add_some_column   # create a new SQL migration
```

Every migration must have a `-- +goose Down` section. Do not edit a migration that is already merged, create a new one instead.

## 8. Development checks before opening a PR

Run everything CI runs:

```bash
npm run check
```

Or run each step:

```bash
npm run check-config
npm run typecheck
npm run lint
npm run format:check
npm test
npm run build
```

Integration tests start real PostgreSQL and Kafka containers (Docker must be running):

```bash
npm run test:integration
```

With OrbStack, point Testcontainers to its socket:

```bash
DOCKER_HOST=unix://$HOME/.orbstack/run/docker.sock \
TESTCONTAINERS_DOCKER_SOCKET_OVERRIDE=/var/run/docker.sock \
npm run test:integration
```

## 9. Formatting and linting

Automatically fix lint findings:

```bash
npm run lint:fix
```

Format the code:

```bash
npm run format
```

Check formatting without changing files:

```bash
npm run format:check
```

## 10. Email templates

Preview every email in the browser with sample data:

```bash
npm run email:preview   # http://localhost:3002
```

- The text of each email is the `email` field in `src/templates/types/`.
- The shared layout is in `src/templates/email/`.
- Each file in `emails/` is one page in the preview.

After a change you meant to make, update the snapshots and check the diff:

```bash
npx vitest run tests/unit/email-templates.test.ts -u
```

## 11. Unsubscribe link secret

Unsubscribe links in emails are signed with a secret, so nobody can unsubscribe someone else.
Every environment needs its own secret. Make one with:

```bash
openssl rand -base64 32
```

Put it in `.env`:

```bash
UNSUBSCRIBE_TOKEN_KEY_ID=dev-1
UNSUBSCRIBE_TOKEN_SECRETS=dev-1:<the secret>
```

To change the secret, add the new one with a new key ID and point `UNSUBSCRIBE_TOKEN_KEY_ID` at it:

```bash
UNSUBSCRIBE_TOKEN_KEY_ID=dev-2
UNSUBSCRIBE_TOKEN_SECRETS=dev-1:<old secret>,dev-2:<new secret>
```

Remove the old key 60 days later, when its links have expired. If a secret leaked, remove it at once:
its links stop working, and users can still change their email settings in the app.

## 12. Commit messages

Commit messages are checked by commitlint (Husky `commit-msg` hook). Use Conventional Commits:

```text
<type>(<optional scope>): <summary>
```

Allowed types: `feat`, `fix`, `doc`, `style`, `refactor`, `perf`, `test`, `chore`, `remove`.

```bash
git commit -m "feat(consumer): handle trade events"
```

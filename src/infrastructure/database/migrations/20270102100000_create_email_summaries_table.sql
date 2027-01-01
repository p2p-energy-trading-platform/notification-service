-- Emails held back by the per-user limit. At most one summary waits per user.

-- +goose Up
CREATE TABLE email_summaries (
    user_id          UUID PRIMARY KEY,
    delivery_id      UUID        NOT NULL REFERENCES notification_deliveries(id) ON DELETE CASCADE, -- the email job that sends it
    notification_ids UUID[]      NOT NULL,
    send_at          TIMESTAMPTZ NOT NULL, -- when the limit resets
    created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- +goose Down
DROP TABLE IF EXISTS email_summaries;

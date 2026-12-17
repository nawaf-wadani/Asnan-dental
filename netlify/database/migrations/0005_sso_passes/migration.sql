-- One-minute passes from the front desk app (team.asnandental.ca) that sign a
-- person in here without a second password. Each pass works once: its id is
-- kept until it would have expired anyway.
CREATE TABLE sso_used_passes (
  jti        text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
CREATE INDEX sso_used_passes_expires ON sso_used_passes (expires_at);

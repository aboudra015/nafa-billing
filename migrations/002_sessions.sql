-- Sessions du tableau de bord côté serveur (révocables à la déconnexion).
-- Seule l'empreinte SHA-256 du jeton est stockée.
CREATE TABLE sessions (
  id          text PRIMARY KEY,
  org_id      uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX sessions_org_idx ON sessions (org_id);
CREATE INDEX sessions_expiry_idx ON sessions (expires_at);

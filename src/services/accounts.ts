import type { Db } from '../db.js';
import { createHash } from 'node:crypto';
import { hashPassword, HttpError, token, verifyPassword } from '../util.js';

const MAX_PASSWORD = 128;
const SESSION_TTL_MS = 14 * 86_400_000;
const sha256 = (v: string) => createHash('sha256').update(v).digest('hex');

// Empreinte factice : le temps de réponse est le même que l'e-mail existe ou non (anti-énumération)
let dummyHash: Promise<string> | null = null;

export async function signup(db: Db, input: { name: string; email: string; password: string }) {
  if (input.password.length < 8) throw new HttpError(422, 'Le mot de passe doit faire au moins 8 caractères', 'weak_password');
  if (input.password.length > MAX_PASSWORD) throw new HttpError(422, `Le mot de passe ne doit pas dépasser ${MAX_PASSWORD} caractères`, 'weak_password');
  if (!input.name.trim() || input.name.length > 200) throw new HttpError(422, 'Nom d’entreprise invalide', 'validation_error');
  if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/.test(input.email.trim())) throw new HttpError(422, 'Adresse e-mail invalide', 'validation_error');
  const prefix =
    input.name
      .normalize('NFD')
      .replace(/[^A-Za-z]/g, '')
      .slice(0, 4)
      .toUpperCase() || 'NAFA';
  try {
    const { rows } = await db.query(
      `INSERT INTO organizations (name, email, password_hash, api_key, webhook_secret, invoice_prefix)
       VALUES ($1, lower($2), $3, $4, $5, $6) RETURNING *`,
      [input.name.trim(), input.email.trim(), await hashPassword(input.password), token('nafa_sk_', 24), token('whsec_', 24), prefix],
    );
    return rows[0];
  } catch (e: any) {
    if (e.code === '23505') throw new HttpError(409, 'Un compte existe déjà avec cet e-mail', 'email_taken');
    throw e;
  }
}

export async function login(db: Db, email: string, password: string) {
  if (password.length > MAX_PASSWORD || email.length > 320) return null;
  const { rows } = await db.query('SELECT * FROM organizations WHERE email = lower($1)', [email.trim()]);
  const org = rows[0];
  if (!org) {
    await verifyPassword(password, await (dummyHash ??= hashPassword('nafa-dummy-password')));
    return null;
  }
  if (!(await verifyPassword(password, org.password_hash))) return null;
  return org;
}

/** Ouvre une session de tableau de bord ; renvoie le jeton à placer dans le cookie. */
export async function createSession(db: Db, orgId: string): Promise<string> {
  const t = token('', 32);
  await db.query('DELETE FROM sessions WHERE expires_at < now()');
  await db.query('INSERT INTO sessions (id, org_id, expires_at) VALUES ($1,$2,$3)', [sha256(t), orgId, new Date(Date.now() + SESSION_TTL_MS)]);
  return t;
}

export async function orgBySession(db: Db, sessionToken: string) {
  const { rows } = await db.query(
    'SELECT o.* FROM sessions s JOIN organizations o ON o.id = s.org_id WHERE s.id = $1 AND s.expires_at > now()',
    [sha256(sessionToken)],
  );
  return rows[0] ?? null;
}

export async function destroySession(db: Db, sessionToken: string) {
  await db.query('DELETE FROM sessions WHERE id = $1', [sha256(sessionToken)]);
}

export async function orgByApiKey(db: Db, apiKey: string) {
  const { rows } = await db.query('SELECT * FROM organizations WHERE api_key = $1', [apiKey]);
  return rows[0] ?? null;
}

export async function rotateApiKey(db: Db, orgId: string) {
  const { rows } = await db.query('UPDATE organizations SET api_key=$2 WHERE id=$1 RETURNING api_key', [orgId, token('nafa_sk_', 24)]);
  return rows[0].api_key as string;
}

export function publicOrg(o: any) {
  return {
    id: o.id,
    name: o.name,
    email: o.email,
    webhook_url: o.webhook_url,
    invoice_prefix: o.invoice_prefix,
    net_payment_days: o.net_payment_days,
    created_at: o.created_at,
  };
}

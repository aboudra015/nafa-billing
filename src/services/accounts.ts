import type { Db } from '../db.js';
import { hashPassword, HttpError, token, verifyPassword } from '../util.js';

export async function signup(db: Db, input: { name: string; email: string; password: string }) {
  if (input.password.length < 8) throw new HttpError(422, 'Le mot de passe doit faire au moins 8 caractères', 'weak_password');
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
  const { rows } = await db.query('SELECT * FROM organizations WHERE email = lower($1)', [email.trim()]);
  const org = rows[0];
  if (!org || !(await verifyPassword(password, org.password_hash))) return null;
  return org;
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

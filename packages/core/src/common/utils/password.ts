import { createHmac } from 'crypto';
import bcrypt from 'bcryptjs';

const bcryptLib: any = (bcrypt as any)?.default || bcrypt;

const DEFAULT_COST = 12;

function cost(): number {
  const c = Number(process.env.BCRYPT_COST);
  return Number.isInteger(c) && c >= 4 && c <= 15 ? c : DEFAULT_COST;
}

function applyPepper(plain: string): string {
  const secret = process.env.PASSWORD_PEPPER;
  if (!secret) return plain;
  return createHmac('sha256', secret).update(plain).digest('hex');
}

export async function hashPassword(plain: string): Promise<string> {
  return bcryptLib.hash(applyPepper(plain), cost());
}

export async function verifyPassword(plain: string, hash: string): Promise<boolean> {
  if (!hash) return false;
  return bcryptLib.compare(applyPepper(plain), hash);
}

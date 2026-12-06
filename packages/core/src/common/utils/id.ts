import { randomBytes } from 'crypto';

export const ID_PREFIXES = {
  account: 'acct',
  identity: 'ident',
  tenant: 'tnt',
  membership: 'un',
  session: 'sess',
  role: 'role',
  rolePermission: 'rp',
  roleAssignment: 'ra',
  invitation: 'inv',
  complianceConfig: 'cmpl',
  loginAttempt: 'lat',
  sysErrorLog: 'serr',
  sudoSession: 'sudo',
  sudoRequest: 'sudoq',
  tenantMenuLayout: 'tml',
} as const;

export type IdEntity = keyof typeof ID_PREFIXES;
export type IdPrefix = (typeof ID_PREFIXES)[IdEntity];

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const RADIX = ALPHABET.length;
const SIZE = 21;
const REJECT_THRESHOLD = 248;

function randomBase62(size: number): string {
  let out = '';
  while (out.length < size) {
    const bytes = randomBytes(size);
    for (let i = 0; i < bytes.length && out.length < size; i++) {
      const b = bytes[i];
      if (b < REJECT_THRESHOLD) {
        out += ALPHABET[b % RADIX];
      }
    }
  }
  return out;
}

export function generateId(prefix: string): string {
  return `${prefix}_${randomBase62(SIZE)}`;
}

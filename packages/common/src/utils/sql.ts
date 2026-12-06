export function quoteIdent(ident: string): string {
  if (typeof ident !== 'string') {
    throw new TypeError(`Expected string for identifier, received ${typeof ident}`);
  }
  return `"${ident.replace(/"/g, '""')}"`;
}


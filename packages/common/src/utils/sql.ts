/**
 * PostgreSQL 标识符安全转义函数（防止 SQL 注入与包含连字符/大写/特殊字符的 Schema、表名解析失败）
 */
export function quoteIdent(ident: string): string {
  if (typeof ident !== 'string') {
    throw new TypeError(`Expected string for identifier, received ${typeof ident}`);
  }
  return `"${ident.replace(/"/g, '""')}"`;
}


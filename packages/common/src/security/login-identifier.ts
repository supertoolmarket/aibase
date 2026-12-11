/** Shared validation for newly created login identifiers. Existing accounts
 * retain their stored identity; login is still authenticated by password. */
export type LoginIdentifierType = 'phone' | 'email' | 'username';
export const LOGIN_USERNAME_REGEX = /^[a-zA-Z][a-zA-Z0-9_-]{2,31}$/;
export const LOGIN_USERNAME_FORMAT_MESSAGE = '用户名必须以英文字母开头，长度3-32位，仅支持字母、数字、下划线及中划线，严禁与手机号或邮箱冲突';
export type AllowedLoginIdentifiers = Record<LoginIdentifierType, boolean>;
export function validateLoginIdentifier(raw: unknown, allowed: AllowedLoginIdentifiers, expectedType?: LoginIdentifierType):
  {ok:true;type:LoginIdentifierType;value:string} | {ok:false;message:string} {
  if (typeof raw !== 'string' || !raw || raw.length > 254 || /[\x00-\x1f\x7f]/.test(raw)) return {ok:false,message:'登录标识为空、过长或包含非法字符'};
  const value = raw.trim();
  const type = expectedType ?? (value.includes('@') ? 'email' : /^\d+$/.test(value) ? 'phone' : 'username');
  if (!allowed[type]) return {ok:false,message:'当前未启用该登录方式'};
  if (type === 'username' && (raw !== value || !LOGIN_USERNAME_REGEX.test(value))) return {ok:false,message:LOGIN_USERNAME_FORMAT_MESSAGE};
  if (type === 'phone' && !/^\d{5,20}$/.test(value)) return {ok:false,message:'手机号格式不正确'};
  if (type === 'email' && !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9.-]*[a-zA-Z0-9])?\.[a-zA-Z]{2,}$/.test(value)) return {ok:false,message:'邮箱格式不正确'};
  return {ok:true,type,value:type === 'email' ? value.toLowerCase() : value};
}

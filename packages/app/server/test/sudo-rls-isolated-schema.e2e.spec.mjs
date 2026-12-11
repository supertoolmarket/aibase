// Real PostgreSQL regression, isolated namespace inside a rolled-back transaction.
// Never runs against production or the application's business database.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import fs from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {loadAppEnv} from '../../scripts/env.mjs';
const appDir=fileURLToPath(new URL('../../',import.meta.url));
const schemaSql=fs.readFileSync(path.resolve(appDir,'../core/database/schema.sql'),'utf8');
const migrate=fs.readFileSync(path.resolve(appDir,'../core/database/migrations/20261211-sudo-tenant-access.sql'),'utf8');
function extract(name){
 const a=schemaSql.indexOf('CREATE OR REPLACE FUNCTION '+name+'(');
 const b=schemaSql.indexOf('TO admin2_app_user;',a)+'TO admin2_app_user;'.length;
 assert.ok(a>=0&&b>a,name);return schemaSql.slice(a,b);
}
test('real PG RLS: approved memberless session sees only target tenant, expires/revokes without membership',async()=>{
 loadAppEnv(appDir);
 assert.ok(['127.0.0.1','localhost'].includes(process.env.DB_HOST||'127.0.0.1'),'local PostgreSQL only');
 const c=new pg.Client({host:'127.0.0.1',port:Number(process.env.DB_PORT||5432),database:'postgres',user:process.env.DB_ADMIN_USER,password:process.env.DB_ADMIN_PASSWORD,connectionTimeoutMillis:3000});
 const ns='sudo_fixture_'+randomBytes(6).toString('hex');
 const role='aibase_uat_single_app';
 await c.connect();
 try{
  const roleInfo=await c.query('select rolname,rolsuper,rolbypassrls from pg_roles where rolname=$1',[role]);
  assert.equal(roleInfo.rowCount,1,'isolated test app role required');
  assert.equal(roleInfo.rows[0].rolsuper,false);
  assert.equal(roleInfo.rows[0].rolbypassrls,false);
  await c.query('BEGIN');
  await c.query('CREATE SCHEMA '+ns);
  await c.query('SET LOCAL search_path TO '+ns+',pg_temp');
  await c.query(`
   CREATE TABLE admin_accounts(id text primary key,status text,is_platform_operator boolean,deleted_at timestamptz,password_reset_required boolean);
   CREATE TABLE admin_tenants(id text primary key,status text,is_system boolean,slug text);
   CREATE TABLE admin_memberships(id text primary key,tenant_id text,account_id text,status text);
   CREATE TABLE admin_sessions(id text primary key,account_id text,current_tenant_id text,current_member_id text,revoked_at timestamptz,expires_at timestamptz);
   CREATE TABLE admin_sudo_sessions(id text primary key,account_id text,tenant_id text,status text,expires_at timestamptz);
   CREATE TABLE admin_internal_context_keys(key_id text,secret text);
   CREATE TABLE admin_roles(id text primary key,tenant_id text);
   CREATE TABLE admin_role_permissions(id text primary key,tenant_id text);
   CREATE TABLE admin_role_assignments(id text primary key,tenant_id text);
   CREATE TABLE admin_invitations(id text primary key,tenant_id text);
   CREATE TABLE admin_tenant_menu_layouts(id text primary key,tenant_id text);
   CREATE FUNCTION fn_admin2_is_session_active(varchar) RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path=${ns},pg_temp AS $$ SELECT EXISTS (SELECT 1 FROM admin_sessions WHERE id=$1 AND revoked_at IS NULL AND expires_at>clock_timestamp()) $$;
   INSERT INTO admin_accounts VALUES ('op','active',true,null,false),('member','active',false,null,false),('other','active',false,null,false);
   INSERT INTO admin_tenants VALUES ('platform','active',true,'platform'),('a','active',false,'a'),('b','active',false,'b');
   INSERT INTO admin_memberships VALUES ('mp','platform','op','active'),('ma','a','member','active'),('mb','b','other','active');
   INSERT INTO admin_sessions VALUES ('visit','op','a',null,null,clock_timestamp()+interval '1 hour'),('native','member','a','ma',null,clock_timestamp()+interval '1 hour');
   INSERT INTO admin_sudo_sessions VALUES ('g','op','a','active',clock_timestamp()+interval '1 hour');
   INSERT INTO admin_internal_context_keys VALUES ('primary','fixture-only-secret');
   INSERT INTO admin_roles VALUES ('ra','a'),('rb','b');
   GRANT USAGE ON SCHEMA ${ns} TO ${role};
   GRANT SELECT,INSERT,UPDATE,DELETE ON admin_memberships,admin_roles TO ${role};
   ALTER TABLE admin_memberships ENABLE ROW LEVEL SECURITY;
   ALTER TABLE admin_roles ENABLE ROW LEVEL SECURITY;
   CREATE POLICY memberships_permissive_base ON admin_memberships FOR ALL USING (true);
   CREATE POLICY roles_permissive_base ON admin_roles FOR ALL USING (true);
  `);
  const localize=s=>s.replaceAll(/\bpublic\b/g,ns).replaceAll(/\badmin2_app_user\b/g,role);
  await c.query(localize(extract('fn_admin2_is_member_of_tenant')));
  await c.query(localize(migrate.replace(/^--[^\n]*\n/,'').replace(/^BEGIN;\s*/,'').replace(/\s*COMMIT;\s*$/,'')));
  async function context(account,tenant,session){
   const tid=(await c.query('select txid_current()::text as id')).rows[0].id;
   const signature=createHash('md5').update([tenant,account,session,tid,'fixture-only-secret'].join('::')).digest('hex');
   await c.query("select set_config('app.current_account_id',$1,true),set_config('app.current_tenant_id',$2,true),set_config('app.current_session_id',$3,true),set_config('app.tx_auth',$4,true)",[account,tenant,session,signature]);
   await c.query('SET LOCAL ROLE '+role);
  }
  async function roles(){return (await c.query('select id from admin_roles order by id')).rows.map(x=>x.id);}
  await context('op','a','visit');
  assert.deepEqual(await roles(),['ra']);
  assert.deepEqual((await c.query("select id from admin_memberships where tenant_id='a'")).rows,[{id:'ma'}]);
  assert.equal((await c.query("update admin_roles set id='ra2' where id='ra'")).rowCount,1);
  assert.equal((await c.query("update admin_roles set id='rb2' where id='rb'")).rowCount,0);
  await c.query('RESET ROLE');
  await context('op','b','visit');assert.deepEqual(await roles(),[]);
  await c.query('RESET ROLE');await context('member','a','native');assert.deepEqual(await roles(),['ra2']);
  await c.query('RESET ROLE');await c.query("update admin_sudo_sessions set expires_at=clock_timestamp()-interval '1 second' where id='g'");
  await context('op','a','visit');assert.deepEqual(await roles(),[]);assert.equal((await c.query('update admin_roles set id=id')).rowCount,0);
  await c.query('RESET ROLE');await c.query("update admin_sudo_sessions set expires_at=clock_timestamp()+interval '1 hour',status='closed' where id='g'");
  await context('op','a','visit');assert.deepEqual(await roles(),[]);
  await c.query('RESET ROLE');await c.query("update admin_sudo_sessions set status='active' where id='g'; update admin_accounts set is_platform_operator=false where id='op'");
  await context('op','a','visit');assert.deepEqual(await roles(),[]);
  await c.query('RESET ROLE');assert.equal((await c.query("select count(*)::int n from admin_memberships where account_id='op' and tenant_id='a'")).rows[0].n,0);
 }finally{await c.query('ROLLBACK').catch(()=>{});await c.end();}
});

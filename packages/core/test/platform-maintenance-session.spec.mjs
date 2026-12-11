import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {JwtStrategy} from '../dist/auth/jwt.strategy.js';
import {PermissionGuard} from '../dist/auth/permission.guard.js';
import {PermissionService} from '../dist/auth/permission.service.js';
import {TokenService} from '../dist/auth/token.service.js';

const accountId='fixture_op', target='fixture_biz', platform='fixture_platform', sid='fixture_session';
const session={accountId,currentTenantId:target,currentMemberId:null,expiresAt:new Date(Date.now()+600000),lastActiveAt:new Date(),revokedAt:null};
const payload={typ:'access',sub:accountId,tnt:target,un:null,sid,isPlatformOperator:true};
function jwtFixture({operator=true,platformActive=true,platformMember=true,sessionPatch={},active=true}={}){
 const rows=[
  [{settings:{}}],
  [{id:accountId,status:'active',isPlatformOperator:operator}],
  [{id:target,status:'active',slug:'business',isSystem:false}],
  [{id:platform,status:platformActive?'active':'disabled',slug:'platform',isSystem:true}],
  platformMember?[{id:'platform_member'}]:[],
 ];
 const db={select:()=>{const c={from:()=>c,where:()=>c,limit:async()=>rows.shift()??[]};return c;}};
 const jwt=new JwtStrategy({findById:async()=>({...session,...sessionPatch})},db,new PermissionService(db),{getActiveSession:async(a,t)=>active&&a===accountId&&t===target?{id:"grant1",expiresAt:new Date(Date.now()+60000).toISOString()}:null});
 return jwt;
}
test('JWT validates a memberless operator session without granting tenant membership or wildcard',async()=>{
 const user=await jwtFixture().validate(payload);
 assert.equal(user.platformMaintenance,true);
 assert.equal(user.membershipId,undefined);
 assert.equal(user.tenantIsSuperAdmin,false);
 assert.equal(user.isSuperAdmin,false);
 assert.equal(user.sudoActive,true);
 assert.ok(user.permissions.includes('sys:member:list'));
 assert.ok(!user.permissions.includes('*'));
});
test('memberless session fails after platform authority or membership is lost',async()=>{
 for(const options of [{operator:false},{platformActive:false},{platformMember:false},{sessionPatch:{revokedAt:new Date()}}]){
  await assert.rejects(()=>jwtFixture(options).validate(payload));
 }
});
test('JWT memberless and ordinary membership cannot be interchanged',async()=>{
 await assert.rejects(()=>jwtFixture({sessionPatch:{currentMemberId:'member'}}).validate(payload));
 await assert.rejects(()=>jwtFixture().validate({...payload,un:'member'}));
 await assert.rejects(()=>jwtFixture().validate({...payload,tnt:'other'}));
 const token=new TokenService().signAccessToken(accountId,target,null,sid,true);
 const decoded=JSON.parse(Buffer.from(token.split('.')[1],'base64url'));
 assert.equal(decoded.un,null);
});
function guardFixture(elevationRequired=false,active=false){
 const reflector={getAllAndOverride:(key,targets)=>key==='admin2:require_permissions'?targets[0]?.required:undefined};
 const db={select:()=>{const c={from:()=>c,where:()=>c,limit:async()=>[{isSystem:false,slug:'business'}]};return c;}};
 return new PermissionGuard(reflector,{getConfig:()=>({superAdmin:{elevationRequired}})},{getActiveSession:async()=>active?{id:'sudo'}:null},db);
}
const user={accountId,tenantId:target,sessionId:sid,isPlatformOperator:true,platformMaintenance:true,tokenType:'access',tenantPermissions:[],tenantIsSuperAdmin:false};
function context(path,method='GET',u=user,permissions=[]){
 const req={user:u,originalUrl:path,method};
 const handler=()=>{};
 handler.required=permissions.length?{permissions,mode:'any'}:undefined;
 return {getHandler:()=>handler,getClass:()=>class{},switchToHttp:()=>({getRequest:()=>req})};
}
test('unapproved memberless session has no management permissions even with basic policy',async()=>{
 const u=await jwtFixture({active:false}).validate(payload);
 assert.equal(u.sudoActive,false);
 assert.deepEqual(u.permissions,[]);
 await assert.rejects(()=>guardFixture(false,false).canActivate(context('/api/members','GET',u,['sys:member:list'])),e=>e.code==='SUDO_REQUIRED');
 assert.equal(await guardFixture(false,false).canActivate(context('/api/auth/me','GET',u)),true);
});
test('active Sudo allows tenant management reads and writes with break-glass context',async()=>{
 const guard=guardFixture(false,true);
 for(const [path,method,perms] of [
  ['/api/members','GET',['sys:member:list']],['/api/members','POST',['sys:member:create']],['/api/roles/r','PUT',['sys:role:update']],
  ['/api/org/departments','POST',['org:department:manage']],['/api/tenants/current/settings','PUT',['sys:tenant:manage']],
  ['/api/bpmn/models','POST',['bpmn:model:manage']],['/api/bpmn/process-instances/p/terminate','POST',['bpmn:process:monitor']]
 ]){
  const c=context(path,method,user,perms);assert.equal(await guard.canActivate(c),true,path);assert.equal(c.switchToHttp().getRequest().sudoSession.id,'sudo');
 }
});
test('active Sudo does not grant employee or platform permissions',async()=>{
 const guard=guardFixture(false,true);
 for(const [path,method,perms] of [
  ['/api/bpmn/my-todo','GET',['bpmn:task:todo']],['/api/bpmn/process-instances','POST',['bpmn:task:apply']],
  ['/api/bpmn/defs/launch','POST',['bpmn:model:manage']],['/api/bpmn/tasks/t/complete','POST',['bpmn:task:handle','bpmn:process:monitor']],
  ['/api/tenants/other/compliance','PUT',['sys:tenant:manage']],['/api/task-center/definitions','GET',['op:task-center:view']],
  ['/api/platform-settings','PUT',['sys:tenant:manage']],['/api/dict/platform/types','GET',['dict:platform:manage']],
  ['/api/unknown','POST',[]],
 ]){
  await assert.rejects(()=>guard.canActivate(context(path,method,user,perms)),e=>e.code==='FORBIDDEN',path);
 }
 await assert.rejects(()=>guard.canActivate(context('/api/members','GET',{...user,isPlatformOperator:false},['sys:member:list'])));
});
test('every request checks grant again and attaches it to the audit context',async()=>{
 let active=true;
 const sudo={getActiveSession:async(a,t)=>active&&a===accountId&&t===target?{id:'grant',reason:'fixture'}:null};
 const reflector={getAllAndOverride:key=>key==='admin2:require_permissions'?{permissions:['sys:member:list'],mode:'any'}:undefined};
 const guard=new PermissionGuard(reflector,undefined,sudo);
 const c=context('/api/members');assert.equal(await guard.canActivate(c),true);
 assert.equal(c.switchToHttp().getRequest().sudoSession.id,'grant');
 active=false;await assert.rejects(()=>guard.canActivate(context('/api/members')),e=>e.code==='SUDO_REQUIRED');
 active=true;await assert.rejects(()=>guard.canActivate(context('/api/members','GET',{...user,tenantId:'other'})),e=>e.code==='SUDO_REQUIRED');
});
test('expired grant cannot prevent leaving tenant or applying for a new target',async()=>{
 const guard=guardFixture(false,false);
 for(const [path,method] of [['/api/auth/switch-tenant','POST'],['/api/auth/sudo/targets/new/status','GET'],['/api/auth/sudo/targets/new/activate','POST']]) {
  assert.equal(await guard.canActivate(context(path,method)),true);
 }
});

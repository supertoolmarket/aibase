import './setup-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { InstanceOperatorGuard, PlatformOperatorGuard } from '@supertoolmarket/admin-core';
import { canOperateInstance } from '@supertoolmarket/admin-common';
import { filterMenuByPermissions, RouteGuard } from '@supertoolmarket/admin-ui';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { systemToolsDashboardExtension } from '../dist/index.js';

const identities = [
  ['multi platform', 'multiTenant', true, true, false, true],
  ['multi tenant admin', 'multiTenant', false, false, true, false],
  ['multi operator in business tenant', 'multiTenant', false, true, true, false],
  ['multi nonoperator in platform tenant', 'multiTenant', true, false, true, false],
  ['single administrator', 'singleTenant', false, false, true, true],
  ['single ordinary member with wildcard', 'singleTenant', false, false, false, false],
  ['single system tenant', 'singleTenant', true, true, true, false],
  ['single platform flag but no native role', 'singleTenant', false, true, false, false],
];
const nav = systemToolsDashboardExtension.navItems.find(n=>n.path==='/platform/task-center');
for (const [name, deploymentMode, isSystemTenant, isPlatformOperator, isTenantSuperAdmin, allowed] of identities) {
  test(name, async () => {
    const input={deploymentMode,isSystemTenant,isPlatformOperator,isTenantSuperAdmin,hasTenantContext:true};
    assert.equal(canOperateInstance(input),allowed);
    assert.equal(filterMenuByPermissions([nav],['*'],input).length,allowed?1:0);
    const user={accountId:'account',tokenType:'access',tenantId:'tenant',membershipId:'member',isPlatformOperator,tenantIsSuperAdmin:isTenantSuperAdmin,isSuperAdmin:true,permissions:['*']};
    const guard=new InstanceOperatorGuard({getInstanceMaintenanceScope:async()=>({deploymentMode,isSystemTenant})});
    const context={switchToHttp:()=>({getRequest:()=>({user})})};
    if(allowed) assert.equal(await guard.canActivate(context),true);
    else await assert.rejects(()=>guard.canActivate(context));
    const html=renderToStaticMarkup(React.createElement(RouteGuard,{instanceOperatorOnly:true,isInstanceOperator:canOperateInstance(input),permissions:['*']},React.createElement('div',null,'INSTANCE_OK')));
    assert.equal(html.includes('INSTANCE_OK'),allowed);
  });
}
test('account token, missing membership, password reset and invalid authoritative scope denied',async()=>{
  for(const patch of [{tokenType:'account'},{membershipId:undefined},{passwordResetRequired:true},{tenantId:undefined}]) {
    const user={accountId:'a',tokenType:'access',tenantId:'t',membershipId:'m',isPlatformOperator:true,...patch};
    const g=new InstanceOperatorGuard({getInstanceMaintenanceScope:async()=>({deploymentMode:'multiTenant',isSystemTenant:true})});
    await assert.rejects(()=>g.canActivate({switchToHttp:()=>({getRequest:()=>({user})})}));
  }
  const g=new InstanceOperatorGuard({getInstanceMaintenanceScope:async()=>null});
  await assert.rejects(()=>g.canActivate({switchToHttp:()=>({getRequest:()=>({user:{accountId:'a',tokenType:'access',tenantId:'t',membershipId:'m',tenantIsSuperAdmin:true}})})}));
});
test('old platform guard still denies single-tenant administrator',async()=>{
  await assert.rejects(()=>new PlatformOperatorGuard().canActivate({switchToHttp:()=>({getRequest:()=>({user:{isPlatformOperator:false,isSuperAdmin:true}})})}));
});

test('existing tenant access token loses instance authority after mode changes',async()=>{
  let deploymentMode='singleTenant';
  const auth={getInstanceMaintenanceScope:async tenantId=>({deploymentMode,isSystemTenant:tenantId==='platform'})};
  const guard=new InstanceOperatorGuard(auth);
  const oldUser={accountId:'old-admin',tenantId:'default',membershipId:'m1',tokenType:'access',tenantIsSuperAdmin:true,isPlatformOperator:false,permissions:['*']};
  const ctx=user=>({switchToHttp:()=>({getRequest:()=>({user})})});
  assert.equal(await guard.canActivate(ctx(oldUser)),true);
  deploymentMode='multiTenant';
  await assert.rejects(()=>guard.canActivate(ctx(oldUser)));
  assert.equal(await guard.canActivate(ctx({...oldUser,accountId:'new-platform',tenantId:'platform',membershipId:'m2',isPlatformOperator:true})),true);
  await assert.rejects(()=>guard.canActivate(ctx({...oldUser,isPlatformOperator:true})));
});
test('both instance tools have matching nav and route metadata',()=>{
  for(const path of ['/platform/task-center','/system/module-graph']){
    const nav=systemToolsDashboardExtension.navItems.find(n=>n.path===path);
    const route=systemToolsDashboardExtension.routes.find(n=>n.path===path);
    assert.equal(nav.instanceOperatorOnly,true);
    assert.equal(route.instanceOperatorOnly,true);
    assert.notEqual(nav.platformOnly,true);
    assert.notEqual(route.platformOnly,true);
  }
});

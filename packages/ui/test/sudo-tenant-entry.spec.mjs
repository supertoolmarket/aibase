import './setup-env.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {useAuthStore,apiClient} from '../dist/index.js';
import {TenantSudoDialog} from '../dist/pages/security/TenantSudoDialog.js';
import {ensureTenantSudo} from '../dist/stores/auth.store.js';
const pause=()=>new Promise(r=>setTimeout(r,20));
const platform={tenantId:'platform',slug:'platform',name:'平台'},tenant={tenantId:'company',slug:'company',name:'公司'};
test('Sudo entry dialog retains original scope on cancellation; approval verified before entry',async()=>{
 const old=useAuthStore.getState(),adapter=apiClient.defaults.adapter;
 const container=document.createElement('div');document.body.appendChild(container);const root=createRoot(container);
 let active=false,pending=false;const calls=[];
 apiClient.defaults.adapter=async c=>{
  calls.push(c.url);
  if(c.url.endsWith('/activate')){pending=true;assert.ok(JSON.parse(c.data).reason.length>=8);}
  return {status:200,data:{code:200,data:{active,pending:pending&&!active?{requestId:'req'}:null,approvalRequired:true}},config:c};
 };
 try {
  useAuthStore.setState({account:{id:'operator'},sessionId:'sess-fixture',isPlatformOperator:true,currentTenant:{id:'platform',slug:'platform',name:'平台'},tenants:[platform,tenant],authStage:'authenticated'});
  await act(async()=>{root.render(React.createElement(TenantSudoDialog));await pause();});
  let p;
  await act(async()=>{p=ensureTenantSudo('company');await pause();});
  assert.equal(useAuthStore.getState().currentTenant.id,'platform');
  assert.equal(useAuthStore.getState().sudoTarget.tenantId,'company');
  await act(async()=>{useAuthStore.getState().resolveSudoTarget(false);await pause()});
  assert.equal(await p,false);
  assert.equal(useAuthStore.getState().currentTenant.id,'platform');
  await act(async()=>{p=ensureTenantSudo('company');await pause()});
  const input=document.querySelector('#tenant-sudo-reason');
  assert.ok(input);
  const setter=Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype,'value').set;
  await act(async()=>{setter.call(input,'协助企业管理员修复组织架构配置');input.dispatchEvent(new window.Event('input',{bubbles:true}));await pause();});
  const submit=()=>[...document.querySelectorAll('[data-testid="tenant-sudo-dialog"] button')].find(x=>/申请授权并进入|检查审批结果/.test(x.textContent));
  await act(async()=>{submit().click();await pause()});
  assert.equal(pending,true);
  assert.equal(useAuthStore.getState().currentTenant.id,'platform');
  assert.ok(useAuthStore.getState().sudoTarget);
  active=true;
  await act(async()=>{submit().click();await pause()});
  assert.equal(await p,true);
  assert.equal(useAuthStore.getState().sudoTarget,null);
  assert.equal(await ensureTenantSudo('company'),true);
  assert.equal(calls.filter(x=>x.endsWith('/activate')).length,1);
 }finally{useAuthStore.getState().resolveSudoTarget(false);await act(async()=>root.unmount());container.remove();useAuthStore.setState(old);apiClient.defaults.adapter=adapter;}
});

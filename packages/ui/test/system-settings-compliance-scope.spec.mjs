import './setup-env.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {SystemSettingsPage,useAuthStore,apiClient} from '../dist/index.js';
const wait=()=>new Promise(r=>setTimeout(r,30));
test('single tenant settings has only tenant compliance and admin login configuration',async()=>{
 const old=useAuthStore.getState(),adapter=apiClient.defaults.adapter;
 const container=document.createElement('div');document.body.appendChild(container);
 const root=createRoot(container);const calls=[];
 apiClient.defaults.adapter=async c=>{
  calls.push(c.url);
  const data=c.url==='/platform-settings'?{loginMethods:{phone:true,email:true,username:true},allowRegister:false,storageSecurity:{downloadRateLimit:30}}:{tier:'basic',editable:true,settings:{mfaRequired:false,elevationRequired:false,auditEnabled:true,auditRetentionDays:365,accessTokenTtlMin:30,idleTimeoutMin:0,maxSessionsPerAccount:0}};
  return {status:200,data:{code:200,data,message:'ok'},config:c};
 };
 try{
  useAuthStore.setState({deploymentMode:'singleTenant',currentTenant:{id:'t1',name:'Tenant',slug:'default'},tenantIsSuperAdmin:true,passwordResetRequired:false});
  await act(async()=>{root.render(React.createElement(SystemSettingsPage));await wait()});
  assert.equal(calls.filter(x=>x==='/tenants/current/compliance').length,1);
  assert.equal(calls.filter(x=>x==='/tenants/compliance-default').length,0);
  assert.ok(container.querySelector('#sys-login-phone'));
  assert.equal(container.querySelector('#op-identifier').getAttribute('autocomplete'),'section-upgrade username');
  assert.equal(container.querySelector('#op-name').getAttribute('autocomplete'),'section-upgrade name');
  const password=container.querySelector('#op-password'), confirmation=container.querySelector('#op-password2');
  const toggle=container.querySelector('button[aria-controls="op-password"]'), confirmToggle=container.querySelector('button[aria-controls="op-password2"]');
  assert.equal(toggle.type,'button');assert.equal(confirmToggle.type,'button');
  assert.equal(password.type,'password');assert.equal(confirmation.type,'password');
  await act(async()=>toggle.click());assert.equal(password.type,'text');assert.equal(confirmation.type,'password');
  await act(async()=>confirmToggle.click());assert.equal(confirmation.type,'text');
  await act(async()=>toggle.click());assert.equal(password.type,'password');assert.equal(confirmation.type,'text');
  await act(async()=>confirmToggle.click());assert.equal(confirmation.type,'password');
  assert.equal(calls.filter(x=>x.includes('/upgrade')).length,0);
  await act(async()=>{useAuthStore.setState({tenantIsSuperAdmin:false});await wait()});
  assert.equal(container.querySelector('#sys-login-phone'),null);
  await act(async()=>{useAuthStore.setState({deploymentMode:'multiTenant',tenantIsSuperAdmin:true});await wait()});
  assert.equal(container.querySelector('#sys-login-phone'),null);
  assert.equal(calls.filter(x=>x==='/tenants/compliance-default').length,0);
 }finally{await act(async()=>root.unmount());container.remove();apiClient.defaults.adapter=adapter;useAuthStore.setState(old);}
});

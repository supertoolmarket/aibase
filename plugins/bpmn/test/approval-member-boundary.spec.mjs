import '../../../packages/ui/test/setup-env.mjs';
import 'reflect-metadata';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {useAuthStore,apiClient,i18n} from '@supertoolmarket/admin-ui';
import {bpmnDashboardExtension} from '../dist/client/bpmn.client.js';
import {HeaderTodoBadge} from '../dist/client/HeaderTodoBadge.js';
import {WorkbenchBpmnActionBar,WorkbenchBpmnDashboard} from '../dist/client/WorkbenchBpmnBlocks.js';

test('all personal approval routes display a common notice without mounting employee components or requesting data',async()=>{
 const old=useAuthStore.getState(),oldAdapter=apiClient.defaults.adapter,oldFetch=globalThis.fetch,oldLanguage=i18n.language;
 const container=document.createElement('div');document.body.appendChild(container);
 const root=createRoot(container);const calls=[];
 apiClient.defaults.adapter=async c=>{calls.push(c.url);return {status:200,data:{code:200,data:{}},config:c}};
 globalThis.fetch=async (...args)=>{calls.push(String(args[0]));return new Response('{}',{status:200})};
 try{
  await i18n.changeLanguage('zh');
  useAuthStore.setState({account:{id:'operator'},isPlatformOperator:true,currentTenant:{id:'tenant',slug:'default',name:'Company'},member:null,authStage:'authenticated'});
  for(const path of ['/bpm/todo','/bpm/launch','/bpm/my','/bpm/done','/bpm/cc','/bpm/handle','/approval/todo','/approval/launch','/approval/my','/approval/done','/approval/cc','/approval/handle']){
   const route=bpmnDashboardExtension.routes.find(r=>r.path===path);assert.ok(route,path);
   await act(async()=>{root.render(React.createElement(route.component));await Promise.resolve()});
   assert.ok(container.querySelector('[data-testid="approval-member-notice"]'),path);
   assert.ok(container.textContent.includes('当前为平台运维身份'),path);
   assert.ok(!container.querySelector('*[engine-url]'),path);
  }
  await act(async()=>root.render(React.createElement(React.Fragment,null,React.createElement(HeaderTodoBadge,{}),React.createElement(WorkbenchBpmnActionBar),React.createElement(WorkbenchBpmnDashboard))));
  assert.ok(container.querySelector('[data-testid="approval-member-notice"]'));
  assert.equal(container.querySelector('[data-testid="workbench-launch-btn"]'),null);
  assert.deepEqual(calls,[]);
 }finally{await act(async()=>root.unmount());container.remove();useAuthStore.setState(old);apiClient.defaults.adapter=oldAdapter;globalThis.fetch=oldFetch;await i18n.changeLanguage(oldLanguage)}
});

import './setup-env.mjs';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import React,{act} from 'react';
import {createRoot} from 'react-dom/client';
import {SetupPage,apiClient} from '../dist/index.js';
const info={host:'127.0.0.1',port:'5432',database:'isolated_fixture',username:'fixture_admin',hasSavedCredentials:true};
const wait=()=>new Promise(r=>setTimeout(r,20));
test('manual wizard initializes only on step one; final step only submits setup',async()=>{
  const container=document.createElement('div');document.body.appendChild(container);
  const root=createRoot(container);const oldAdapter=apiClient.defaults.adapter;
  let ready=false;let complete=false;const requests=[];
  globalThis.sessionStorage=window.sessionStorage;
  sessionStorage.clear();
  apiClient.defaults.adapter=async c=>{
    requests.push(c.url);
    let data={};
    if(c.url==='/setup/db-status')data={connected:ready,tablesCreated:ready,runtimeReady:ready,info};
    else if(c.url==='/setup/init-db'){assert.equal(JSON.parse(c.data).database,info.database);ready=true;data={ok:true,envWritten:true};}
    else if(c.url==='/setup'){data={ok:true};}
    return {status:200,data:{code:200,data,message:'ok'},config:c};
  };
  const click=async id=>{const el=container.querySelector('[data-testid="'+id+'"]');assert.ok(el,id);await act(async()=>{el.click();await wait()});};
  try{
    await act(async()=>{root.render(React.createElement(SetupPage,{onCompleted:()=>{complete=true;}}));await wait()});
    await click('setup-manual-mode-btn');
    assert.equal(container.querySelector('[data-testid="setup-next-btn"]'),null);
    await click('setup-init-db-btn');
    assert.equal(requests.filter(x=>x==='/setup/init-db').length,1);
    await click('setup-next-btn');await click('setup-next-btn');
    const inputs=container.querySelectorAll('input');
    assert.ok(inputs.length>=4);
    assert.equal(container.querySelector('#setup-admin-id').getAttribute('autocomplete'),'section-setup username');
    assert.equal(container.querySelector('#setup-admin-name').getAttribute('autocomplete'),'section-setup name');
    assert.notEqual(container.querySelector('#setup-admin-id').name,container.querySelector('#setup-admin-name').name);
    assert.equal(container.querySelector('#setup-admin-pwd').getAttribute('autocomplete'),'section-setup new-password');
    const setter=Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set;
    await act(async()=>{for(const [i,val] of ['fixtureadmin','Fixture Admin','Password123','Password123'].entries()){setter.call(inputs[i],val);inputs[i].dispatchEvent(new window.Event('input',{bubbles:true}));inputs[i].dispatchEvent(new window.Event('change',{bubbles:true}));}await wait()});
    await click('setup-next-btn');
    const before=requests.length;
    await click('setup-finish-btn');
    assert.equal(complete,true);
    assert.deepEqual(requests.slice(before),['/setup']);
    assert.equal(requests.filter(x=>x==='/setup/init-db').length,1);
  }finally{await act(async()=>root.unmount());container.remove();apiClient.defaults.adapter=oldAdapter;sessionStorage.clear();}
});

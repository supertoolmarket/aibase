import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {loadAppEnv} from '../../scripts/env.mjs';
test('explicit instance DB_NAME cannot inherit another database URL',()=>{
  const before={...process.env};const dir=fs.mkdtempSync(path.join(os.tmpdir(),'env-isolation-'));
  try{
    fs.writeFileSync(path.join(dir,'.env'),'DB_NAME=base_db\nDB_HOST=127.0.0.1\nDB_PORT=5432\nDB_ADMIN_USER=test_owner\nDATABASE_URL=postgresql://test_owner:fixture@127.0.0.1:5432/base_db\n');
    for(const k of ['DB_NAME','DB_HOST','DB_PORT','DB_ADMIN_USER','DATABASE_URL','ADMIN_ENV_FILE_PATH'])delete process.env[k];
    process.env.DB_NAME='isolated_db';
    loadAppEnv(dir);
    assert.equal(process.env.DB_NAME,'isolated_db');
    assert.equal(process.env.DATABASE_URL,undefined);
  }finally{
    for(const k of Object.keys(process.env))if(!(k in before))delete process.env[k];
    Object.assign(process.env,before);fs.rmSync(dir,{recursive:true,force:true});
  }
});

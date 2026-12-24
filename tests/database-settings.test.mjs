import test from 'node:test';
import assert from 'node:assert/strict';
import { SQLiteD1 } from './helpers/sqlite-d1.mjs';
import { databaseSettings } from '../server/database-settings.mjs';
import { onRequest } from '../functions/api/[[path]].js';

const secret='synthetic-existing-database-key-for-test';
test('historical D1 signing key is preserved and independently derives teacher key',async()=>{
  const DB=new SQLiteD1();
  try{
    await DB.exec('CREATE TABLE na_settings(id INTEGER PRIMARY KEY, secret TEXT NOT NULL); CREATE TABLE historical_data(id INTEGER); INSERT INTO historical_data VALUES(1)');
    await DB.prepare('INSERT INTO na_settings VALUES(1,?)').bind(secret).run();
    const before=DB.persistedRows();
    const a=await databaseSettings({DB,CLASSROOM_SECRET:'ignore-this'});
    const b=await databaseSettings({DB,TEACHER_SESSION_SECRET:'ignore-this-too'});
    assert.equal(a.CLASSROOM_SECRET,secret);assert.notEqual(a.TEACHER_SESSION_SECRET,secret);
    assert.deepEqual(a,b);assert.deepEqual(DB.persistedRows(),before);
  }finally{DB.close();}
});
test('new or partially configured database fails closed by default; only explicit empty setup allowed',async()=>{
  const DB=new SQLiteD1();
  try{
    await assert.rejects(databaseSettings({DB}));
    assert.deepEqual(DB.persistedRows(),{});
    const a=await databaseSettings({DB,ALLOW_EMPTY_DB_INIT:'true'});
    assert.match(a.CLASSROOM_SECRET,/^[a-f0-9]{64}$/i);
    assert.equal((await DB.prepare('SELECT COUNT(*) AS n FROM recess_records').first()).n,0);
  }finally{DB.close();}
  const occupied=new SQLiteD1();
  try{
    await occupied.exec('CREATE TABLE historical_data(id INTEGER); INSERT INTO historical_data VALUES(1)');
    const before=occupied.persistedRows();
    await assert.rejects(databaseSettings({DB:occupied,ALLOW_EMPTY_DB_INIT:'true'}));
    assert.deepEqual(occupied.persistedRows(),before);
    assert.equal((await onRequest({request:new Request('https://game.example/api/me'),env:{DB:occupied}})).status,503);
  }finally{occupied.close();}
});

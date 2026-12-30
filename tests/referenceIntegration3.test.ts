import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ReferenceMediaHost } from '../server/referenceMediaHost';
import { referenceHistoryItem } from '../electron/services/referenceHistoryView';
import type { DBHistoryRecord } from '../electron/db/sqliteService';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

test('临时读取限时且可分范围撤回，不向其他请求暴露素材',async () => {
 let clock=1; const h=new ReferenceMediaHost('https://media.example.com',()=>clock);
 const http=createServer((req,res)=>{if(!h.serve(req,res)){res.writeHead(404);res.end();}});
 await new Promise<void>(r=>http.listen(0,'127.0.0.1',r)); const root='http://127.0.0.1:'+(http.address() as AddressInfo).port;
 try { const put=(scope:'portrait'|'voice')=>root+new URL(h.put('sample',scope,scope==='voice'?'data:audio/wav;base64,UklGRg==':'data:image/png;base64,iVBORw0KGgo=')).pathname;
 const img=put('portrait'),wav=put('voice'); assert.equal((await fetch(img)).status,200); h.revoke('sample','portrait');assert.equal((await fetch(img)).status,404);assert.equal((await fetch(wav)).status,200);clock+=31*60000;assert.equal((await fetch(wav)).status,404);
 }finally {h.close();http.closeAllConnections();await new Promise<void>(r=>http.close(()=>r()));}
});
test('轮次快照的台词不混入动作或原稿',()=>{const raw='【镜头1 | 0-2秒】'+String.fromCharCode(10)+'人员动作分工：微笑'+String.fromCharCode(10)+'声音内容：口播：你好'; const r=referenceHistoryItem({id:'r',title:'示例',rawGeneratedScript:'原稿',parsedStructure:{shots:[]},refinementHistory:[{id:'v',round:1,timestamp:'',instruction:'',scriptSnapshot:raw}]} as DBHistoryRecord);assert.equal(r.snapshots[0].parsedStructure.shots[0].audioContent,'口播：你好');assert.equal(r.rawGeneratedScript,'原稿');});

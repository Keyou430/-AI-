// 隔离验收：真实React/桌面桥/FFmpeg；供应商为内存桩，阻断全部外网。
const {app,BrowserWindow,ipcMain,session}=require('electron');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process'),{randomUUID,createHash}=require('node:crypto');
const root=path.resolve(__dirname,'..');
const evidence=path.join(root,'.build-cache','single-pass-'+require('../package.json').version,'ui-smoke',randomUUID());
const data=path.join(evidence,'data'),owner='single-video-offline-smoke';
fs.mkdirSync(evidence,{recursive:true});app.setPath('userData',data);app.disableHardwareAcceleration();
const ffmpeg=path.join(root,'resources','reference-media','win32-x64','ffmpeg.exe');
process.env.REFERENCE_MEDIA_FFMPEG_PATH=ffmpeg;
process.env.REFERENCE_MEDIA_FFPROBE_PATH=path.join(path.dirname(ffmpeg),'ffprobe.exe');
const calls=[],actions=[],external=[],errors=[];let win,bridge,rawReady=false,completed=false,invalidEndpoint=false;
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const sampleVideo=path.join(evidence,'native-fixture.mp4'),sampleAudio=path.join(evidence,'voice.wav');
const write=(file,text)=>{fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,text,'utf8');};
const runFfmpeg=args=>{const r=spawnSync(ffmpeg,['-nostdin','-loglevel','error',...args],{windowsHide:true,encoding:'utf8'});assert.equal(r.status,0,r.stderr);};
async function buildHarness(){
 const harness=path.join(evidence,'harness'),dist=path.join(evidence,'dist');
 const rel=file=>path.relative(harness,file).split(path.sep).join('/');
 write(path.join(harness,'index.html'),`<!doctype html><html><head><meta charset=UTF-8><title>整片离线验收</title></head><body><div id=root></div><script type=module src=./entry.tsx></script></body></html>`);
 write(path.join(harness,'entry.tsx'),`import React from 'react';import {createRoot} from 'react-dom/client';import {ReferenceVideoView} from '${rel(path.join(root,'src/views/ReferenceVideoView.tsx'))}';import '${rel(path.join(root,'src/index.css'))}';createRoot(document.getElementById('root')).render(<div className={'flex h-screen'}><ReferenceVideoView/></div>);`);
 const {build}=await import('vite');await build({root:harness,configFile:path.join(root,'vite.config.ts'),base:'./',resolve:{alias:{react:path.dirname(require.resolve('react/package.json')),'react-dom':path.dirname(require.resolve('react-dom/package.json'))}},css:{postcss:root},build:{outDir:dist,emptyOutDir:true,sourcemap:false}});return path.join(dist,'index.html');
}
async function installBridge(){
 const {createReferenceDesktopBridge}=require(path.join(root,'dist-electron/services/referenceDesktopBridge.js'));
 bridge=createReferenceDesktopBridge({root:path.join(data,'business'),listHistory:async()=>[{id:'fixture-script',title:'单次整片离线验收'}],getHistory:async(_owner,id)=>id==='unselected-history'?{id,title:'未选择的历史脚本',parsedStructure:{shots:[{audioContent:'我真的想不明白！你们想明白了吗？'}]}}:({id:'fixture-script',parsedStructure:{shots:[{shotNumber:1,title:'开场',scene:'同一人物从远景推近',audioContent:'第一句完整台词。'},{shotNumber:2,title:'展示',scene:'同一人物转向设备',audioContent:'第二句完整台词。'}]}}),
  exportVideo:async()=>{throw Error('禁止拼接或覆盖音轨');},chooseExport:async()=>path.join(evidence,'saved-native.mp4'),
  cloud:async(_owner,r)=>{calls.push({op:r.op,requestId:r.requestId,nativeAudio:r.nativeAudio,durationSec:r.durationSec});switch(r.op){
   case 'capabilities':return {singleVideoWorkflowVersion:1,singleVideoReady:!invalidEndpoint,...(invalidEndpoint?{singleVideoError:{code:'INVALID_HAPPYWAN_ENDPOINT',message:'HappyWan本地地址校验未通过（隔离样例）；本次未提交生成'}}:{}),completeWorkflowVersion:1,videoProtocol:'dashscope-happywan',providers:{wan:true,cosyvoice:false},mediaHost:true,models:{video:'offline-fixture-only'},profileIds:{video:'frozen-video'},referenceVideoSupported:true};
   case 'consent.get':return {portrait:{granted:true},voice:{granted:true}};case 'consent.set':return {consent:{granted:r.granted===true}};case 'workflow.check':return {ready:true};
   case 'frame.register':return {assetId:'reference-frame'};case 'asset.register':return {assetId:'reference-audio'};
   case 'shot.submit':assert.ok(r.prompt.includes('语速较快'));assert.ok(r.prompt.includes('不朗读、不作为字幕'));assert.equal('speed' in r,false);assert.equal('speech_rate' in r,false);assert.equal(r.nativeAudio,true);assert.ok(Number.isInteger(r.durationSec)&&r.durationSec>15&&r.durationSec<=45);assert.ok(r.prompt.includes('视频总时长：'+r.durationSec+'秒'));assert.ok(r.prompt.includes('不采用样音时长'));assert.equal(r.aspectRatio,'9:16');assert.ok(r.prompt.includes('第一句改为人工编辑的开场。'));assert.equal(r.prompt.includes('第一句完整台词。'),false);assert.equal(r.prompt.includes('同一人物转向设备'),false);assert.equal(r.prompt.includes('同一人物从远景推近'),false);assert.equal(r.prompt.includes('提示词分镜：'),false);assert.ok(r.prompt.includes('第二句为编辑后的知识库卖点。'));assert.equal(r.prompt.includes('第二句完整台词。'),false);assert.ok(r.prompt.includes('字幕：'+JSON.stringify('第一句改为人工编辑的开场。')));assert.ok(r.prompt.includes('黄色加粗'));assert.ok(r.prompt.includes(JSON.stringify(['第一句','十五秒'])));return {shotId:'single-provider-video'};
   case 'shot.poll':return {status:'succeeded',assetId:'raw-video'};case 'asset.get':return {content:'data:video/mp4;base64,'+fs.readFileSync(sampleVideo).toString('base64')};default:throw Error('unexpected '+r.op);}}});
 const ok=async r=>{const response=await bridge.run(owner,r);assert.equal(response.success,true,response.error);return response.data;};
 await ok({op:'consent',kind:'likeness',granted:true});await ok({op:'consent',kind:'voice',granted:true});
 await ok({op:'assets.import',role:'portrait',files:[{name:'离线本人参考.png',type:'image/png',data:png}]});
 await ok({op:'assets.record',mimeType:'audio/wav',data:fs.readFileSync(sampleAudio).toString('base64')});
 await ok({op:'project.create',source:'history',scriptId:'unselected-history',title:'未选择的历史脚本'});
 const businessRoot=path.join(data,'business');const ownerDirectory=fs.readdirSync(businessRoot,{withFileTypes:true}).find(e=>e.isDirectory());const stateFile=path.join(businessRoot,ownerDirectory.name,'reference-video.json');const legacyVoice=JSON.parse(fs.readFileSync(stateFile,'utf8'));legacyVoice.voiceId='historical-profile-missing';legacyVoice.voiceStatus='pending';write(stateFile,JSON.stringify(legacyVoice));
 ipcMain.handle('single-smoke:action',async(_event,r)=>{actions.push(r.op);const response=await bridge.run(owner,r);if(r.op==='project.start'&&response.success){setTimeout(async()=>{try{for(let i=0;i<12;i++){const next=await ok({op:'project.advance',projectId:response.data.project.id});if(next.project.task.rawVideoReady){rawReady=true;await ok({op:'project.pause',projectId:response.data.project.id});return;}}throw Error('未下载原视频');}catch(e){errors.push(String(e.stack||e));}},100);}return response;});
 ipcMain.handle('single-smoke:editor-screenshot',async()=>{
  const layouts=[];for(const [name,width,height]of [['desktop',1440,1000],['mobile',430,900]]){
   win.setContentSize(width,height);await win.webContents.executeJavaScript("document.querySelector('[aria-label=数字人完整台词]').scrollIntoView({block:'center'})");
   // 隐藏窗口第一次截图可能取到旧合成帧，先唤起绘制再采集当前编辑页。
   await win.webContents.capturePage();await new Promise(resolve=>setTimeout(resolve,250));
   const layout=await win.webContents.executeJavaScript("({width:innerWidth,bodyWidth:document.body.scrollWidth,editorRight:document.querySelector('[aria-label=数字人完整台词]').getBoundingClientRect().right,draft:document.querySelector('[aria-label=数字人完整台词]').value})");
   assert.ok(layout.bodyWidth<=layout.width+1,'台词编辑页横向溢出');assert.ok(layout.editorRight<=layout.width+1,'台词编辑框超出视口');
   const image=path.join(evidence,'dialogue-editor-'+name+'.png');fs.writeFileSync(image,(await win.webContents.capturePage()).toPNG());layouts.push({...layout,image});
  }win.setContentSize(1440,1000);return layouts;
 });
 const preload=path.join(evidence,'preload.cjs');write(preload,`const {contextBridge,ipcRenderer}=require('electron');contextBridge.exposeInMainWorld('electronAPI',{referenceVideo:r=>ipcRenderer.invoke('single-smoke:action',r),reportRuntimeError:async()=>({success:true})});contextBridge.exposeInMainWorld('referenceSmoke',{captureEditor:()=>ipcRenderer.invoke('single-smoke:editor-screenshot')});`);return preload;
}
async function pageFlow(){
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));const assert=(v,m)=>{if(!v)throw Error(m);};
 const find=text=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===text);
 const wait=async(check,label)=>{const end=Date.now()+25000;while(Date.now()<end){if(check())return;await sleep(50);}throw Error('等待失败：'+label+' / '+document.body.innerText.slice(-1200));};
 await wait(()=>find('下一步：选择或粘贴脚本')&&!find('下一步：选择或粘贴脚本').disabled&&document.body.innerText.includes('模型配置完整'),'初始素材加载完成');
 assert(!find('登记音色')&&!find('生成音色试听'),'原生模式误导至TTS收费');
 find('下一步：选择或粘贴脚本').click();await wait(()=>document.querySelector('#history-script')&&find('加载历史脚本')&&!find('加载历史脚本').disabled,'等待空白脚本选择');
 assert(document.querySelector('#history-script').value===''&&!document.querySelector('[aria-label=数字人完整台词]')&&!find('一键生成完整视频'),'未选择历史脚本时不得默认恢复旧台词或允许生成');
 assert(!document.body.innerText.includes('我真的想不明白！你们想明白了吗？'),'未选择时回填了旧台词');
 find('刷新').click();await sleep(120);await wait(()=>!find('刷新').disabled,'刷新空白选择');assert(!document.querySelector('[aria-label=数字人完整台词]'),'刷新回填了未选择的旧台词');
 find('加载历史脚本').click();await wait(()=>document.querySelector('#history-script option[value=fixture-script]'),'加载可选历史');
 const historySelect=document.querySelector('#history-script');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(historySelect,'fixture-script');historySelect.dispatchEvent(new Event('change',{bubbles:true}));
 await wait(()=>find('保存口播项目')&&!find('保存口播项目').disabled,'选择后允许保存');assert(!document.querySelector('[aria-label=数字人完整台词]'),'仅切换下拉框不得冒用旧项目');
 find('保存口播项目').click();await wait(()=>find('一键生成完整视频')&&!find('一键生成完整视频').disabled,'显式保存脚本后可制作');
 assert(!find('提交本镜')&&!document.body.innerText.includes('高级逐镜模式'),'存在逐镜入口');
 assert(!document.querySelector('input[name=title]')&&!document.querySelector('textarea[name=scene]'),'仍有不生效的分镜输入');assert(document.body.innerText.includes('仅提取最终脚本台词'),'缺少只传台词说明');
 const dialogue=document.querySelector('[aria-label=数字人完整台词]');assert(dialogue&&!dialogue.readOnly&&dialogue.getBoundingClientRect().height>100,'完整台词编辑器应直接可见且可编辑');assert(!dialogue.closest('details'),'编辑器不应折叠隐藏');
 assert(dialogue.value.includes('第一句完整台词。')&&dialogue.value.includes('第二句完整台词。'),'编辑器未加载原始台词');
 const rate=document.querySelector('[aria-label=口播语速]');assert(rate&&rate.value==='normal'&&!rate.disabled,'新项目应默认标准语速');assert(Array.from(rate.options).map(o=>o.text).join('、')==='较慢、标准、较快','语速必须明确三档');
 Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(rate,'slow');rate.dispatchEvent(new Event('change',{bubbles:true}));await sleep(80);
 const edited=['第一句改为人工编辑的开场。','第二句为编辑后的知识库卖点。','本次只参考样音的音色，视频时长按照完整台词和选择的语速计算，不为塞进十五秒加快或漏掉正文。'].join(String.fromCharCode(10));
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(dialogue,edited);dialogue.dispatchEvent(new Event('input',{bubbles:true}));
 await wait(()=>find('保存台词')&&!find('保存台词').disabled&&find('一键生成完整视频').disabled,'未保存台词阻止生成');
 find('任务与导出').click();await sleep(80);find('完整台词').click();await sleep(80);assert(document.querySelector('[aria-label=数字人完整台词]').value===edited,'切换页签丢失草稿');assert(document.querySelector('[aria-label=口播语速]').value==='slow','切换页签丢失语速选择');
 const editorLayouts=await window.referenceSmoke.captureEditor();find('保存台词').click();await wait(()=>document.body.innerText.includes('完整台词已保存')&&!find('一键生成完整视频').disabled,'台词保存成功才允许生成');
 const savedState=await window.electronAPI.referenceVideo({op:'state',mode:'single-pass'});assert(savedState.success&&savedState.data.project.dialogueText===edited,'新台词未持久化');
 const selectedRate=document.querySelector('[aria-label=口播语速]');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(selectedRate,'fast');selectedRate.dispatchEvent(new Event('change',{bubbles:true}));await sleep(80);
 const duration=document.querySelector('[aria-label=整片时长]');assert(duration&&duration.value==='-1'&&duration.options[0].text==='按台词估算'&&!document.body.innerText.includes('不跟随样音'),'默认应按台词估算，不让模型猜时长');
 assert(document.querySelector('[aria-label=台词时长预估]').innerText.includes('仅估算'),'预估不能冒充实测');
 Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(duration,'15');duration.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>document.body.innerText.includes('手动时长不足')&&find('一键生成完整视频').disabled,'不足的手动时长在收费前拦截');
 Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(duration,'-1');duration.dispatchEvent(new Event('change',{bubbles:true}));await wait(()=>!find('一键生成完整视频').disabled,'恢复按台词估算');
 const keywords=document.querySelector('[aria-label=原生字幕重点词]');assert(keywords,'缺少原生字幕重点词输入');
 Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(keywords,'第一句');keywords.dispatchEvent(new Event('input',{bubbles:true}));await sleep(80);
 let confirmation='';window.confirm=message=>{confirmation=message;return true;};find('一键生成完整视频').click();
 await wait(()=>find('保存已生成视频')&&!find('保存已生成视频').disabled,'后处理前独立保存');
 assert(confirmation.includes('仅提交1次视频请求'),'授权仍为多次调用');assert(confirmation.includes('口播语速：较快'),'授权确认未显示本次语速');const durationMatch=confirmation.match(/按台词估算 ([0-9]+)秒/);assert(durationMatch&&Number(durationMatch[1])>15,'确认框没有台词所需明确时长');const confirmedDurationSec=Number(durationMatch[1]);assert(document.body.innerText.includes('本次请求时长：'+confirmedDurationSec+'秒'),'任务页未显示冻结时长');assert(document.body.innerText.includes('本次口播语速：较快'),'任务未展示冻结语速');
 await wait(()=>document.querySelector('video[aria-label=完整成片预览]'),'原视频自动预览');assert(document.querySelectorAll('video').length===1,'播放器不唯一');
 assert(!document.body.innerText.includes('合成成片'),'原生时间线出现拼接');
 const video=document.querySelector('video');video.muted=true;await video.play();await wait(()=>video.videoWidth>0&&video.readyState>=2&&video.currentTime>0.2,'原视频可播放');video.pause();
 find('保存已生成视频').click();await wait(()=>document.body.innerText.includes('已保存1个视频'),'保存反馈');
 find('完整台词').click();await sleep(80);assert(document.querySelector('[aria-label=数字人完整台词]').readOnly,'提交后的台词必须只读');assert(!find('保存台词'),'提交后的台词不应允许保存');assert(document.querySelector('[aria-label=口播语速]').matches(':disabled')&&document.querySelector('[aria-label=口播语速]').value==='fast','已提交语速应恢复为原选择且不可改');find('任务与导出').click();await wait(()=>document.querySelector('video[aria-label=完整成片预览]'),'返回成片预览');
 return {unselectedHistoryStartsBlank:true,refreshDoesNotRestoreUnselectedDialogue:true,explicitHistoryLoadsDialogue:true,simplifiedDurationLabel:true,narrationDurationComputed:true,sampleDurationIgnored:true,shortManualDurationBlocked:true,confirmedDurationSec,speechRateDefaultNormal:true,speechRateSurvivesTabSwitch:true,speechRateInConfirmation:true,speechRateFrozenAfterSubmit:true,speechRatePromptVerified:true,editorLayouts,fullDialogueEditorVisible:true,unsavedDraftBlocksGeneration:true,draftSurvivesTabSwitch:true,editedDialoguePersisted:true,submittedDialogueReadOnly:true,singlePlayer:true,rawPreviewBeforeComplete:true,voiceEnrollmentNotRequired:true,oneVideoConfirmation:true,videoWidth:video.videoWidth,videoHeight:video.videoHeight,statusText:document.querySelector('[aria-label=整片任务状态]').innerText};
}
async function checkProjectNavigation(){
 const sleep=ms=>new Promise(r=>setTimeout(r,ms));const assert=(v,m)=>{if(!v)throw Error(m);};
 const find=text=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===text);
 const wait=async(check,label)=>{const end=Date.now()+15000;while(Date.now()<end){if(check())return;await sleep(50);}throw Error('历史/新建等待失败：'+label+' / '+document.body.innerText.slice(-800));};
 const api=async payload=>{const r=await window.electronAPI.referenceVideo(payload);assert(r.success,r.error);return r.data;};
 const before=await api({op:'project.list'}),id=before.activeProjectId;assert(id,'缺少旧任务');
 await api({op:'project.resume',projectId:id});find('刷新').click();await sleep(150);
 await wait(()=>find('新建任务')&&!find('新建任务').disabled,'运行中允许确认新建');
 window.confirm=()=>true;find('新建任务').click();
 await wait(()=>document.querySelectorAll('video').length===0&&!find('刷新').disabled,'新建立即清除预览');
 const blank=await api({op:'project.list'});assert(blank.activeProjectId===null,'新建没有持久化空白选择');assert(blank.projects.length===before.projects.length,'新建删除了历史');assert(blank.hasRunningTask,'新建误取消了旧任务');
 find('刷新').click();await sleep(150);const state=await api({op:'state',mode:'single-pass'});assert(state.project===null,'刷新反弹回旧项目');assert(!document.querySelector('video'),'刷新显示了旧预览');
 await wait(()=>find('历史任务')&&!find('历史任务').disabled,'后台任务不锁历史入口');find('历史任务').click();
 const historyButton=()=>Array.from(document.querySelectorAll('li')).find(item=>item.textContent.includes('单次整片离线验收'))?.querySelector('button');
 await wait(()=>historyButton()&&!historyButton().disabled,'历史项目可选回核查');historyButton().click();
 await sleep(150);await wait(()=>!find('刷新').disabled,'历史选择完成');find('任务与导出').click();
 await wait(()=>document.querySelector('video[aria-label=完整成片预览]'),'历史成片自动加载');assert(document.querySelectorAll('video').length===1,'历史切换增加了播放器');
 const restored=await api({op:'project.status',projectId:id});assert(restored.project.task.maxPaidOperations===1&&restored.project.task.paidOperations===1,'历史切换改变了费用授权');assert(restored.project.settings.speechRate==='fast','历史任务丢失冻结语速');assert(restored.project.settings.durationMode==='narration'&&restored.project.plan.narrationTiming.recommendedDurationSec===restored.project.settings.durationSec,'历史任务丢失台词时间预算');find('完整台词').click();await sleep(100);assert(document.querySelector('[aria-label=口播语速]').value==='fast'&&document.querySelector('[aria-label=口播语速]').matches(':disabled'),'新建后选回历史任务未恢复原语速');find('任务与导出').click();await wait(()=>document.querySelector('video[aria-label=完整成片预览]'),'历史语速核查后恢复唯一预览');
 await api({op:'project.pause',projectId:id});find('刷新').click();await sleep(100);
 find('完整台词').click();await sleep(80);assert(document.querySelector('[aria-label=数字人完整台词]'),'显式打开历史任务后应可核对原台词');
 const historySelect=document.querySelector('#history-script');Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(historySelect,'fixture-script');historySelect.dispatchEvent(new Event('change',{bubbles:true}));await sleep(80);
 Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype,'value').set.call(historySelect,'');historySelect.dispatchEvent(new Event('change',{bubbles:true}));await sleep(80);assert(!document.querySelector('[aria-label=数字人完整台词]')&&!find('一键生成完整视频'),'清空脚本选择后不应残留旧台词或生成入口');
 find('任务与导出').click();await wait(()=>document.querySelector('video[aria-label=完整成片预览]'),'清空脚本选择不能丢失旧成片');
 return {clearedScriptSelectionHidesDialogue:true,existingVideoSurvivesClearedSelection:true,newTaskClearsPreview:true,blankPersistsAcrossRefresh:true,historyRetained:true,runningTaskCanBeSelected:true,singlePlayerRestored:true,budgetUnchanged:true};
}

async function checkInvalidEndpointUi(){
 const find=text=>Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()===text);
 const refresh=find('刷新');if(!refresh || refresh.disabled)throw Error('配置检查刷新入口不可用');refresh.click();
 const deadline=Date.now()+15000;
 while(Date.now()<deadline){
  if(document.body.innerText.includes('HappyWan本地地址校验未通过（隔离样例）') && document.querySelector('header').innerText.includes('模型未配置完整')){
   const save=find('保存已生成视频');if(!save || save.disabled)throw Error('本地保存被无效配置阻断');
   if(document.body.innerText.includes('模型供应商操作未确认成功'))throw Error('本地错误仍冒充供应商失败');
   return {invalidEndpointNotReady:true,localErrorVisible:true,canSaveExistingVideo:true};
  }
  await new Promise(resolve=>setTimeout(resolve,50));
 }
 throw Error('界面没有正确显示本地Endpoint校验失败');
}

async function main(){
 runFfmpeg(['-f','lavfi','-i','sine=frequency=440:duration=8','-ac','1','-ar','16000','-y',sampleAudio]);
 runFfmpeg(['-f','lavfi','-i','color=c=blue:s=360x640:r=24:d=3','-f','lavfi','-i','sine=frequency=440:duration=3','-c:v','libx264','-preset','ultrafast','-pix_fmt','yuv420p','-c:a','aac','-shortest','-y',sampleVideo]);
 await app.whenReady();session.defaultSession.webRequest.onBeforeRequest({urls:['*://*/*']},(d,cb)=>{external.push(d.url);cb({cancel:true});});globalThis.fetch=async()=>{throw Error('外网已禁用');};
 const preload=await installBridge(),entry=await buildHarness();win=new BrowserWindow({show:false,width:1440,height:1000,webPreferences:{preload,contextIsolation:true,sandbox:false,backgroundThrottling:false}});win.webContents.setAudioMuted(true);await win.loadFile(entry);
 const result=await win.webContents.executeJavaScript('('+pageFlow.toString()+')()',true);
 result.projectNavigation=await win.webContents.executeJavaScript('('+checkProjectNavigation.toString()+')()',true);
 invalidEndpoint=true;result.configurationCheck=await win.webContents.executeJavaScript('('+checkInvalidEndpointUi.toString()+')()',true);
 assert.equal(calls.find(c=>c.op==='shot.submit').durationSec,result.confirmedDurationSec);assert.equal(rawReady,true);assert.equal(calls.filter(c=>c.op==='shot.submit').length,1);assert.equal(calls.some(c=>['voice.enroll','voice.status','voice.preview','shot.audio','shot.frame'].includes(c.op)),false);assert.equal(external.length,0);assert.deepEqual(errors,[]);
 const saved=path.join(evidence,'saved-native.mp4');assert.equal(createHash('sha256').update(fs.readFileSync(saved)).digest('hex'),createHash('sha256').update(fs.readFileSync(sampleVideo)).digest('hex'));runFfmpeg(['-i',saved,'-f','null','-']);
 const layouts=[];for(const [name,width,height]of [['desktop',1440,1000],['mobile',430,900]]){win.setContentSize(width,height);await new Promise(r=>setTimeout(r,200));const layout=await win.webContents.executeJavaScript(`({width:innerWidth,bodyWidth:document.body.scrollWidth,players:document.querySelectorAll('video').length,rightEdges:[document.querySelector('header'),document.querySelector('[aria-label=整片任务状态]'),Array.from(document.querySelectorAll('button')).find(b=>b.textContent.trim()==='保存已生成视频')].map(el=>el.getBoundingClientRect().right)})`);assert.ok(layout.bodyWidth<=layout.width+1,'页面横向溢出');assert.equal(layout.players,1);assert.ok(layout.rightEdges.every(edge=>edge<=layout.width+1),'关键容器或保存按钮超出视口');const image=path.join(evidence,name+'.png');fs.writeFileSync(image,(await win.webContents.capturePage()).toPNG());layouts.push({...layout,image});}
 write(path.join(evidence,'result.json'),JSON.stringify({success:true,...result,nativeSubtitlePromptVerified:true,dialogueOnlyPromptVerified:true,layouts,calls,actions,external,errors,saved,unchangedNativeAudioAndVideo:true,realProviderGenerated:false},null,2));console.log(JSON.stringify({success:true,evidence,layouts,saved}));completed=true;
}
const timer=setTimeout(()=>{console.error('整片离线界面验收超时');app.exit(1);},180000);
main().then(()=>{clearTimeout(timer);win?.close();app.quit();}).catch(error=>{write(path.join(evidence,'failure.log'),error.stack||String(error));console.error(error);clearTimeout(timer);win?.close();app.exit(1);});
app.on('quit',()=>{if(!completed)process.exitCode=1;});

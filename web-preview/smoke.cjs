// 仅用于已经启动的本机 Web 演示。Chromium 不注入桌面桥接，不申请真实录音权限。
const {app,BrowserWindow}=require('electron');
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
const base='http://127.0.0.1:5184', cache=path.resolve(__dirname,'../../.build-cache/web-preview-smoke');
fs.mkdirSync(cache,{recursive:true});app.setPath('userData',cache);app.disableHardwareAcceleration();
const timeout=setTimeout(()=>{console.error('Browser check timed out');app.exit(1)},45000);
async function flow(){
  const pause=ms=>new Promise(r=>setTimeout(r,ms));
  const check=(x,t)=>{if(!x)throw Error(t)};const btn=t=>[...document.querySelectorAll('button')].find(x=>x.textContent.trim()===t);
  const click=async(e)=>{check(e && !e.disabled,'Missing/enforced control');e.click();await pause(50)};
  const select=async(e,v)=>{e.value=v;e.dispatchEvent(new Event('change',{bubbles:true}));await pause(50)};
  const listen=async()=>{const a=document.querySelector('audio');a.playbackRate=4;const end=new Promise((res,rej)=>{a.addEventListener('ended',res,{once:true});a.addEventListener('error',rej,{once:true})});await a.play();await end;await pause(50);return a.currentSrc};
  check(!window.electronAPI,'Unexpected desktop bridge');const consents=document.querySelectorAll('input[type=checkbox]');check(consents.length===2 && [...consents].every(x=>!x.checked),'Initial consent');
  await click(btn('书架'));check(document.querySelector('.rv-bg').src.endsWith('shelf-a.svg'),'Scene preview');
  await click(document.querySelector('[aria-label="设为主图：微侧面"]'));check(document.querySelector('.rv-person').src.endsWith('turn.svg'),'Portrait selection');
  for(const c of consents)await click(c);
  const input=document.querySelector('input[type=file]'), transfer=new DataTransfer();
  const canvas=document.createElement('canvas');canvas.width=canvas.height=8;const blob=await new Promise(r=>canvas.toBlob(r));
  for(const name of ['A.png','B.png'])transfer.items.add(new File([blob],name,{type:'image/png'}));input.files=transfer.files;input.dispatchEvent(new Event('change',{bubbles:true}));
  for(let i=0;i<25&&!document.querySelector('[aria-label="设为主图：B.png"]');i++)await pause(40);check(document.querySelector('[aria-label="设为主图：B.png"]'),'Local multi-add');
  await click(btn('下一步：选择历史脚本'));await select(document.querySelector('#history-script'),'studio');await select(document.querySelector('#history-snapshot'),'draft');await click(btn('创建演示项目'));
  check(document.querySelector('blockquote').textContent==='你好，欢迎来到我的工作室。','Selected version');const audio=await listen();await click(btn('确认本镜音频与构图'));
  await select(document.querySelector('.rv-pair select'),'shelf');check(document.querySelector('audio').currentSrc===audio,'Audio changed on background switch');await click(btn('确认本镜音频与构图'));
  await click(btn('02 · 今天的书单'));await listen();await click(btn('确认本镜音频与构图'));await click(btn('查看连播预览'));await click(btn('播放分镜连播'));
  check(document.querySelector('audio')?.src===audio,'Playback must use confirmed audio');
  let second=false;for(let i=0;i<200;i++){const a=document.querySelector('audio');if(!a)break;a.playbackRate=4;if(a.src.endsWith('/read.wav'))second=true;await pause(60)}check(second&&btn('播放分镜连播'),'Two-shot playback');
  await click(btn('同意与素材'));await click(document.querySelectorAll('input[type=checkbox]')[1]);await click(btn('任务与导出'));check(btn('播放分镜连播').disabled,'Revocation must block playback');
  return 'two shots, original audio, local images, switches and revocation';
}
app.whenReady().then(async()=>{
  const win=new BrowserWindow({show:false,width:1280,height:850,webPreferences:{nodeIntegration:false,contextIsolation:true,sandbox:true,backgroundThrottling:false,partition:'preview-check'}});
  const wc=win.webContents;wc.setAudioMuted(true);const remote=[],errs=[];let permissions=0;
  wc.session.setPermissionRequestHandler((_w,_p,cb)=>{permissions++;cb(false)});
  wc.session.webRequest.onBeforeRequest((d,cb)=>{const u=new URL(d.url);const external=['http:','https:','ws:','wss:'].includes(u.protocol)&&u.origin!==base;if(external)remote.push(u.origin);cb({cancel:external})});
  wc.on('console-message',(_e,d)=>{if(d?.level==='error')errs.push(d.message)});
  await wc.loadURL(base);console.log('FLOW:',await wc.executeJavaScript('('+flow.toString()+')()',true));
  win.setContentSize(390,844);await wc.loadURL(base);const reset=await wc.executeJavaScript("[document.querySelectorAll('input:checked').length,document.querySelectorAll('.rv-tile').length,document.documentElement.scrollWidth <= innerWidth]");assert.deepEqual(reset,[0,2,true]);assert.deepEqual(remote,[]);assert.deepEqual(errs,[]);assert.equal(permissions,0);console.log('PASS: refresh reset; mobile width; no external traffic, permission prompts or console errors.');clearTimeout(timeout);app.exit(0);
}).catch(e=>{console.error(e);app.exit(1)});

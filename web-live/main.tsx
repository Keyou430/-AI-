import {useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {action,json,type Capabilities,type Script,type Status,type Scope} from './client';
import {Trial} from './Trial';
import './style.css';
const none={portrait:false,voice:false};
function App(){
 const [status,setStatus]=useState<Status|null>(null),[token,setToken]=useState(''),[owner,setOwner]=useState(''),[epoch,reset]=useState(0);
 const [caps,setCaps]=useState<Capabilities|null>(null),[scripts,setScripts]=useState<Script[]>([]),[consent,setConsent]=useState<Record<Scope,boolean>>(none);
 const [msg,setMsg]=useState(''),[busy,setBusy]=useState(false),[name,setName]=useState(''),[pw,setPw]=useState('');const lock=useRef(false);
 useEffect(()=>{json<Status>('/live/status').then(setStatus).catch(e=>setMsg(e.message))},[]);
 async function sync(t:string){const c=await action<Capabilities>(t,'capabilities');const perms=await action<{portrait:{granted:boolean};voice:{granted:boolean}}>(t,'consent.get');setCaps(c);setConsent({voice:perms.voice.granted,portrait:perms.portrait.granted});const h=await json<{items:Script[]}>('/live/history',t);setScripts(h.items||[]);if(!h.items?.length)setMsg('这个账号没有可选脚本。请检查是否绑定了本账号生成脚本的 3.0 历史库。')}
 function out(){setToken('');setOwner('');setCaps(null);setScripts([]);setConsent(none);setPw('');reset(v=>v+1)}
 async function work(fn:()=>Promise<void>){if(lock.current)return;lock.current=true;setBusy(true);setMsg('');try{await fn()}catch(e){setMsg(e instanceof Error?e.message:'连接失败。')}finally{lock.current=false;setBusy(false)}}
 const missing=caps?[!caps.providers?.cosyvoice&&'音色服务',!caps.providers?.wan&&'对口型服务',!caps.frameGeneration&&'参考图服务',!caps.mediaHost&&'HTTPS 临时素材托管'].filter(Boolean):[];
 return <><header><div className='wrap'><small>REFERENCE STUDIO　/　3.0</small><h1>本人出镜 · 真实试镜</h1><p>上传自己的形象，录一段样音，让镜头中的你说出选中的历史台词。</p></div></header><div className='wrap sections'><section className='card account'><h2>服务连接</h2>{!status?<p>正在检查本机服务…</p>:!status.authConfigured?<p role='status'>未连接云端账号服务。选图、录音和回听可用；不会上传或生成视频。请管理员设置 REFERENCE_WEB_AUTH_ORIGIN 后重启本机入口。</p>:!token?<form onSubmit={e=>{e.preventDefault();void work(async()=>{const r=await json<{token:string;user:{id:string}}>('/v1/login','',{username:name,password:pw});setPw('');if(!r.token||!r.user?.id)throw Error('登录响应不完整');setToken(r.token);setOwner(r.user.id);await sync(r.token)})}}><p>账号服务：{status.authOrigin}。登录后才能读取属于你的脚本；令牌只保存在本页内存中。</p><div className='row'><label>账号<input value={name} autoComplete='username' onChange={e=>setName(e.target.value)} required/></label><label>密码<input type='password' autoComplete='current-password' value={pw} onChange={e=>setPw(e.target.value)} required/></label><button disabled={busy} className='primary'>登录</button></div></form>:<><p>{!caps?'正在检查云端能力':missing.length?'云端尚缺：'+missing.join('、'):'已连接 · 云端配置就绪（尚非成片验收）'}</p><div className='row'><button disabled={busy} onClick={()=>void work(()=>sync(token))}>重新检查配置与脚本</button><button disabled={busy} onClick={()=>void work(async()=>{const t=token;out();await json('/v1/logout',t,{})})}>退出并清空本页</button></div></>}{msg&&<p role='alert'>{msg}</p>}</section><Trial key={epoch} token={token} owner={owner} caps={caps} scripts={scripts} consent={consent} setConsent={setConsent} onExpired={()=>{out();setMsg('会话过期，请重新登录。')}}/></div></>
}
createRoot(document.getElementById('root')!).render(<App/>);
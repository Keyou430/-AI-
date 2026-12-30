export type Scope = 'voice'|'portrait';
export interface Capabilities {providers?:{cosyvoice?:boolean;wan?:boolean};mediaHost?:boolean;frameGeneration?:boolean}
export interface Source {id:string;title:string;parsedStructure?:{shots?:{audioContent?:string;title?:string;shotNumber?:number;isAmbientOnly?:boolean}[]}}
export interface Script extends Source {snapshots?:Source[]}
export interface Status {authConfigured:boolean;historyConfigured:boolean;authOrigin?:string}
type Envelope<T>={success:boolean;data?:T;error?:string|{code?:string;message?:string};errorCode?:string};
export class TrialError extends Error {constructor(message:string,readonly code:string,readonly status:number){super(message)}}
export async function json<T>(route:string,token='',body?:unknown):Promise<T> {
 const r=await fetch(route,{method:body===undefined?'GET':'POST',headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body!==undefined?{'Content-Type':'application/json'}:{})},body:body===undefined?undefined:JSON.stringify(body),credentials:'omit',cache:'no-store',redirect:'error'});
 const v=await r.json().catch(()=>({success:false})) as Envelope<T>;
 if(!r.ok||v.success!==true){const code=(typeof v.error==='object'&&v.error?.code)||v.errorCode||String(r.status);const msg=(typeof v.error==='string'?v.error:v.error?.message)||({INVALID_CREDENTIALS:'账号或密码不正确。',AUTH_REQUIRED:'登录已失效，请重新登录。',ACCOUNT_DISABLED:'账号已停用。'}[code])||'请求失败（'+code+'）';throw new TrialError(msg,code,r.status)}
 return (v.data??v) as T;
}
export function action<T>(token:string,op:string,data:Record<string,unknown>={}){return json<T>('/api/reference-video',token,{op,...data})}
export function lines(source?:Source){return (source?.parsedStructure?.shots??[]).flatMap((x,i)=>{const text=typeof x?.audioContent==='string'?x.audioContent.trim():'';return (!text||x.isAmbientOnly||text.startsWith('仅环境音'))?[]:[{id:String(i),title:'第 '+(x.shotNumber||i+1)+' 镜',text}]})}
export function frameInput(portraits:string[],backgrounds:string[]){if(!portraits.length||!backgrounds.length||portraits.length+backgrounds.length>10)throw Error('请选择人物和当前场景的背景图，合计不超过 10 张。');return {imageDataUrls:[...portraits,...backgrounds],prompt:'生成一张写实单人口播中近景。前 '+portraits.length+' 张是同一本人的人物参考，第一张为主图；后 '+backgrounds.length+' 张仅作为当前场景背景。保持该人物身份和外观，面向镜头、双唇清晰可见。不要添加文字或其他人物。'}}
export async function media(token:string,id:string,kind:'audio'|'image'|'video'){if(!id)throw Error('服务未返回素材编号。');const r=await fetch('/live/asset/'+encodeURIComponent(id),{headers:{Authorization:'Bearer '+token},cache:'no-store',credentials:'omit',redirect:'error'});if(!r.ok)throw new TrialError('读取预览失败（'+r.status+'）。请检查会话及临时素材是否过期。',String(r.status),r.status);const b=await r.blob();if(!b.size||!b.type.startsWith(kind+'/')||(kind==='video'&&b.type!=='video/mp4'))throw Error('服务未返回有效的 '+kind+' 文件。');return URL.createObjectURL(b)}

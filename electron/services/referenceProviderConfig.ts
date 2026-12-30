import type {ProviderSettingsInput} from './providerTypes';
import type {ReferenceRole,ReferenceSettingsInput,ReferenceModelInput,ReferenceSettings} from './referenceProviderTypes';
export const REFERENCE_ROLES = ['voice','frame','video'] as const;
export const REFERENCE_DEFAULTS: ReferenceSettingsInput = {
 voice:{protocol:'dashscope-cosyvoice',endpoint:'',model:'cosyvoice-v3.5-plus',credentialSource:'own'},
 frame:{protocol:'dashscope-image',endpoint:'',model:'qwen-image-2.0-pro',credentialSource:'voice'},
 video:{protocol:'dashscope-happywan',endpoint:'',model:'happywan',credentialSource:'voice'},
};
/** 初始化编辑副本：地址原样保留，不预填、不覆盖已有配置，也不回显密钥。 */
export function referenceSettingsForEditing(settings?: Partial<ReferenceSettingsInput>): ReferenceSettingsInput {
 return Object.fromEntries(REFERENCE_ROLES.map(role => {
  const item = {...REFERENCE_DEFAULTS[role], ...settings?.[role]};
  return [role, {...item, apiKey:''}];
 })) as ReferenceSettingsInput;
}
const protocols = {voice:['dashscope-cosyvoice','reference-v1'],frame:['dashscope-image','reference-v1'],video:['dashscope-happywan','dashscope-wan-s2v','reference-v1']};
export function referenceEndpoint(value:string):URL {
 let u:URL;try{u=new URL(value)}catch{throw Error('本人出镜接口地址须为 HTTPS 基础地址')}
 const h=u.hostname.toLowerCase();
 if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||value.length>2048||h==='localhost'||h.endsWith('.localhost')||h.endsWith('.local')||(h.startsWith('[')||/^[0-9.]+$/.test(h))||!h.includes('.'))throw Error('本人出镜接口须为不含认证信息的公网 HTTPS 地址');
 return u;
}
export function validateReferenceModel(role:ReferenceRole,value:ReferenceModelInput){
 if(!value||!protocols[role].includes(value.protocol))throw Error('当前模型协议不支持 '+role+' 能力，请选择已适配协议');
 if(typeof value.endpoint!=='string'||typeof value.model!=='string'||!value.model.trim()||value.model.length>128||! /^[a-zA-Z0-9._:/-]+$/.test(value.model))throw Error('本人出镜模型名称或地址无效');
 if(value.endpoint)referenceEndpoint(value.endpoint);
 if(!['own','llm','image','voice'].includes(value.credentialSource)||(role==='voice'&&value.credentialSource==='voice'))throw Error('密钥来源无效或存在循环引用');
 if(value.apiKey!==undefined&&(typeof value.apiKey!=='string'||value.apiKey.length>4096||[10,13].some(c=>value.apiKey!.includes(String.fromCharCode(c)))))throw Error('本人出镜密钥格式无效');
}
export function referenceKey(role:ReferenceRole,r:ReferenceSettingsInput,base:Partial<ProviderSettingsInput>):string {
 const value=r[role];if(!value.endpoint)return '';
 if(value.credentialSource==='own')return value.apiKey?.trim()||'';
 const source=value.credentialSource==='voice'?r.voice:value.credentialSource==='llm'?{endpoint:base.llmBaseUrl,apiKey:base.llmApiKey}:{endpoint:base.imageEndpoint,apiKey:base.imageApiKey};
 const secret=value.credentialSource==='voice'?referenceKey('voice',r,base):source.apiKey||'';
 if(!source.endpoint||new URL(source.endpoint).origin!==new URL(value.endpoint).origin){throw Error('不同域名不能复用密钥，请为 '+role+' 填写对应服务的独立密钥')}
 return secret;
}
export function prepareReference(input:ReferenceSettingsInput,previous:ReferenceSettingsInput|undefined,base:Partial<ProviderSettingsInput>):ReferenceSettingsInput {
 const result={} as ReferenceSettingsInput;
 for(const role of REFERENCE_ROLES){const candidate=input?.[role];validateReferenceModel(role,candidate);const old=previous?.[role];
  let endpoint=candidate.endpoint.trim();while(endpoint.endsWith('/'))endpoint=endpoint.slice(0,-1);
  const value={protocol:candidate.protocol,endpoint,model:candidate.model.trim(),credentialSource:candidate.credentialSource} as ReferenceModelInput;
  if(value.credentialSource==='own'){
   if(candidate.apiKey?.trim())value.apiKey=candidate.apiKey.trim();
   else if(old?.credentialSource==='own'&&old.apiKey){if(old.endpoint!==value.endpoint||old.protocol!==value.protocol)throw Error('更换本人出镜接口或协议时须重新输入密钥');value.apiKey=old.apiKey;}
  }
  result[role]=value;
 }
 for(const role of REFERENCE_ROLES)referenceKey(role,result,base);
 return result;
}
export function publicReference(r:ReferenceSettingsInput,base:Partial<ProviderSettingsInput>):ReferenceSettings {
 return Object.fromEntries(REFERENCE_ROLES.map(role=>{const {apiKey,...view}=r[role];void apiKey;let configured=false;try{configured=!!referenceKey(role,r,base)}catch{}return [role,{...view,keyConfigured:configured}]})) as ReferenceSettings;
}

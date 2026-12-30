import {createHash} from 'node:crypto';
import type {ReferenceRouting,ResolvedReferenceModel} from './referenceProviderTypes';
import {REFERENCE_ROLES,validateReferenceModel} from './referenceProviderConfig';
export function referenceProfileId(p:ResolvedReferenceModel){return createHash('sha256').update(JSON.stringify([p.role,p.protocol,p.endpoint,p.model,p.apiKey])).digest('hex')}
/** 网络边界只接受可验证的绑定，绝不从旧任务改用当前 active。 */
export function validateReferenceRouting(input:unknown):ReferenceRouting {
 if(!input||typeof input!=='object')throw Error('本人出镜路由无效');const r=input as ReferenceRouting;
 if(!r.active||!r.profiles||typeof r.profiles!=='object'||Array.isArray(r.profiles)||Object.keys(r.profiles).length>64)throw Error('本人出镜路由数量或格式无效');
 const profiles:Record<string,ResolvedReferenceModel>=Object.create(null);
 for(const [id,p] of Object.entries(r.profiles)){
  if(!p||!REFERENCE_ROLES.includes(p.role))throw Error('模型能力无效');validateReferenceModel(p.role,{...p,credentialSource:'own'});
  if(!p.endpoint||typeof p.apiKey!=='string'||!p.apiKey.trim()||id!==referenceProfileId(p))throw Error('模型绑定校验失败');
  profiles[id]={role:p.role,protocol:p.protocol,endpoint:p.endpoint,model:p.model,apiKey:p.apiKey};
 }
 const active={} as ReferenceRouting['active'];for(const role of REFERENCE_ROLES){const id=r.active[role];if(typeof id!=='string'||(id&&(!profiles[id]||profiles[id].role!==role)))throw Error('模型角色绑定无效');active[role]=id;}
 return {active,profiles};
}

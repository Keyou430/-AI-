import type {ReferenceRouting} from './referenceProviderTypes';
type Call=(request:Record<string,unknown>)=>Promise<Record<string,unknown>>;
/** 先检查运行器路由版本，不能静默忽略配置而调用另一家供应商。 */
export async function callConfiguredReference(call:Call,request:Record<string,unknown>,routing?:ReferenceRouting){
 if(!routing)return call(request);
 const capabilities=await call({op:'capabilities',referenceRouting:routing,...(request.mode==='single-pass'||request.nativeAudio===true?{mode:'single-pass'}:{})});
 if(capabilities.routingVersion!==1)throw Error('当前本地模型运行器不支持系统设置中的路由，请升级 3.0 客户端；未提交生成。');
 if(request.op==='capabilities')return capabilities;
 return call({...request,referenceRouting:routing});
}

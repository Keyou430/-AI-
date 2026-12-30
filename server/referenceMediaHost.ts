import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

type Entry = { owner: string; scope: 'portrait'|'voice'; type: string; expires: number; data: Buffer };
const types = new Set(['image/png','image/jpeg','image/webp','audio/wav','audio/mpeg','audio/mp4']);
/** 限时单素材读取；内存有硬上限，无目录索引，重启失效。令牌、读链和内容不落日志。 */
export class ReferenceMediaHost {
  private readonly entries = new Map<string,Entry>();
  private used = 0;
  private readonly origin?: string;
  private timer?: ReturnType<typeof setInterval>;
  constructor(publicOrigin = process.env.REFERENCE_MEDIA_ORIGIN, private readonly now: () => number = Date.now) {
    if (!publicOrigin) return;
    const value = new URL(publicOrigin);
    if(value.protocol !== 'https:' || value.username || value.password || value.search || value.hash || value.pathname !== '/') throw new Error('REFERENCE_MEDIA_ORIGIN 须为自有 HTTPS 根地址');
    this.origin=value.origin; this.timer=setInterval(() => this.sweep(),60000); this.timer.unref();
  }
  get configured(){return !!this.origin;}
  put(owner:string, scope:'portrait'|'voice', dataUrl:string):string {
    if(!this.origin || !owner) throw new Error('临时媒体服务未配置');
    if(typeof dataUrl!=='string'||dataUrl.length>16*1024*1024) throw new Error('临时素材过大');
    const match=/^data:([a-z0-9/+-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(dataUrl);
    if(!match||!types.has(match[1])||(scope==='portrait')!==match[1].startsWith('image/')) throw new Error('素材类型无效');
    const bytes=Buffer.from(match[2],'base64'); if(!bytes.length||bytes.length>10*1024*1024)throw new Error('临时素材大小无效');
    this.sweep(); if(this.used+bytes.length>96*1024*1024 || this.entries.size>=256)throw new Error('临时素材容量已满，请稍后重试');
    const key=randomBytes(32).toString('hex'); this.entries.set(key,{owner,scope,type:match[1],data:bytes,expires:this.now()+30*60000});this.used+=bytes.length;
    return this.origin+'/api/reference-assets/'+key;
  }
  private drop(key:string,entry:Entry){this.used-=entry.data.length;this.entries.delete(key);}
  private sweep(){for(const [key,item] of this.entries)if(item.expires<=this.now())this.drop(key,item);}
  revoke(owner:string,scope:'portrait'|'voice'){for(const [key,item] of this.entries)if(item.owner===owner&&item.scope===scope)this.drop(key,item);}
  close(){if(this.timer)clearInterval(this.timer);this.entries.clear();this.used=0;}
  serve(req:IncomingMessage,res:ServerResponse):boolean {
    const url=req.url||''; if(!url.startsWith('/api/reference-assets/'))return false;
    res.setHeader('Cache-Control','private, no-store');res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Referrer-Policy','no-referrer');
    const key=url.slice('/api/reference-assets/'.length);this.sweep();const asset=this.entries.get(key);
    if(!asset||!['GET','HEAD'].includes(req.method||'')){res.writeHead(404);res.end();return true;}
    res.writeHead(200,{'Content-Type':asset.type,'Content-Length':asset.data.length});res.end(req.method==='HEAD'?undefined:asset.data);return true;
  }
}

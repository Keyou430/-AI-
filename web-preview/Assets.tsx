import { useRef, useState, type Dispatch } from 'react';
import { Button } from '../src/components/ui/Button';
import { Check, ImagePlus } from 'lucide-react';
import { groups, selected, type Action, type Group, type RefImage, type Scene, type State } from './model';

export function Stage({s,scene,caption}:{s:State;scene:Scene;caption?:string}){
  const portrait=selected(s,'portrait'), backdrop=selected(s,scene);
  return <figure className='rv-stage' aria-label={'构图示意：'+portrait.name+' / '+backdrop.name}>
    <img className='rv-bg' src={backdrop.src} alt={backdrop.name}/>
    <img className={'rv-person'+(portrait.local?' is-photo':'')} src={portrait.src} alt={portrait.name}/>
    <span className='rv-stamp'>构图示意 · 非生成画面</span>
    {caption && <figcaption>{caption}</figcaption>}
  </figure>;
}

export function AssetBank({s,dispatch,own}:{s:State;dispatch:Dispatch<Action>;own:(url:string)=>void}){
  const [group,setGroup]=useState<Group>('portrait'), [error,setError]=useState(''),[busy,setBusy]=useState(false);
  const input=useRef<HTMLInputElement>(null);
  async function add(files:FileList|null){
    if(!s.consent.likeness || !files?.length)return;
    const batch=Array.from(files);setError('');
    if(s.images[group].length+batch.length>8){setError('每组最多 8 张，含示例图。请减少本次选择数量。');return;}
    if(batch.some(f=>!['image/png','image/jpeg','image/webp'].includes(f.type)||!f.size||f.size>8*1024*1024)){setError('仅支持不超过 8 MB 的非空 PNG、JPG 或 WebP。');return;}
    setBusy(true);const items:RefImage[]=[];
    try {for(const f of batch){const bitmap=await createImageBitmap(f);bitmap.close();const src=URL.createObjectURL(f);items.push({id:crypto.randomUUID(),name:f.name,src,local:true});}
      items.forEach(i=>own(i.src));dispatch({type:'add',group,items});
    }catch{items.forEach(i=>URL.revokeObjectURL(i.src));setError('至少一张图片无法解码，未添加本批图片。');}finally{setBusy(false);}
  }
  return <section className='rv-box'><p className='rv-kicker'>01 / REFERENCE BOARD</p><h2>人物与场景参考</h2>
    <div className='rv-pills' aria-label='素材分组'>{(Object.keys(groups) as Group[]).map(g=><button type='button' key={g} aria-pressed={g===group} onClick={()=>{setGroup(g);setError('')}}>{groups[g]} · {s.images[g].length}</button>)}</div>
    <div className='rv-tiles'>{s.images[group].map(img=><button className='rv-tile' type='button' key={img.id} aria-label={'设为主图：'+img.name} aria-pressed={s.primary[group]===img.id} onClick={()=>dispatch({type:'primary',group,id:img.id})}><img src={img.src} alt='' /><span>{img.name}{s.primary[group]===img.id&&<Check size={14}/>}</span></button>)}</div>
    <p className='rv-help'>点击缩略图指定主图。每组可放多张；示意图只叠放选中的主图，不做抠像或多图融合。</p>
    <input type='file' accept='image/png,image/jpeg,image/webp' multiple hidden ref={input} onChange={e=>{void add(e.currentTarget.files);e.currentTarget.value=''}} />
    <Button size='sm' disabled={!s.consent.likeness||busy} onClick={()=>input.current?.click()}><ImagePlus/>{busy?'读取中…':'添加本机图片'}</Button><p className='rv-help'>需先开启演示肖像同意。图片留在当前标签页，刷新后清空。</p>{error&&<p role='alert'>{error}</p>}
  </section>;
}

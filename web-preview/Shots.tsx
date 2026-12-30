import { useEffect, useRef, useState, type Dispatch } from 'react';
import { Check, Play, Square } from 'lucide-react';
import { Button } from '../src/components/ui/Button';
import { Stage } from './Assets';
import { groups, permitted, ready, type Action, type Scene, type State } from './model';

export function Review({s,dispatch,onFinish}:{s:State;dispatch:Dispatch<Action>;onFinish:()=>void}) {
  const [active,setActive]=useState(0),[error,setError]=useState('');
  const idx=Math.min(active,s.shots.length-1), shot=s.shots[idx], ok=permitted(s);
  if(!shot)return <p className='rv-empty'>先选一份历史脚本，再创建演示项目。不会读取真实账号的历史。</p>;
  return <section className='rv-box'><p className='rv-kicker'>02 / SHOT REVIEW</p><h2>{s.project}</h2><div className='rv-pills' aria-label='选择分镜'>{s.shots.map((x,i)=><button type='button' key={x.id} aria-pressed={idx===i} onClick={()=>{setActive(i);setError('')}}>{String(i+1).padStart(2,'0')} · {x.title}{x.confirmed?' ✓':''}</button>)}</div>
    <div className='rv-pair' key={shot.id}><Stage s={s} scene={shot.scene}/><div className='rv-stack'><label>场景分组<select value={shot.scene} onChange={e=>dispatch({type:'scene',shot:shot.id,scene:e.target.value as Scene})}><option value='window'>{groups.window}</option><option value='shelf'>{groups.shelf}</option></select></label><div><p className='rv-label'>口播原文 · 逐字保留</p><blockquote>{shot.line}</blockquote><p className='rv-help'>导演备注（不朗读）：{shot.note}</p></div>
      {ok?<audio key={shot.audio} controls preload='metadata' src={shot.audio} aria-label={'试听第 '+(idx+1)+' 镜示例'} onEnded={()=>dispatch({type:'heard',shot:shot.id})} onError={()=>setError('示例音频无法播放，不能确认本镜。')}/>:<p className='rv-help'>请先在「同意与素材」中开启两项演示同意。</p>}
      <p className='rv-help'>通用示例音色，非本人克隆。完整试听后确认；换背景不重配音。</p>
      <Button variant='primary' disabled={!ok||!shot.heard||shot.confirmed||(idx>0&&!s.shots[0].confirmed)} onClick={()=>dispatch({type:'confirm',shot:shot.id})}><Check/>{shot.confirmed?'本镜已确认':idx>0&&!s.shots[0].confirmed?'请先确认首镜':'确认本镜音频与构图'}</Button></div></div>
    {error&&<p role='alert'>{error}</p>}{ready(s)&&<Button onClick={onFinish}><Play/>查看连播预览</Button>}
  </section>;
}

export function Results({s,back}:{s:State;back:()=>void}){
  const [index,setIndex]=useState<number|null>(null),[error,setError]=useState('');const player=useRef<HTMLAudioElement>(null);const ok=ready(s);
  const shot=s.shots[index??0];
  useEffect(()=>{const audio=player.current;if(!audio||index===null||!ok)return;let mounted=true;
    // 只复用已确认的本地 WAV；离开页面或停止时中断当前镜头。
    audio.play().catch(()=>{if(mounted){setError('播放器未能启动，请重新点击连播。');setIndex(null);}});
    return ()=>{mounted=false;audio.pause();};
  },[index,ok]);
  return <section className='rv-box'><p className='rv-kicker'>03 / PLAYBACK</p><h2>分镜连播</h2><p className='rv-help'>按顺序播放确认过的示意图和同一条试听音轨。这里不生成动态口型，也不导出 MP4。</p>
    {shot?<div className='rv-pair'><Stage s={s} scene={shot.scene} caption={index===null?undefined:shot.line}/><div className='rv-stack'><h3>{s.project}</h3>{s.shots.map((x,i)=><div className='rv-row' key={x.id}><span>{String(i+1).padStart(2,'0')} · {x.title}</span><small>{index===i?'播放中':x.confirmed?'已确认':'待确认'}</small></div>)}
      <Button variant='primary' disabled={!ok} onClick={()=>{setError('');setIndex(index===null?0:null)}}>{index===null?<Play/>:<Square/>}{index===null?'播放分镜连播':'停止连播'}</Button>{!ok&&<p className='rv-help'>请先试听并确认每个镜头。</p>}
      {index!==null&&ok&&<audio key={shot.id} src={shot.audio} ref={player} onEnded={()=>setIndex(i=>i!==null && i+1<s.shots.length?i+1:null)} onError={()=>{setError('此镜示例音频无法播放。');setIndex(null)}} />}
    </div></div>:<p className='rv-empty'>尚未创建演示项目。</p>}
    {error&&<p role='alert'>{error}</p>}<div className='rv-row'><span>正式成片：未生成</span><Button size='sm' onClick={back}>返回台词与分镜</Button></div>
  </section>;
}

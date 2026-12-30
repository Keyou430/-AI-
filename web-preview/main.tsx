import { useEffect, useReducer, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, Clapperboard } from 'lucide-react';
import { Button } from '../src/components/ui/Button';
import { HistoryFields, ReferenceTabs, type ReferenceTab } from '../src/components/reference/ReferenceFields';
import { AssetBank, Stage } from './Assets';
import { LocalVoice } from './LocalVoice';
import { Review, Results } from './Shots';
import { history, initial, permitted, reduce, type Scene } from './model';
import '../src/index.css';
import './preview.css';

function Preview(){
  const [s,dispatch]=useReducer(reduce,null,initial);const [tab,setTab]=useState<ReferenceTab>('setup');
  const [scene,setScene]=useState<Scene>('window'),[script,setScript]=useState(''),[version,setVersion]=useState('');
  const choices=history.find(x=>x.id===script)?.versions??[];const urls=useRef(new Set<string>());
  useEffect(()=>()=>{urls.current.forEach(u=>URL.revokeObjectURL(u));urls.current.clear()},[]);
  function go(t:ReferenceTab){setTab(t);window.scrollTo(0,0)}
  return <div className='rv-app'><header className='rv-top'><div className='rv-lockup'><span className='rv-mark'><Clapperboard size={19}/></span>创作工作台 <small>/ 3.0</small></div><span className='rv-online'>本机演示 · 零云调用</span></header>
    <main className='rv-main'><section className='rv-heading'><p className='rv-kicker'>REFERENCE STUDIO ／ WEB PREVIEW</p><h1>本人出镜工作台</h1><p>为历史脚本选人物、配场景，再逐镜核对台词和声音。无需登录，不上传素材。</p></section>
    <nav aria-label='工作流程'><ReferenceTabs tab={tab} setTab={go}/></nav>
    {tab==='setup'&&<div className='rv-board'><div className='rv-col'><div className='rv-box'><div className='rv-row rv-tight'><div><p className='rv-kicker'>MONITOR / 16:9</p><h2>构图监看</h2></div><span className='rv-tag'>分层示意</span></div><Stage s={s} scene={scene}/><div className='rv-row'><span className='rv-label'>预览场景</span><div className='rv-pills'>{(['window','shelf'] as const).map((g,i)=><button key={g} type='button' aria-pressed={g===scene} onClick={()=>setScene(g)}>{i?'书架':'窗边'}</button>)}</div></div></div>
    <AssetBank s={s} dispatch={dispatch} own={u=>urls.current.add(u)}/></div>
    <aside className='rv-col'><section className='rv-box'><p className='rv-kicker'>SESSION / LOCAL ONLY</p><h2>本次演示同意</h2><p className='rv-help'>两项分别开启，随时撤回。这里只演示操作，不登记正式授权。</p>
    {(['likeness','voice'] as const).map(k=><label className='rv-consent' key={k}><span>{k==='likeness'?'肖像使用':'音色使用'}<small>{k==='likeness'?'使用示例或本机参考图片':'试听示例，或在本机试录'}</small></span><input type='checkbox' checked={s.consent[k]} onChange={e=>dispatch({type:'consent',kind:k,granted:e.target.checked})}/></label>)}
    <Button variant='primary' disabled={!permitted(s)} onClick={()=>go('shots')}>下一步：选择历史脚本<ArrowRight/></Button></section>
    <section className='rv-box rv-note'><p className='rv-kicker'>VOICE / SAMPLE</p><h2>音色与口型</h2><p>分镜里能听到台词的示例读法。验证声音像不像本人、嘴形是否对齐，需要真实模型样片。</p>{s.consent.voice?<LocalVoice/>:<p className='rv-help'>开启音色使用后，可选录样。默认不申请麦克风权限。</p>}</section></aside></div>}
    {tab==='shots'&&<div className='rv-col'><section className='rv-box'><p className='rv-kicker'>LIBRARY / SAMPLE HISTORY</p><h2>选择历史脚本</h2><div className='rv-fields'><HistoryFields history={history} selectedHistoryId={script} setSelectedHistoryId={id=>{setScript(id);setVersion('')}} selectedSnapshots={choices} selectedSnapshotId={version} setSelectedSnapshotId={setVersion}/><Button variant='primary' disabled={!script||!permitted(s)} onClick={()=>dispatch({type:'create',script,version})}>{s.project?'按所选脚本重新开始':'创建演示项目'}</Button></div><p className='rv-help'>内置两份脚本；当前版本为列表首版。重新创建会替换本页分镜，不修改历史。{!permitted(s)&&' 请先开启两项演示同意。'}</p></section><Review key={s.project} s={s} dispatch={dispatch} onFinish={()=>go('jobs')}/></div>}
    {tab==='jobs'&&<Results s={s} back={()=>go('shots')}/>}
    <footer>3.0 ／ 本地交互演示<span>刷新即重置 · 非现场生成</span></footer></main></div>;
}
createRoot(document.getElementById('root')!).render(<Preview/>);

import { useEffect, useRef, useState } from 'react';
import { Mic, Square } from 'lucide-react';
import { Button } from '../src/components/ui/Button';

// 录样只在当前面板存活。撤回、切页、权限等待中离开均不得继续占用麦克风。
export function LocalVoice(){
  const [phase,setPhase]=useState<'idle'|'asking'|'recording'>('idle'),[url,setUrl]=useState(''),[error,setError]=useState('');
  const alive=useRef(true),rec=useRef<MediaRecorder|null>(null),stream=useRef<MediaStream|null>(null),file=useRef(''),timer=useRef(0);
  function stopTracks(){stream.current?.getTracks().forEach(t=>t.stop());stream.current=null;window.clearTimeout(timer.current);}
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;if(rec.current?.state==='recording')rec.current.stop();stopTracks();if(file.current)URL.revokeObjectURL(file.current);};},[]);
  async function start(){
    setError('');setPhase('asking');
    try {if(!navigator.mediaDevices?.getUserMedia||typeof MediaRecorder==='undefined')throw Error('unsupported');
      const input=await navigator.mediaDevices.getUserMedia({audio:true});if(!alive.current){input.getTracks().forEach(t=>t.stop());return;}
      stream.current=input;const writer=new MediaRecorder(input);rec.current=writer;const chunks:Blob[]=[];
      writer.ondataavailable=e=>{if(alive.current&&e.data.size)chunks.push(e.data)};
      writer.onstop=()=>{stopTracks();if(!alive.current)return;setPhase('idle');if(file.current)URL.revokeObjectURL(file.current);file.current=chunks.length?URL.createObjectURL(new Blob(chunks,{type:writer.mimeType})):'';setUrl(file.current);};
      writer.start();setPhase('recording');timer.current=window.setTimeout(()=>{if(writer.state==='recording')writer.stop()},30000);
    }catch{stopTracks();if(alive.current){setPhase('idle');setError('麦克风不可用或未获许可，可跳过录样继续演示。');}}
  }
  return <div className='rv-stack'><Button size='sm' disabled={phase==='asking'} onClick={()=>phase==='recording'?rec.current?.stop():void start()}>{phase==='recording'?<Square/>:<Mic/>}{phase==='asking'?'等待麦克风权限':phase==='recording'?'停止录样':'试录本机声音（可选）'}</Button>
    {url&&<audio aria-label='本机原声回听，非克隆' src={url} controls/>}<p className='rv-help'>最长 30 秒，只能回听原声；离开素材页即清除。分镜仍使用固定示例音色。</p>{error&&<p role='alert'>{error}</p>}</div>;
}

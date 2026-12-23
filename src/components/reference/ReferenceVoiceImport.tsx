import { useState } from 'react';
import { Upload, Scissors, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import type { ReferenceVideoAsset } from '../../types/referenceVideo';

export function ReferenceVoiceImport(props: {
  source?: ReferenceVideoAsset; disabled: boolean;
  onImport: () => void; onRemove: (asset: ReferenceVideoAsset) => void;
  onExtract: (asset: ReferenceVideoAsset, startMs: number, endMs: number) => void;
}) {
  const duration = (props.source?.durationMs || 0) / 1000;
  const [start,setStart] = useState('0'), [end,setEnd] = useState(String(Math.min(20,duration)));
  const startMs = Math.round(Number(start)*1000), endMs = Math.round(Number(end)*1000);
  const valid = start.trim() !== '' && end.trim() !== '' && Number.isFinite(startMs) && Number.isFinite(endMs) && startMs >= 0 && endMs <= (props.source?.durationMs || 0) && endMs-startMs >= 5000 && endMs-startMs <= 60000;
  return <div className='mt-4 space-y-3 rounded-md border p-3' data-reference-flow='voice-import'>
    <div className='flex flex-wrap items-center justify-between gap-2'><h3 className='text-sm font-medium'>导入声音（与参考视频分开）</h3><Button size='sm' variant='secondary' disabled={props.disabled} onClick={props.onImport}><Upload />导入录音 / MP4 提音</Button></div>
    <p className='text-xs leading-relaxed text-muted-foreground'>支持 WAV、MP3、M4A、MP4，单文件不超过 200 MB、最长 60 分钟。仅在本机选择并提取声音；不会把这个视频当作画面参考，也不会自动登记音色或收费。</p>
    {props.source && <div className='space-y-3'>
      <div className='flex min-w-0 items-center justify-between gap-2'><p className='min-w-0 break-all text-sm'>{props.source.name} · {duration.toFixed(1)} 秒</p><Button size='sm' variant='ghost' disabled={props.disabled} onClick={() => props.onRemove(props.source!)}><Trash2 />移除声音源</Button></div>
      <div className='flex flex-wrap items-end gap-3'>
        <label className='space-y-1 text-xs'><span className='block'>开始时间（秒）</span><input aria-label='提取声音开始时间' type='number' min='0' max={duration} step='0.1' value={start} disabled={props.disabled} onChange={e => setStart(e.target.value)} className='w-28 rounded-md border bg-background p-2 text-sm' /></label>
        <label className='space-y-1 text-xs'><span className='block'>结束时间（秒）</span><input aria-label='提取声音结束时间' type='number' min='0' max={duration} step='0.1' value={end} disabled={props.disabled} onChange={e => setEnd(e.target.value)} className='w-28 rounded-md border bg-background p-2 text-sm' /></label>
        <Button size='sm' disabled={props.disabled || !valid} onClick={() => props.onExtract(props.source!,startMs,endMs)}><Scissors />提取为录样并回听</Button>
      </div>
      <p className='text-xs text-muted-foreground'>请选择 5～60 秒，建议 10～20 秒。提取后统一为单声道 PCM 16 kHz WAV，在下方回听，满意后再点击“登记音色”。导入不会自动替换已登记的音色。</p>
    </div>}
  </div>;
}
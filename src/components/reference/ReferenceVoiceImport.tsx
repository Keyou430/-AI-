import { useEffect, useState } from 'react';
import { Upload, Scissors, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import type { ReferenceVideoAsset } from '../../types/referenceVideo';

export function ReferenceVoiceImport(props: {
  source?: ReferenceVideoAsset; sources?: ReferenceVideoAsset[]; disabled: boolean; nativeAudio?: boolean;
  onImport: () => void; onRemove: (asset: ReferenceVideoAsset) => void;
  onExtract: (asset: ReferenceVideoAsset, startMs: number, endMs: number) => void;
}) {
  const sources = props.sources || (props.source ? [props.source] : []);
  const [selectedId, setSelectedId] = useState('');
  const source = sources.find(asset => asset.id === selectedId) || sources.find(asset => asset.id === props.source?.id) || sources.at(-1);
  const duration = (source?.durationMs || 0) / 1000;
  const [start,setStart] = useState('0'), [end,setEnd] = useState(String(Math.min(20,duration)));
  // 切换或移除声音源后重置片段范围，避免把上一份文件的时间用于新文件。
  useEffect(() => { setStart('0'); setEnd(String(Math.min(20, duration))); }, [source?.id, duration]);
  const startMs = Math.round(Number(start)*1000), endMs = Math.round(Number(end)*1000);
  const valid = start.trim() !== '' && end.trim() !== '' && Number.isFinite(startMs) && Number.isFinite(endMs) && startMs >= 0 && endMs <= (source?.durationMs || 0) && endMs-startMs >= (props.nativeAudio ? 2000 : 5000) && endMs-startMs <= (props.nativeAudio ? 45000 : 60000);
  return <div className='mt-4 space-y-3 rounded-md border p-3' data-reference-flow='voice-import'>
    <div className='flex flex-wrap items-center justify-between gap-2'><h3 className='text-sm font-medium'>导入声音（与参考视频分开）</h3><Button size='sm' variant='secondary' disabled={props.disabled} onClick={props.onImport}><Upload />导入录音 / MP4 提音</Button></div>
    <p className='text-xs leading-relaxed text-muted-foreground'>可导入 WAV、MP3、M4A、MP4；2～45 秒且不超过 15 MiB 的 MP3 / WAV 可直接作为整片参考录样。仅在本机选择并提取声音；不会把这个视频当作画面参考，也不会自动登记音色或收费。</p>
    {sources.length > 1 && <label className='block space-y-1 text-xs'><span>已导入声音文件（可切换、逐个移除）</span><select aria-label='已导入声音文件' value={source?.id || ''} disabled={props.disabled} onChange={event => setSelectedId(event.target.value)} className='w-full rounded-md border bg-background p-2 text-sm'>{sources.map(asset => <option key={asset.id} value={asset.id}>{asset.name}{asset.status === 'failed' ? '（已失效）' : ''}</option>)}</select></label>}
    {source && <div className='space-y-3'>
      {source.status === 'failed' && <p role='status' className='text-xs text-amber-800'>文件已失效，可移除后重新导入；不会读取或提取此文件。</p>}
      <div className='flex min-w-0 items-center justify-between gap-2'><p className='min-w-0 break-all text-sm'>{source.name} · {duration.toFixed(1)} 秒</p><Button size='sm' variant='ghost' disabled={props.disabled} onClick={() => props.onRemove(source!)}><Trash2 />移除声音源</Button></div>
      <div className='flex flex-wrap items-end gap-3'>
        <label className='space-y-1 text-xs'><span className='block'>开始时间（秒）</span><input aria-label='提取声音开始时间' type='number' min='0' max={duration} step='0.1' value={start} disabled={props.disabled} onChange={e => setStart(e.target.value)} className='w-28 rounded-md border bg-background p-2 text-sm' /></label>
        <label className='space-y-1 text-xs'><span className='block'>结束时间（秒）</span><input aria-label='提取声音结束时间' type='number' min='0' max={duration} step='0.1' value={end} disabled={props.disabled} onChange={e => setEnd(e.target.value)} className='w-28 rounded-md border bg-background p-2 text-sm' /></label>
        <Button size='sm' disabled={props.disabled || source.status === 'failed' || !valid} onClick={() => props.onExtract(source!,startMs,endMs)}><Scissors />提取为录样并回听</Button>
      </div>
      <p className='text-xs text-muted-foreground'>{props.nativeAudio ? '本人出镜提取片段请选择 2～45 秒；作为整片参考声音，无需登记音色或生成试听。' : '提取片段请选择 5～60 秒，建议 10～20 秒；提取后可回听，再按需登记音色。'} 导入不会自动替换已登记的音色。</p>
    </div>}
  </div>;
}
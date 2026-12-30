import { Video, Upload, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { reportReferenceMediaFailure } from '../../services/referenceDiagnostics';
import { notifyError } from '../ui/Toast';
import type { ReferenceVideoAsset } from '../../types/referenceVideo';

export function ReferenceVideoReferences(props: {
  assets: ReferenceVideoAsset[]; disabled: boolean; supported: boolean;
  onImport: () => void; onRemove: (asset: ReferenceVideoAsset) => void; onPreview: (asset: ReferenceVideoAsset) => void;
}) {
  const usable = props.assets.filter(asset => asset.status !== 'failed');
  const seconds = usable.reduce((sum,asset) => sum+(asset.durationMs||0),0)/1000;
  return <section className='rounded-lg border bg-card p-4 md:p-5' aria-labelledby='reference-videos-title' data-reference-flow='video-reference'>
    <div className='flex flex-wrap items-center justify-between gap-3'><h2 id='reference-videos-title' className='flex items-center gap-2 font-semibold'><Video className='h-5 w-5' />独立参考视频（可选）</h2><Button size='sm' variant='secondary' disabled={props.disabled || usable.length >= 10} onClick={props.onImport}><Upload />添加参考视频</Button></div>
    <p className='mt-2 text-xs leading-relaxed text-muted-foreground'>用于动作、运镜等视频参考，不是音色录样，也不代替已确认的口播音轨。支持 MP4、MOV；最多 10 段，单段 2～45 秒，总时长不超过 45 秒，每个原文件不超过 200 MB，本机处理后合计不超过 200 MB。</p>
    <p className='mt-2 text-xs leading-relaxed text-muted-foreground'>先在本机校验并转为兼容 MP4（H.264、30 fps、常规按 720p 边界等比缩放，极宽/竖片保留至少 240 像素短边），可预览和移除。只有确认生成后才提交所需视频及其音轨；HappyWan 使用供应商私有临时存储，不经过鉴权服务器。仅添加有权使用的素材；不保证逐字口播或严格对口型。</p>
    <p className='mt-2 text-xs text-muted-foreground'>已选 {usable.length}/10 段 · {seconds.toFixed(1)}/45 秒；所有分镜共用这组参考视频。修改它们只撤销已有视频结果，不会撤销音频或画面确认。</p>
    {!props.supported && <p role='status' className='mt-3 rounded-md border border-amber-500/30 p-3 text-xs text-amber-800'>当前视频协议未启用参考视频适配。可以先在本机准备；带参考视频提交时会明确阻止，不会忽略素材或自动换供应商。当前已适配 HappyWan。</p>}
    <div className='mt-3 grid gap-3 md:grid-cols-2'>{props.assets.map((asset,index) => <article key={asset.id} className='min-w-0 space-y-2 rounded-md border p-3'>
      <p className='break-all text-sm'>视频{index+1} · {asset.name}</p><p className='text-xs text-muted-foreground'>{((asset.durationMs||0)/1000).toFixed(1)} 秒 · {asset.hasAudio ? '含音轨，提交时一并发送' : '无音轨'}</p>
      {asset.status === 'failed' && <p role='status' className='text-xs text-amber-800'>文件已失效，可移除后重新上传。</p>}
      {asset.status !== 'failed' && asset.previewUrl && <video aria-label={'参考视频'+(index+1)+'预览'} controls playsInline preload='metadata' src={asset.previewUrl} onError={event => {void reportReferenceMediaFailure('video',event.currentTarget.error?.code).then(notifyError);}} className='aspect-video w-full rounded-md bg-black' />}
      <div className='flex flex-wrap gap-2'>{asset.status !== 'failed' && !asset.previewUrl && <Button size='sm' variant='secondary' disabled={props.disabled} onClick={() => props.onPreview(asset)}>本机预览</Button>}<Button size='sm' variant='ghost' disabled={props.disabled} onClick={() => props.onRemove(asset)}><Trash2 />移除参考视频</Button></div>
    </article>)}</div>
  </section>;
}
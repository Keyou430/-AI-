import { useEffect, useState } from 'react';
import { AudioLines, Download, FileImage, Play, RefreshCw, WandSparkles } from 'lucide-react';
import { Button } from '../ui/Button';
import { reportReferenceMediaFailure } from '../../services/referenceDiagnostics';
import { notifyError } from '../ui/Toast';
import type { ReferenceVideoShot } from '../../types/referenceVideo';

export type ShotAction = 'shot.audio' | 'shot.frame' | 'shot.submit' | 'shot.poll' | 'shot.adopt' | 'shot.download';
export function referenceStatus(status?: ReferenceVideoShot['status']) {
  return ({ draft: '待准备', auditioning: '试镜中', queued: '已排队', processing: '生成中', ready: '待验收', failed: '失败', adopted: '已采用' })[status || 'draft'];
}

export function ReferenceShotCard({ shot, busy, canGenerate, onUpdate, onAction, onConfirm }: {
  shot: ReferenceVideoShot; busy: boolean; canGenerate: boolean;
  onUpdate: (shot: ReferenceVideoShot, dialogue: string) => void;
  onAction: (op: ShotAction, shot: ReferenceVideoShot) => void;
  onConfirm: (shot: ReferenceVideoShot, kind: 'audio' | 'frame') => void;
}) {
  const [dialogue, setDialogue] = useState(shot.dialogue || '');
  useEffect(() => setDialogue(shot.dialogue || ''), [shot.dialogue]);
  const inFlight = shot.status === 'queued' || shot.status === 'processing';
  const dirty = dialogue !== (shot.dialogue || '');
  const blocked = busy || inFlight;
  const generated = Boolean(shot.videoPreviewUrl && (shot.status === 'ready' || shot.status === 'adopted'));
  return <article className='rounded-lg border bg-card p-4' data-shot-id={shot.id}>
    <div className='flex flex-wrap items-center justify-between gap-3'><div><p className='text-xs text-muted-foreground'>第 {shot.shotNumber} 镜</p><h3 className='mt-1 font-medium'>{shot.title || shot.scene || '口播分镜'}</h3></div><span className='rounded-md bg-muted px-2 py-1 text-xs'>{referenceStatus(shot.status)}</span></div>
    <label className='mt-4 block text-xs text-muted-foreground'>台词（逐字核对，可编辑）<textarea aria-label={'第 ' + shot.shotNumber + ' 镜台词'} value={dialogue} maxLength={2000} disabled={blocked} onChange={event => setDialogue(event.target.value)} className='mt-1 min-h-24 w-full rounded-md border bg-background p-3 text-sm leading-relaxed disabled:opacity-50' /></label>
    {dirty && <div className='mt-2 flex flex-wrap items-center gap-3'><Button size='sm' disabled={blocked || !dialogue.trim()} onClick={() => onUpdate(shot, dialogue)}>保存台词</Button><p className='text-xs text-muted-foreground'>保存后需重新准备并确认音频与画面。</p></div>}
    <div className='mt-4 grid gap-3 md:grid-cols-2'>
      <section className='min-w-0 rounded-md border border-dashed p-3'><h4 className='flex items-center gap-2 text-sm font-medium'><AudioLines className='h-4 w-4' />口播音频</h4>
        {shot.audioPreviewUrl ? <audio aria-label={'第 ' + shot.shotNumber + ' 镜音频'} controls preload='metadata' src={shot.audioPreviewUrl} onError={event => { void reportReferenceMediaFailure('audio', event.currentTarget.error?.code).then(notifyError); }} className='mt-3 w-full' /> : <p className='mt-3 text-xs text-muted-foreground'>先用本人的音色准备台词，试听后单独确认。</p>}
        <div className='mt-3 flex flex-wrap gap-2'><Button size='sm' onClick={() => onAction('shot.audio', shot)} disabled={blocked || dirty || !canGenerate}><Play />{shot.audioPrepared ? '重做语音' : '试镜语音'}</Button><Button size='sm' onClick={() => onConfirm(shot, 'audio')} disabled={blocked || dirty || !shot.audioPrepared || !shot.audioPreviewUrl || shot.audioConfirmed}>{shot.audioConfirmed ? '音频已确认' : '确认音频'}</Button></div>
      </section>
      <section className='min-w-0 rounded-md border border-dashed p-3'><h4 className='flex items-center gap-2 text-sm font-medium'><FileImage className='h-4 w-4' />参考画面</h4>
        {shot.framePreviewUrl ? <img src={shot.framePreviewUrl} onError={() => { void reportReferenceMediaFailure('image').then(notifyError); }} alt={'第 ' + shot.shotNumber + ' 镜画面预览'} className='mt-3 aspect-video w-full rounded-md border object-contain' /> : <p className='mt-3 text-xs text-muted-foreground'>根据人像、背景和物品参考生成画面，核对后单独确认。</p>}
        <div className='mt-3 flex flex-wrap gap-2'><Button size='sm' onClick={() => onAction('shot.frame', shot)} disabled={blocked || dirty || !canGenerate}><FileImage />{shot.framePrepared ? '重做画面' : '试镜画面'}</Button><Button size='sm' onClick={() => onConfirm(shot, 'frame')} disabled={blocked || dirty || !shot.framePrepared || !shot.framePreviewUrl || shot.frameConfirmed}>{shot.frameConfirmed ? '画面已确认' : '确认画面'}</Button></div>
      </section>
    </div>
    <div className='mt-4 flex flex-wrap gap-2'><Button size='sm' variant='primary' onClick={() => onAction('shot.submit', shot)} disabled={blocked || dirty || generated || !canGenerate || !shot.audioConfirmed || !shot.frameConfirmed}><WandSparkles />提交本镜</Button>
      {inFlight && <Button size='sm' disabled={busy} onClick={() => onAction('shot.poll', shot)}><RefreshCw />刷新状态</Button>}
      {shot.status === 'ready' && <Button size='sm' disabled={busy} onClick={() => onAction('shot.adopt', shot)}>采用此镜</Button>}
      {generated && <Button size='sm' disabled={busy} onClick={() => onAction('shot.download', shot)}><Download />保存片段</Button>}
    </div>
    {shot.videoPreviewUrl && <div className='mt-4'><video aria-label={'第 ' + shot.shotNumber + ' 镜生成视频'} controls playsInline preload='metadata' src={shot.videoPreviewUrl} onError={event => { void reportReferenceMediaFailure('video', event.currentTarget.error?.code).then(notifyError); }} className='aspect-video w-full rounded-md border bg-black' /><p className='mt-2 text-xs text-muted-foreground'>请核对人物、台词与口型。保存时本地使用已确认口播音轨并添加 AI 标识，不会再次调用生成模型。</p></div>}
  </article>;
}

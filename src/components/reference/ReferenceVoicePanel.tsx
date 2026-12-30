import { useEffect, useState } from 'react';
import { ReferenceVoiceImport } from './ReferenceVoiceImport';
import { AudioLines, Mic, Square, Trash2 } from 'lucide-react';
import { Button } from '../ui/Button';
import { reportReferenceMediaFailure } from '../../services/referenceDiagnostics';
import { notifyError } from '../ui/Toast';
import type { ReferenceVideoAsset, ReferenceVideoVoice } from '../../types/referenceVideo';

export interface ReferenceVoicePreview { text: string; previewUrl: string }
interface ReferenceVoicePanelProps {
  onRenameRecording?: (asset: ReferenceVideoAsset, name: string) => Promise<boolean>;
  nativeAudio?: boolean; busy: boolean; recording: boolean; recordingMs: number; enrolled: boolean; canUseVoice: boolean;
  recordingAsset?: ReferenceVideoAsset; voicePreview?: ReferenceVoicePreview; voice?: ReferenceVideoVoice; onRefreshVoice?: () => void; onRecoverVoice?: () => void;
  onRecord: () => void; onEnroll: () => void; onPreview: (text: string) => void;
  voiceSource?: ReferenceVideoAsset; voiceSources?: ReferenceVideoAsset[]; recordingAssets?: ReferenceVideoAsset[]; onImportVoice?: () => void; onExtractVoice?: (asset: ReferenceVideoAsset, startMs: number, endMs: number) => void; onRemoveSource?: (asset: ReferenceVideoAsset) => void;
}

const RECORDING_SCRIPT = '大家好，今天我想和你分享一些实用的经验。选择适合自己的方法，认真做好每一个细节，复杂的事情也能变得简单。接下来，我们一起看看具体应该怎么做。';
const AUDITION_SCRIPT = '周末的阳光洒进窗边，我准备了一份新的分享。接下来，请跟随我的声音，看看今天有哪些值得关注的内容。';

export function ReferenceVoicePanel(props: ReferenceVoicePanelProps) {
  const [mode, setMode] = useState<'guided' | 'free'>('guided');
  const [reviewedId, setReviewedId] = useState('');
  const [selectedRecordingId, setSelectedRecordingId] = useState('');
  const [editingId, setEditingId] = useState(''), [draftName, setDraftName] = useState('');
  useEffect(() => { setSelectedRecordingId(''); }, [props.recordingAsset?.id]);
  const selectedRecording = props.recordingAssets?.find(asset => asset.id === selectedRecordingId) || props.recordingAsset;
  const [auditionText, setAuditionText] = useState(AUDITION_SCRIPT);
  const blocked = props.busy || props.recording;
  const ready = props.voice ? props.voice.status === 'ready' : props.enrolled;
  // 回听状态绑定具体录样；新录音不能继承上一段的回听标记。
  const reviewed = Boolean(props.recordingAsset && reviewedId === props.recordingAsset.id);
  // 编辑试听文字后隐藏旧音频，避免拿旧句子的声音误判新句子效果。
  const preview = ready && props.voicePreview?.text === auditionText.trim() ? props.voicePreview : undefined;

  return <section className='rounded-lg border bg-card p-4 md:p-5' aria-labelledby='reference-voice-title'>
    <h2 id='reference-voice-title' className='font-semibold'>我的音色</h2>
    <p className='mt-2 text-xs leading-relaxed text-muted-foreground'>建议自然朗读约 10～20 秒，保持环境安静、只录本人声音。</p>
    <div role='group' aria-label='录样方式' className='mt-3 flex flex-wrap gap-2'>
      {([['guided', '跟读参考文案'], ['free', '自由录制']] as const).map(([value, label]) => <button key={value} type='button' disabled={blocked} aria-pressed={mode === value} onClick={() => setMode(value)} className='rounded-md border px-3 py-2 text-sm aria-pressed:bg-foreground aria-pressed:text-card disabled:opacity-45'>{label}</button>)}
    </div>
    {mode === 'guided' ? <div className='mt-3 rounded-md border bg-muted/40 p-3' data-recording-guide>
      <p className='text-xs font-medium text-muted-foreground'>参考朗读文案（不要求逐字匹配）</p>
      <p className='mt-2 text-sm leading-relaxed'>{RECORDING_SCRIPT}</p>
    </div> : <p role='status' className='mt-3 rounded-md border border-dashed p-3 text-sm leading-relaxed'>可以自由说一段连贯、自然的话，不必照着固定文字读；不要加入背景音乐或其他人的声音。</p>}
    <div className='mt-3 flex flex-wrap items-center gap-3'>
      <Button size='sm' disabled={props.busy} variant={props.recording ? 'danger' : 'secondary'} onClick={props.onRecord}>{props.recording ? <Square /> : <Mic />}{props.recording ? '停止录音' : props.recordingAsset ? '重新录音' : props.nativeAudio ? '麦克风录音' : '麦克风录样'}</Button>
      <span className='text-xs tabular-nums text-muted-foreground'>{(props.recordingMs / 1000).toFixed(1)} / {props.nativeAudio ? '45.0' : '60.0'} 秒</span>
      {!props.nativeAudio && <Button size='sm' disabled={blocked || props.voice?.status === 'pending' || !props.canUseVoice || !reviewed} onClick={props.onEnroll}><AudioLines />登记音色</Button>}
      {!props.nativeAudio && ready && <span className='text-xs text-emerald-700'>音色已登记（已就绪）</span>}
      {!props.nativeAudio && props.voice && props.onRecoverVoice && <Button size='sm' variant='secondary' disabled={blocked} onClick={props.onRecoverVoice}>检查/恢复音色绑定</Button>}
    </div>
    {!props.nativeAudio && props.voice && props.voice.status !== 'ready' && <div role='status' className='mt-3 rounded-md border p-3'>
      <p className='text-sm'>{props.voice.status === 'pending' ? '音色部署中，请稍后刷新状态；请勿重复登记。' : '音色部署失败或不可用，请检查供应商状态后再操作。'}</p>
      {props.onRefreshVoice && <Button size='sm' variant='secondary' disabled={blocked || !props.canUseVoice} onClick={props.onRefreshVoice} className='mt-2'>刷新音色状态</Button>}
    </div>}
    {props.onImportVoice && props.onExtractVoice && props.onRemoveSource && <ReferenceVoiceImport nativeAudio={props.nativeAudio} key={props.voiceSource?.id || 'no-source'} source={props.voiceSource} sources={props.voiceSources} disabled={blocked} onImport={props.onImportVoice} onExtract={props.onExtractVoice} onRemove={props.onRemoveSource} />}
    {selectedRecording?.previewUrl && <div className='mt-3'>
      <audio key={selectedRecording.id} aria-label='本人录样回听' controls preload='metadata' src={selectedRecording.previewUrl} onError={event => { void reportReferenceMediaFailure('audio', event.currentTarget.error?.code).then(notifyError); }} onPlay={() => setReviewedId(selectedRecording?.id || '')} className='w-full' />
      {!props.nativeAudio && <p className='mt-2 text-xs text-muted-foreground'>{reviewed ? '已回听本次录样。' : '请先回听本次录样。'}</p>}
    </div>}
    {props.recordingAssets?.length && props.onRemoveSource ? <div className='mt-3 space-y-2 rounded-md border p-3' aria-label={props.nativeAudio ? '已保存音色' : '本机录样文件'}>
      <p className='text-sm font-medium'>{props.nativeAudio ? '已保存音色' : '本机录样文件'}</p>
      {props.recordingAssets.map(asset => <div key={asset.id} className='min-w-0 space-y-2'>
        <div className='flex min-w-0 flex-wrap items-center justify-between gap-2'>
          <button type='button' className='min-w-0 flex-1 break-all text-left text-xs underline' disabled={blocked || asset.status === 'failed'} onClick={() => setSelectedRecordingId(asset.id)}>{asset.name}{asset.status === 'failed' ? '（已失效）' : props.nativeAudio && asset.id === props.recordingAsset?.id ? '（当前音色）' : asset.id === selectedRecording?.id ? '（正在预览）' : ' · 预览'}</button>
          {props.nativeAudio && props.onRenameRecording && <Button size='sm' variant='ghost' disabled={blocked} aria-label={'重命名音色 ' + asset.name} onClick={() => { setEditingId(asset.id); setDraftName(asset.name); }}>重命名</Button>}
          <Button size='sm' variant='ghost' disabled={blocked} aria-label={'移除录样 ' + asset.name} onClick={() => props.onRemoveSource?.(asset)}><Trash2 />{props.nativeAudio ? '移除' : '移除录样'}</Button>
        </div>
        {editingId === asset.id && <form className='flex flex-wrap items-center gap-2' onSubmit={event => {
          event.preventDefault();
          if (blocked || !draftName.trim()) return;
          void props.onRenameRecording?.(asset, draftName).then(saved => { if (saved) setEditingId(''); });
        }}>
          <input aria-label='音色名称' value={draftName} maxLength={80} disabled={blocked} onChange={event => setDraftName(event.target.value)} className='min-w-0 flex-1 rounded-md border bg-background px-3 py-2 text-sm' />
          <Button type='submit' size='sm' disabled={blocked || !draftName.trim()}>保存名称</Button>
          <Button type='button' size='sm' variant='ghost' disabled={blocked} onClick={() => setEditingId('')}>取消</Button>
        </form>}
      </div>)}
    </div> : null}
    {!props.nativeAudio && ready && <div className='mt-4 space-y-2 border-t pt-4'>
      <label htmlFor='voice-audition-text' className='block text-sm font-medium'>换句试听音色</label>
      <p className='text-xs leading-relaxed text-muted-foreground'>建议使用录样中没说过的短句。生成试听可能收费。</p>
      <textarea id='voice-audition-text' maxLength={200} value={auditionText} disabled={blocked} onChange={event => setAuditionText(event.target.value)} className='min-h-24 w-full rounded-md border bg-background p-3 text-sm disabled:opacity-60' />
      <div className='flex flex-wrap items-center justify-between gap-2'><span className='text-xs text-muted-foreground'>{auditionText.length}/200</span><Button size='sm' disabled={blocked || !props.canUseVoice || !auditionText.trim()} onClick={() => props.onPreview(auditionText.trim())}><AudioLines />生成音色试听</Button></div>
      {preview && <audio aria-label='复刻音色试听' controls preload='metadata' src={preview.previewUrl} onError={event => { void reportReferenceMediaFailure('audio', event.currentTarget.error?.code).then(notifyError); }} className='w-full' />}
    </div>}
  </section>;
}

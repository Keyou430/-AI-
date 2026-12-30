import { useRef } from 'react';
import { UserRound, FileImage } from 'lucide-react';
import { Button } from '../ui/Button';
import { AssetGallery } from './ReferenceFields';
import { ReferenceVideoReferences } from './ReferenceVideoReferences';
import { ReferenceVoicePanel, type ReferenceVoicePreview } from './ReferenceVoicePanel';
import type { ReferenceVideoAsset, ReferenceVideoVoice } from '../../types/referenceVideo';

export function ReferenceAssetsPanel(props: {
  referenceAudioId?: string; onRenameRecording?: (asset: ReferenceVideoAsset, name: string) => Promise<boolean>;
  nativeAudio?: boolean; assets: ReferenceVideoAsset[]; busy: boolean; inFlight: boolean; configured: boolean;
  sceneGroup: string; setSceneGroup: (value: string) => void; recording: boolean; recordingMs: number; enrolled: boolean;
  onImportMedia: (kind: 'voiceSource' | 'referenceVideo') => void;
  onExtractVoice: (asset: ReferenceVideoAsset, startMs: number, endMs: number) => void; onPreviewMedia: (asset: ReferenceVideoAsset) => void;
  onFiles: (files: FileList | null, role: 'portrait' | 'background') => void;
  onRemove: (asset: ReferenceVideoAsset) => void; onRecord: () => void; onEnroll: () => void; onNext: () => void;
  voice?: ReferenceVideoVoice; onRefreshVoice?: () => void; onRecoverVoice?: () => void; voicePreview?: ReferenceVoicePreview; onVoicePreview: (text: string) => void;
}) {
  const portrait = useRef<HTMLInputElement>(null);
  const other = useRef<HTMLInputElement>(null);
  const portraits = props.assets.filter(asset => asset.role === 'portrait');
  const references = props.assets.filter(asset => asset.role === 'background');
  const recordings = props.assets.filter(asset => asset.role === 'recording' && ['audio/wav','audio/x-wav','audio/mpeg','audio/mp3'].includes(asset.type) && asset.status !== 'failed');
  const recording = recordings.find(asset => asset.id === props.referenceAudioId) || recordings.at(-1);
  const blocked = props.busy || props.inFlight || props.recording;
  return <div className='mx-auto max-w-5xl space-y-4'>
    <p className='rounded-md border bg-muted p-3 text-xs leading-relaxed text-muted-foreground'>人像、声音等素材仅在提交生成时按需发送给所选服务商。</p>
    <div className='grid gap-4 lg:grid-cols-2'>
      <section className='min-w-0 rounded-lg border bg-card p-4 md:p-5' aria-labelledby='portrait-area-title'><h2 id='portrait-area-title' className='flex items-center gap-2 font-semibold'><UserRound className='h-5 w-5' />人像区</h2><p className='mb-3 mt-2 text-xs text-muted-foreground'>上传本人正面及不同角度照片，可多选。第一张作为主形象参考。</p><Button size='sm' disabled={blocked} onClick={() => portrait.current?.click()}>选择本人图片</Button>
        <input ref={portrait} type='file' aria-label='上传人像参考图' data-reference-role='portrait' multiple accept='image/png,image/jpeg,image/webp' className='hidden' disabled={blocked} onChange={event => { props.onFiles(event.currentTarget.files, 'portrait'); event.currentTarget.value = ''; }} />
        <div className='mt-3'><AssetGallery assets={portraits} busy={blocked} onRemove={props.onRemove} />{!portraits.length && <p className='py-4 text-sm text-muted-foreground'>尚未上传人像。</p>}</div>
      </section>
      <section className='min-w-0 rounded-lg border bg-card p-4 md:p-5' aria-labelledby='other-reference-area-title'><h2 id='other-reference-area-title' className='flex items-center gap-2 font-semibold'><FileImage className='h-5 w-5' />其他参考图区</h2><p className='mb-3 mt-2 text-xs text-muted-foreground'>上传背景、物品或产品图片，可多选。</p>{!props.nativeAudio && <><label htmlFor='scene-group' className='block text-xs text-muted-foreground'>场景组（可选）</label><input id='scene-group' maxLength={100} value={props.sceneGroup} disabled={blocked} onChange={event => props.setSceneGroup(event.target.value)} placeholder='留空：全镜通用；填写后仅匹配同名场景' className='mb-3 mt-1 min-h-10 w-full rounded-md border bg-background px-3 text-sm' /></>}<Button size='sm' disabled={blocked} onClick={() => other.current?.click()}>选择其他参考图</Button>
        <input ref={other} type='file' aria-label='上传背景物品等参考图' data-reference-role='background' multiple accept='image/png,image/jpeg,image/webp' className='hidden' disabled={blocked} onChange={event => { props.onFiles(event.currentTarget.files, 'background'); event.currentTarget.value = ''; }} />
        <div className='mt-3'><AssetGallery assets={references} busy={blocked} onRemove={props.onRemove} />{!references.length && <p className='py-4 text-sm text-muted-foreground'>尚未上传背景或物品参考。</p>}</div>
      </section>
    </div>
    <p className='text-xs text-muted-foreground'>最多 50 张，每张不超过 30 MiB。支持 PNG、JPEG、WebP。</p>
    <ReferenceVideoReferences assets={props.assets.filter(asset => asset.role === 'referenceVideo')} disabled={blocked} onImport={() => props.onImportMedia('referenceVideo')} onRemove={props.onRemove} onPreview={props.onPreviewMedia} />
    <ReferenceVoicePanel nativeAudio={props.nativeAudio} onRenameRecording={props.onRenameRecording} voiceSource={props.assets.filter(asset => asset.role === 'voiceSource').at(-1)} voiceSources={props.assets.filter(asset => asset.role === 'voiceSource')} recordingAssets={props.assets.filter(asset => asset.role === 'recording')} onImportVoice={() => props.onImportMedia('voiceSource')} onExtractVoice={props.onExtractVoice} onRemoveSource={props.onRemove} busy={props.busy || props.inFlight} recording={props.recording} recordingMs={props.recordingMs} enrolled={props.enrolled} voice={props.voice} onRefreshVoice={props.onRefreshVoice} onRecoverVoice={props.onRecoverVoice} canUseVoice={props.configured} recordingAsset={recording} voicePreview={props.voicePreview} onRecord={props.onRecord} onEnroll={props.onEnroll} onPreview={props.onVoicePreview} />
    <Button variant='primary' disabled={props.busy || props.recording} onClick={props.onNext}>下一步：选择或粘贴脚本</Button>
  </div>;
}

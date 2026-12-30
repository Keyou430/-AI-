import { ReferenceProjectTimeline } from '../components/reference/ReferenceProjectTimeline';
import type { ReferenceCompletePlan, ReferenceProjectSettings, ReferenceSpeechRate } from '../types/referenceProject';
import { useEffect, useMemo, useRef, useState } from 'react';
import { estimateReferenceNarrationTiming } from '../../electron/shared/referenceNarrationTiming';
import { getReferenceVideoCapabilities, REFERENCE_IMAGE_MAX_BYTES, REFERENCE_IMAGE_MAX_COUNT } from '../../electron/shared/referenceVideoCapabilities';
import { CircleAlert, Download, RefreshCw, WandSparkles } from 'lucide-react';
import { Button } from '../components/ui/Button';
import { notifyError } from '../components/ui/Toast';
import { ReferenceTabs, ScriptSourceFields } from '../components/reference/ReferenceFields';
import { ReferenceAssetsPanel } from '../components/reference/ReferenceAssetsPanel';
import type { ReferenceVoicePreview } from '../components/reference/ReferenceVoicePanel';
import { useAppStore } from '../store/useAppStore';
import { reportReferenceFailure, reportReferenceMediaFailure } from '../services/referenceDiagnostics';
import type { ReferenceScriptSource, ReferenceVideoAsset, ReferenceVideoOp, ReferenceVideoProject, ReferenceVideoProjectHistoryItem, ReferenceVideoResponse, ReferenceVideoVoice, ReferenceVoiceBinding } from '../types/referenceVideo';

interface HistoryItem { id: string; scriptId?: string; title?: string; snapshots?: { id: string; title?: string }[]; versions?: { id: string; title?: string }[] }
interface StateData { hasRunningTask?: boolean; hasUnconfirmedRequest?: boolean; activeProjectId?: string | null; configured: boolean; completeConfigured?: boolean; serviceError?: string; configurationIssues?: string[]; videoRiskRequired?: boolean; referenceVideoSupported?: boolean; models?: Record<string, string>; assets?: ReferenceVideoAsset[]; voice?: ReferenceVideoVoice; project?: ReferenceVideoProject | null }
const DEFAULT_REFERENCE_SETTINGS: ReferenceProjectSettings = { aspectRatio: '9:16', resolution: '720P', subtitles: true, durationMode: 'auto', durationSec: -1, subtitleKeywords: [], speechRate: 'normal' };
const SPEECH_RATE_LABELS: Record<ReferenceSpeechRate,string> = {slow:'较慢',normal:'标准',fast:'较快'};
const MAX_RECORDING_MS = 45_000;

export function parseNativeSubtitleKeywords(value: string): string[] {
  const controls = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(31) + String.fromCharCode(127) + ']');
  const keywords: string[] = [];
  let budget = 0;
  for (const rawKeyword of value.split(/[，,、\n]/)) {
    const keyword = rawKeyword.trim();
    if (!keyword || keywords.includes(keyword)) continue;
    if (controls.test(keyword)) throw new Error('字幕重点词不能包含控制字符');
    budget += JSON.stringify(keyword).length + 1;
    if (budget > 25000) throw new Error('字幕重点词总长度超过提示词预算，请精简');
    keywords.push(keyword);
  }
  return keywords;
}

async function callReferenceVideo<T>(op: ReferenceVideoOp, payload: Record<string, unknown> = {}): Promise<T> {
  if (!window.electronAPI?.referenceVideo) throw new Error('桌面桥接未配置，无法使用参考生视频。');
  const response = await window.electronAPI.referenceVideo({ op, ...payload }) as ReferenceVideoResponse<T>;
  if (!response?.success || response.data === undefined) throw Object.assign(new Error(response?.error || '参考生视频操作失败。'), { operationId: response?.operationId, code: response?.errorCode });
  return response.data;
}

async function toBase64(data: Blob) {
  const bytes = new Uint8Array(await data.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 1) binary += String.fromCharCode(bytes[index]);
  return btoa(binary);
}

function encodeWav(samples: Float32Array, sampleRate: number) {
  const targetRate = 16000, ratio = sampleRate / targetRate;
  const length = Math.max(1, Math.round(samples.length / ratio));
  const buffer = new ArrayBuffer(44 + length * 2), view = new DataView(buffer);
  const write = (offset: number, value: string) => [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
  write(0, 'RIFF'); view.setUint32(4, 36 + length * 2, true); write(8, 'WAVE'); write(12, 'fmt ');
  view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, targetRate, true); view.setUint32(28, targetRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  write(36, 'data'); view.setUint32(40, length * 2, true);
  for (let index = 0; index < length; index++) { const sample = Math.max(-1, Math.min(1, samples[Math.min(samples.length - 1, Math.round(index * ratio))] || 0)); view.setInt16(44 + index * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true); }
  return new Blob([buffer], { type: 'audio/wav' });
}

export function ReferenceVideoView() {
  const [tab, setTab] = useState<'setup' | 'shots' | 'jobs'>('setup');
  const [configured, setConfigured] = useState(false), [videoRiskRequired, setVideoRiskRequired] = useState(false);
  const [completeConfigured,setCompleteConfigured] = useState(false);
  const [referenceAudioId,setReferenceAudioId] = useState('');
  const [settings,setSettings] = useState<ReferenceProjectSettings>(DEFAULT_REFERENCE_SETTINGS);
  const [subtitleKeywordsText, setSubtitleKeywordsText] = useState(() => DEFAULT_REFERENCE_SETTINGS.subtitleKeywords?.join('、') || '');
  const previewTask = useRef('');
  const [referenceVideoSupported, setReferenceVideoSupported] = useState(false);
  const [stateChecked, setStateChecked] = useState(false), [serviceError, setServiceError] = useState(''), [configurationIssues, setConfigurationIssues] = useState<string[]>([]);
  const [assets, setAssets] = useState<ReferenceVideoAsset[]>([]);
  const [videoModel, setVideoModel] = useState('');
  const [voice, setVoice] = useState<ReferenceVideoVoice>(), [project, setProject] = useState<ReferenceVideoProject | null>(null);
  // 状态恢复仍用于任务/成片；只有明确选定的项目可以回填台词编辑区。
  const [dialogueProjectId,setDialogueProjectId] = useState<string | null>(null);
  const [projectHistory, setProjectHistory] = useState<ReferenceVideoProjectHistoryItem[]>([]), [showProjectHistory, setShowProjectHistory] = useState(false);
  const [hasRunningTask, setHasRunningTask] = useState(false), [hasUnconfirmedRequest, setHasUnconfirmedRequest] = useState(false);
  const projectEpoch = useRef(0);
  const enrolled = voice?.status === 'ready';
  const [history, setHistory] = useState<HistoryItem[]>([]), [source, setSource] = useState<ReferenceScriptSource>('history');
  const [selectedHistoryId, setSelectedHistoryId] = useState(''), [selectedSnapshotId, setSelectedSnapshotId] = useState('');
  const [pastedText, setPastedText] = useState(''), [pastedTitle, setPastedTitle] = useState(''), [sceneGroup, setSceneGroup] = useState('');
  const [busy, setBusy] = useState(''), [error, setError] = useState(''), [notice, setNotice] = useState(''), [previewUrl, setPreviewUrl] = useState('');
  const [recording, setRecording] = useState(false), [recordingMs, setRecordingMs] = useState(0);
  const [voiceAudition, setVoiceAudition] = useState<ReferenceVoicePreview>();
  const openSettings = useAppStore(state => state.setActiveNav);
  const busyRef = useRef(false), mounted = useRef(true);
  const contextRef = useRef<AudioContext | null>(null), streamRef = useRef<MediaStream | null>(null), processorRef = useRef<ScriptProcessorNode | null>(null);
  const samplesRef = useRef<Float32Array[]>([]), startedAt = useRef(0), recordingTimer = useRef<number | null>(null);
  const selectedHistory = history.find(item => item.id === selectedHistoryId);
  const snapshots = selectedHistory?.snapshots || selectedHistory?.versions || [];
  const activeConfigured = completeConfigured;
  const referenceRecordings=assets.filter(a=>a.role==='recording'&&a.status!=='failed'&&['audio/wav','audio/x-wav','audio/mpeg','audio/mp3'].includes(a.type));
  const referenceAudio=referenceRecordings.find(a=>a.id===referenceAudioId)||referenceRecordings.at(-1);
  const canGenerate = activeConfigured && Boolean(referenceAudio) && assets.some(a=>a.role==='portrait'&&a.status!=='failed');
  const inFlight = project?.task?.status==='running' || project?.shots.some(shot => shot.status === 'queued' || shot.status === 'processing') === true;
  const generatedReady=Boolean(project?.generatedVideoCount);
  const savedDialogue = project && dialogueProjectId===project.id ? (project?.dialogueText ?? (project?.shots || []).map(shot=>(shot.dialogue || '').trim().replace(/^口播[：:]\s*/, '').trim()).filter(line=>line && !line.startsWith('仅环境音')).join('\n')) : '';
  const [dialogueDraft,setDialogueDraft] = useState('');
  const dialogueDirty = dialogueDraft!==savedDialogue;
  const dialogueLocked = Boolean(project && dialogueProjectId === project.id && (project.task || inFlight || generatedReady));
  const currentDialogue = project && dialogueProjectId === project.id ? dialogueDraft : source === 'text' ? pastedText : '';
  const narrationTiming = useMemo(()=>estimateReferenceNarrationTiming(currentDialogue,settings.speechRate??'normal'),[currentDialogue,settings.speechRate]);
  const capabilities = getReferenceVideoCapabilities(videoModel, settings.resolution);

  // 草稿留在页面状态中，切换素材/导出页签不丢字；仅换项目或服务器正文改变时同步。
  useEffect(()=>{setDialogueDraft(savedDialogue);},[project?.id,savedDialogue]);

  async function run(label: string, action: () => Promise<void>) {
    // 同步门闩阻止快速双击在 React 更新按钮状态前重复发起收费请求。
    if (busyRef.current) return;
    busyRef.current = true; setBusy(label); setError(''); setNotice('');
    try { await action(); } catch (cause) { const message = await reportReferenceFailure(label, cause); if (mounted.current) { setError(message); notifyError(message); } }
    finally { busyRef.current = false; if (mounted.current) setBusy(''); }
  }

  async function hydrateAssets(items: ReferenceVideoAsset[]) {
    return Promise.all(items.map(async asset => {
      if (asset.status === 'failed') return {...asset,previewUrl:undefined};
      const previous = assets.find(item => item.id === asset.id && item.status !== 'failed');
      if (previous?.previewUrl) return {...asset,previewUrl:previous.previewUrl};
      if (asset.previewUrl || !['portrait', 'background', 'recording'].includes(asset.role)) return asset;
      const result = await callReferenceVideo<{ asset: ReferenceVideoAsset }>('asset.preview', { assetId: asset.id });
      return { ...asset, ...result.asset, previewUrl: result.asset.previewUrl };
    }));
  }

  async function syncState() {
    const data = await callReferenceVideo<StateData>('state',{mode:'single-pass'});
    const nextAssets = await hydrateAssets(data.assets || []);
    if (!mounted.current) return;
    setStateChecked(true); setServiceError(data.serviceError || ''); setConfigurationIssues((data.configurationIssues || []).filter(value => typeof value === 'string'));
    setCompleteConfigured(data.completeConfigured===true && !data.serviceError);
    setConfigured(data.configured === true && !data.serviceError); setVideoRiskRequired(data.videoRiskRequired === true);
    setReferenceVideoSupported(data.referenceVideoSupported === true);
    setVideoModel(data.models?.video || ''); setAssets(nextAssets); setVoice(data.voice?.voiceId ? data.voice : undefined); setProject(data.project || null);
    setHasRunningTask(data.hasRunningTask === true); setHasUnconfirmedRequest(data.hasUnconfirmedRequest === true);
    if (!data.voice?.voiceId || data.voice.status !== 'ready') setVoiceAudition(undefined);

  }

  useEffect(() => { mounted.current = true; void run('state', syncState); return () => { mounted.current = false; void stopRecording(true); }; }, []);
  const confirmCost = (action: string) => window.confirm(action + '可能产生非零费用，无法在此准确估价，具体金额由所选服务商决定。确认继续？');

  function importImages(selection: FileList | null, role: 'portrait' | 'background') {
    const files = Array.from(selection || []); if (!files.length) return;
    void run('assets.import', async () => {
      const references = assets.filter(asset => asset.role === 'portrait' || asset.role === 'background');
      if (references.length + files.length > REFERENCE_IMAGE_MAX_COUNT) throw new Error(`参考图片最多 ${REFERENCE_IMAGE_MAX_COUNT} 张`);
      if (files.some(file => !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > REFERENCE_IMAGE_MAX_BYTES)) throw new Error('请选择不超过 30 MiB 的 PNG、JPEG 或 WebP 图片');
      const payload = await Promise.all(files.map(async (file, index) => ({ name: file.name, type: file.type, size: file.size, data: await toBase64(file), role, sceneGroup: role === 'background' ? sceneGroup.trim() || undefined : undefined, isPrimary: role === 'portrait' && !references.some(asset => asset.isPrimary) && index === 0 })));
      const data = await callReferenceVideo<{ assets: ReferenceVideoAsset[]; project?: ReferenceVideoProject | null }>('assets.import', { files: payload, role });
      setAssets(await hydrateAssets(data.assets)); if (data.project !== undefined) setProject(data.project); setPreviewUrl(''); setNotice(role === 'portrait' ? '人像参考图已保存。' : '其他参考图已保存。');
    });
  }
  function importMedia(kind: 'voiceSource' | 'referenceVideo') { void run('assets.media.import', async () => {
    const data = await callReferenceVideo<{canceled?: boolean}>('assets.media.import',{kind});
    if (data.canceled) {setNotice('已取消选择。');return;}
    await syncState(); setPreviewUrl('');
    setNotice(kind === 'voiceSource' ? '声音素材已导入。' : '参考视频已导入。');
  }); }
  function extractVoice(asset: ReferenceVideoAsset, startMs: number, endMs: number) { void run('assets.voice.extract', async () => {
    const data = await callReferenceVideo<{ asset: ReferenceVideoAsset }>('assets.voice.extract',{assetId:asset.id,startMs,endMs});
    setVoiceAudition(undefined); await syncState();
    if (!mounted.current) return;
    // 只切换本地参考声音，不调用云端音色登记。
    setReferenceAudioId(data.asset.id);
    setNotice('录样已提取并设为当前参考声音。');
  }); }
  function previewReferenceMedia(asset: ReferenceVideoAsset) { void run('asset.preview', async () => {
    const data = await callReferenceVideo<{asset:ReferenceVideoAsset}>('asset.preview',{assetId:asset.id});
    if (!data.asset?.previewUrl || data.asset.type !== 'video/mp4') throw new Error('本地参考视频预览无效');
    setAssets(items => items.map(item => item.id === asset.id ? {...item,previewUrl:data.asset.previewUrl} : item));
  }); }

  function removeAsset(asset: ReferenceVideoAsset) { void run('assets.remove', async () => { const data = await callReferenceVideo<{ assets: ReferenceVideoAsset[]; project?: ReferenceVideoProject | null }>('assets.remove', { assetId: asset.id }); setAssets(await hydrateAssets(data.assets)); if (data.project !== undefined) setProject(data.project); setPreviewUrl(''); setNotice('素材已移除。'); }); }

  async function stopRecording(discard = false) {
    const context = contextRef.current, stream = streamRef.current, processor = processorRef.current;
    if (!context && !stream) return;
    const sampleRate = context?.sampleRate || 48000;
    contextRef.current = null; streamRef.current = null; processorRef.current = null;
    processor?.disconnect(); if (processor) processor.onaudioprocess = null; stream?.getTracks().forEach(track => track.stop());
    if (recordingTimer.current !== null) { window.clearInterval(recordingTimer.current); recordingTimer.current = null; }
    if (context) await context.close().catch(() => {});
    if (mounted.current) { setRecording(false); setRecordingMs(0); }
    const samples = samplesRef.current; samplesRef.current = [];
    if (discard || !mounted.current) return;
    await run('assets.record', async () => {
      const length = samples.reduce((sum, chunk) => sum + chunk.length, 0); if (!length) throw new Error('未录到声音，请检查麦克风后重试');
      const joined = new Float32Array(length); let offset = 0; for (const chunk of samples) { joined.set(chunk, offset); offset += chunk.length; }
      const wav = encodeWav(joined, sampleRate); if (wav.size > 10 * 1024 * 1024) throw new Error('录音超过 10 MB，请缩短后重录');
      await callReferenceVideo('assets.record', { data: await toBase64(wav), durationMs: Math.min(Date.now() - startedAt.current, MAX_RECORDING_MS), mimeType: 'audio/wav', sampleRate: 16000, channels: 1 });
      setVoiceAudition(undefined); await syncState(); setNotice('本人录样已保存。');
    });
  }
  function startRecording() { void run('recording.start', async () => {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前环境不支持麦克风录音');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); streamRef.current = stream;
      if (!mounted.current) { stream.getTracks().forEach(track => track.stop()); streamRef.current = null; return; }
      const context = new AudioContext(); contextRef.current = context;
      const input = context.createMediaStreamSource(stream), processor = context.createScriptProcessor(4096, 1, 1); processorRef.current = processor;
      samplesRef.current = []; startedAt.current = Date.now(); processor.onaudioprocess = event => samplesRef.current.push(new Float32Array(event.inputBuffer.getChannelData(0))); input.connect(processor); processor.connect(context.destination); setRecording(true); setRecordingMs(0);
      recordingTimer.current = window.setInterval(() => { const elapsed = Date.now() - startedAt.current; setRecordingMs(elapsed); if (elapsed >= MAX_RECORDING_MS) void stopRecording(); }, 250);
    } catch (cause) { await stopRecording(true); throw cause; }
  }); }
  function enrollVoice() { void run('voice.enroll', async () => { const asset = assets.filter(item => item.role === 'recording' && item.type === 'audio/wav' && item.status !== 'failed').at(-1); if (!asset) throw new Error('请先录制本人声音'); if (!confirmCost('登记音色')) return; const data = await callReferenceVideo<{ voice: ReferenceVideoVoice; warning?: string }>('voice.enroll', { assetId: asset.id, requestId: 'voice-' + Date.now(), costConfirmed: true }); setVoice(data.voice); setVoiceAudition(undefined); setNotice(data.warning || (data.voice.status === 'ready' ? '本人音色已就绪，可先换句试听，再继续制作。' : data.voice.status === 'failed' ? '音色部署失败，请检查供应商状态。' : '音色仍在部署中，请稍后刷新音色状态；不要重复登记。')); }); }

  function recoverVoice() { void run('voice.recover', async () => {
    if (!voice) throw new Error('请选择已有音色。');
    const binding = await callReferenceVideo<ReferenceVoiceBinding>('voice.binding');
    if (!binding.missing) { setNotice('历史音色绑定仍然可用，无需恢复；本次仅检查本机记录，未查询供应商。'); return; }
    if (!binding.canRecover || !binding.candidate) throw new Error(binding.reason || '请先恢复原供应商配置，再检查音色绑定。');
    const candidate = binding.candidate;
    // 显示实际候选接口，用户确认原账号/空间/地域后才能发送旧音色编号；绝不在报错或重启时自动改绑。
    const confirmed = window.confirm(['请确认以下配置属于创建该音色的原账号、业务空间和地域；不确定请取消。', '接口：' + candidate.endpoint, '模型：' + candidate.model, '仅向该接口发送已有音色编号查询详情，目标模型核验通过后才恢复绑定。不会重新登记或合成，也不会重发历史任务。'].join(String.fromCharCode(10)));
    if (!confirmed) { setNotice('已取消，未查询供应商，未更改音色绑定。'); return; }
    const data = await callReferenceVideo<{ voice: ReferenceVideoVoice }>('voice.recover', { voiceId: binding.voiceId, previousProfileId: binding.previousProfileId, candidateProfileId: candidate.profileId, confirmed: true });
    setVoice(data.voice); setVoiceAudition(undefined);
    setNotice(data.voice.status === 'ready' ? '旧音色绑定已核验并恢复，可重新点击生成试听或准备口播（生成仍需单独确认费用）。本次未重新登记或合成。' : data.voice.status === 'pending' ? '绑定已核验恢复，音色仍在部署中；请稍后刷新状态，不要重复登记。' : '绑定已核验恢复，但供应商音色状态为不可用；已禁止试听，请在原供应商检查状态。');
  }); }

  function refreshVoice() { void run('voice.status', async () => {
    const data = await callReferenceVideo<{ voice: ReferenceVideoVoice }>('voice.status'); setVoice(data.voice);
    if (data.voice.status !== 'ready') setVoiceAudition(undefined);
    setNotice(data.voice.status === 'ready' ? '音色已就绪，可以换句试听或准备口播。' : data.voice.status === 'failed' ? '音色部署失败或不可用，请检查供应商状态。' : '音色仍在部署中，请稍后再次刷新；本次未重新登记。');
  }); }

  function previewVoice(value: string) { void run('voice.preview', async () => {
    const text = value.trim();
    if (!enrolled) throw new Error('请先登记本人音色');
    if (!text || text.length > 200) throw new Error('试听文案须为 1～200 字');
    if (!confirmCost('生成音色试听')) { setNotice('已取消音色试听，未发起收费请求。'); return; }
    setVoiceAudition(undefined);
    const data = await callReferenceVideo<{ asset: ReferenceVideoAsset }>('voice.preview', { text, requestId: 'voice-preview-' + Date.now(), costConfirmed: true });
    if (!data.asset?.previewUrl || !data.asset.type?.startsWith('audio/')) throw new Error('音色服务未返回可回听的音频');
    setVoiceAudition({ text, previewUrl: data.asset.previewUrl });
    setNotice('音色试听已生成。请判断是否像本人；不满意可重新录音并登记，视频脚本不会被修改。');
  }); }

  function prepareScriptSelection() {
    if(dialogueDirty && project && !dialogueLocked && !window.confirm('切换脚本将放弃当前台词修改，继续吗？'))return false;
    setDialogueProjectId(null);return true;
  }

  function loadHistory() { void run('history.list', async () => { const data = await callReferenceVideo<{ items: HistoryItem[] }>('history.list', { limit: 50 }); setHistory(data.items); setNotice(data.items.length ? '历史脚本已加载。' : '当前账号没有历史脚本，可直接粘贴内容。'); }); }
  function createProject() { void run('project.create', async () => {
    const scriptId = selectedHistory?.scriptId || selectedHistory?.id;
    if (source === 'history' && !scriptId) throw new Error('请选择历史脚本，或切换到直接粘贴脚本');
    if (source === 'text' && !pastedText.trim()) throw new Error('请粘贴你准备好的口播内容');
    const data = await callReferenceVideo<{ project: ReferenceVideoProject }>('project.create', source === 'text' ? { source, content: pastedText, title: pastedTitle.trim() || undefined } : { source, scriptId, snapshotId: selectedSnapshotId || undefined, title: selectedHistory?.title });
    setProject(data.project); setDialogueProjectId(data.project.id); setPreviewUrl(''); setNotice('项目已保存。仅将完整台词按顺序合并为一份提示词，只生成一份视频，无需逐镜确认。');
  }); }
  function previewProject() { const selected=project; if(!selected)return; const epoch=projectEpoch.current; void run('project.preview',async()=>{const data=await callReferenceVideo<{previewUrl:string}>('project.preview',{projectId:selected.id,generated:true});if(epoch!==projectEpoch.current)return;setPreviewUrl(data.previewUrl);setNotice('正在预览已下载的原视频，不调用模型、不拼接。');}); }
  function loadProjectHistory() { void run('project.list',async()=>{const data=await callReferenceVideo<{projects:ReferenceVideoProjectHistoryItem[];activeProjectId:string|null;hasRunningTask:boolean;hasUnconfirmedRequest:boolean}>('project.list');setProjectHistory(data.projects);setHasRunningTask(data.hasRunningTask);setHasUnconfirmedRequest(data.hasUnconfirmedRequest);setShowProjectHistory(true);}); }
  function selectProject(projectId:string) { if(busyRef.current||recording)return; if(dialogueDirty && !window.confirm('台词有未保存修改，切换项目将放弃这些修改，继续吗？'))return; void run('project.select',async()=>{const epoch=++projectEpoch.current;const data=await callReferenceVideo<{project:ReferenceVideoProject|null;activeProjectId:string|null;hasRunningTask:boolean;hasUnconfirmedRequest:boolean}>('project.select',{projectId});if(epoch!==projectEpoch.current)return;setProject(data.project);setDialogueProjectId(data.project?.id??null);setHasRunningTask(data.hasRunningTask);setHasUnconfirmedRequest(data.hasUnconfirmedRequest);setPreviewUrl('');previewTask.current='';setShowProjectHistory(false);setTab(data.project?.generatedVideoCount ? 'jobs' : 'shots');}); }
  function startNewProject() { if(busyRef.current||recording)return; if(!window.confirm('新建任务会清空未保存的当前编辑上下文（台词来源、历史选择、当前计划、关键词、错误与预览）。旧任务和已生成视频会保留，不会取消供应商任务。已有素材与音色会保留。继续吗？'))return; void run('project.new',async()=>{const epoch=++projectEpoch.current;const data=await callReferenceVideo<{project:null;activeProjectId:string|null;hasRunningTask:boolean;hasUnconfirmedRequest:boolean}>('project.new',{acknowledgeActiveTasks:true});if(epoch!==projectEpoch.current)return;setProject(null);setDialogueProjectId(null);setSource('history');setSelectedHistoryId('');setSelectedSnapshotId('');setPastedText('');setPastedTitle('');setSettings(DEFAULT_REFERENCE_SETTINGS);setSubtitleKeywordsText('');setError('');setNotice('');setPreviewUrl('');previewTask.current='';setTab('shots');setShowProjectHistory(false);setHasRunningTask(data.hasRunningTask);setHasUnconfirmedRequest(data.hasUnconfirmedRequest);}); }
  function exportProject() { void run('project.export',async()=>{const data=await callReferenceVideo<{download?:string;downloads?:string[];canceled?:boolean}>('project.export',{projectId:project?.id,format:'mp4',generated:true});if(data.canceled)setNotice('已取消保存，任务与原文件保持不变。');else if(data.download)setNotice('已保存'+(data.downloads?.length||1)+'个视频：'+data.download);else throw new Error('未返回保存位置，不能确认成功');}); }
  function saveFullDialogue() {void run('project.dialogue.update',async()=>{
    if(!project || dialogueProjectId!==project.id)throw new Error('请选择脚本并保存口播项目，或打开历史任务');
    if(dialogueLocked)throw new Error('已提交任务的台词只读，请新建任务后编辑');
    if(!dialogueDraft.trim() || dialogueDraft.trim().length>10000)throw new Error('完整台词须为1～10000字');
    const data=await callReferenceVideo<{project:ReferenceVideoProject}>('project.dialogue.update',{projectId:project.id,dialogueText:dialogueDraft});
    setProject(data.project);setPreviewUrl('');setNotice('完整台词已保存。生成时仅使用修改后的台词，工作台原稿保持不变。');
  });}

  async function refreshCompleteProject() {
    if(!project)return;const data=await callReferenceVideo<{project:ReferenceVideoProject}>('project.status',{projectId:project.id});
    if(mounted.current)setProject(data.project);
  }
  function generateComplete() {
    // 已提交项目严禁再次规划/提交，避免变更任何已确认任务快照。
    if (project?.task || inFlight || generatedReady) { setNotice('当前任务已提交或已有成片，台词与任务快照保持不变；请新建任务后再生成。'); return; }
    void run('project.start', async () => {
      let targetProject = project && dialogueProjectId === project.id ? project : null;
      let dialogue = targetProject ? dialogueDraft : source === 'text' ? pastedText : '';
      if (!targetProject && source === 'history') {
        const scriptId = selectedHistory?.scriptId || selectedHistory?.id;
        if (!scriptId) throw new Error('请选择历史脚本，或切换到直接粘贴脚本');
        const loaded = await callReferenceVideo<{ project: ReferenceVideoProject }>('project.create', {
          source: 'history', scriptId, snapshotId: selectedSnapshotId || undefined, title: selectedHistory?.title
        });
        targetProject = loaded.project;
        dialogue = loaded.project.dialogueText ?? (loaded.project.shots || []).map(shot => (shot.dialogue || '').trim().replace(/^口播[：:]\s*/, '').trim()).filter(line => line && !line.startsWith('仅环境音')).join('\n');
        setProject(loaded.project); setDialogueProjectId(loaded.project.id); setDialogueDraft(dialogue);
      }
      if (!dialogue.trim() || dialogue.trim().length > 10000) throw new Error('完整台词须为1～10000字');

      const nativeSubtitleKeywords = settings.subtitles === false ? [] : parseNativeSubtitleKeywords(subtitleKeywordsText);
      const finalSettings: ReferenceProjectSettings = {
        ...settings,
        durationMode: settings.durationMode === 'manual' ? 'manual' : 'auto',
        durationSec: settings.durationMode === 'manual' ? settings.durationSec : -1,
        subtitleKeywords: nativeSubtitleKeywords
      };
      const referenceCount = assets.filter(a => a.role === 'referenceVideo' && a.status !== 'failed').length;
      if (referenceCount && !referenceVideoSupported) throw Object.assign(new Error('当前视频协议未适配参考视频，请移除参考视频或明确选择已适配协议；不会忽略素材或自动换供应商。'), { code: 'REFERENCE_VIDEO_UNSUPPORTED' });
      const actualTiming = estimateReferenceNarrationTiming(dialogue, finalSettings.speechRate ?? 'normal');
      const durationText = finalSettings.durationMode === 'manual' ? `${finalSettings.durationSec} 秒手动时长` : '模型智能时长';
      const message = [
        `即将生成一条整片：${finalSettings.aspectRatio} / ${finalSettings.resolution} / ${durationText}`,
        `口播时长估算约 ${actualTiming.recommendedDurationSec} 秒（仅供参考，不会阻止提交）。`,
        `将使用 ${dialogue.trim().length} 字台词、${referenceAudio?.name || '所选参考声音'} 与 ${assets.filter(a => a.role === 'portrait' && a.status !== 'failed').length} 张人像素材。人物相似度、声音风格与口型同步效果受模型能力影响，均不保证完全一致。`,
        '可能产生费用，金额以服务商为准；本次最多发起 1 次付费生成请求。确认后开始？'
      ].join(String.fromCharCode(10));
      if (!window.confirm(message)) { setNotice('已取消，未启动收费生成；已载入的脚本项目和台词草稿保留。'); return; }

      let projectId = targetProject?.id;
      if (!projectId) {
        const created = await callReferenceVideo<{ project: ReferenceVideoProject }>('project.create', {
          source: 'text', content: dialogue, title: pastedTitle.trim() || undefined
        });
        targetProject = created.project; projectId = created.project.id;
        setProject(created.project); setDialogueProjectId(projectId);
      } else if (targetProject && dialogue !== (targetProject.dialogueText ?? (targetProject.shots || []).map(shot => (shot.dialogue || '').trim().replace(/^口播[：:]\s*/, '').trim()).filter(line => line && !line.startsWith('仅环境音')).join('\n'))) {
        // 仅已有可编辑项目需要静默保存；保存失败时下面的付费 start 不会发生。
        const saved = await callReferenceVideo<{ project: ReferenceVideoProject }>('project.dialogue.update', { projectId, dialogueText: dialogue });
        targetProject = saved.project; setProject(saved.project);
      }

      const planned = await callReferenceVideo<{ plan: ReferenceCompletePlan }>('project.plan', {
        projectId, mode: 'single-pass', settings: finalSettings, referenceAudioId: referenceAudio?.id
      });
      const plan = planned.plan;
      setProject(current => current?.id === projectId ? { ...current, plan } : current);
      const started = await callReferenceVideo<{ project: ReferenceVideoProject }>('project.start', {
        projectId, planId: plan.id, maxPaidOperations: plan.maxPaidOperations, costConfirmed: true, riskConfirmed: true
      });
      previewTask.current = ''; setPreviewUrl(''); setProject(started.project); setTab('jobs');
      setNotice('整片任务已开始；本次仅提交一次生成请求。');
    });
  }
  function controlComplete(op:'project.pause'|'project.resume') {void run(op,async()=>{const data=await callReferenceVideo<{project:ReferenceVideoProject}>(op,{projectId:project?.id});setProject(data.project);});}
  // 项目或任务切换后立即清空旧成片，防止刷新状态时串用上一个任务的预览。
  useEffect(()=>{previewTask.current='';setPreviewUrl('');},[project?.id,project?.task?.id]);
  useEffect(()=>{const restored=project?.settings ?? project?.plan?.settings ?? DEFAULT_REFERENCE_SETTINGS;const keywords=restored.subtitleKeywords ?? [];setSettings({...restored,subtitleKeywords:keywords});setSubtitleKeywordsText(keywords.join('、'));},[project?.id,project?.settings,project?.plan?.settings]);
  useEffect(()=>{
    if(!project?.id||project.task?.status!=='running')return;let stopped=false,checking=false;const epoch=projectEpoch.current,projectId=project.id;
    const refresh=async()=>{if(checking||busyRef.current)return;checking=true;try{const data=await callReferenceVideo<{project:ReferenceVideoProject}>('project.status',{projectId});if(!stopped&&mounted.current&&epoch===projectEpoch.current)setProject(data.project);}catch(cause){if(!stopped&&mounted.current&&epoch===projectEpoch.current)setError(cause instanceof Error?cause.message:'无法查询整片状态');}finally{checking=false;}};
    const timer=window.setInterval(()=>void refresh(),2500);return()=>{stopped=true;window.clearInterval(timer);};
  },[project?.id,project?.task?.status]);
  useEffect(()=>{
    if(tab!=='jobs'||!project?.task||project.task.mode!=='single-pass'||!generatedReady||previewTask.current===project.task.id)return;
    const id=project.task.id,projectId=project.id,epoch=projectEpoch.current;let stopped=false;previewTask.current=id;setPreviewUrl('');
    void callReferenceVideo<{previewUrl:string}>('project.preview',{projectId,generated:true}).then(data=>{if(!stopped&&mounted.current&&epoch===projectEpoch.current)setPreviewUrl(data.previewUrl);}).catch(cause=>{if(!stopped&&mounted.current&&epoch===projectEpoch.current){previewTask.current='';setError(cause instanceof Error?cause.message:'无法加载完整成片');}});
    return()=>{stopped=true;if(previewTask.current===id)previewTask.current='';};
  },[tab,project?.id,project?.task?.id,project?.task?.status,generatedReady]);

  return <div className='flex min-h-0 min-w-0 flex-1 flex-col bg-background'>
    <header className='flex shrink-0 flex-wrap items-center justify-between gap-3 border-b bg-card px-4 py-4 md:px-6'><div><p className='text-xs text-muted-foreground'>Reference Video</p><h1 className='mt-1 text-lg font-semibold'>本人出镜视频</h1></div><div className='flex flex-wrap items-center gap-2'><span className='text-xs text-muted-foreground'>{hasRunningTask ? '后台任务继续运行' : serviceError ? '本地运行器异常' : !stateChecked ? '模型配置待检查' : activeConfigured ? '模型配置完整' : '模型未配置完整'}</span><Button size='sm' disabled={!!busy || recording} onClick={startNewProject}>新建任务</Button><Button size='sm' disabled={!!busy || recording} onClick={loadProjectHistory}>历史任务</Button><Button size='sm' onClick={() => openSettings('settings')}>大模型设置</Button><Button size='sm' disabled={!!busy || recording} onClick={() => void run('state', syncState)}><RefreshCw />刷新</Button></div></header>
    <p className='mx-auto mt-3 max-w-5xl text-xs text-muted-foreground'>人像、录样和其他素材仅在生成时按需发送给所选服务商。</p><ReferenceTabs tab={tab} setTab={setTab} />
    <div className='min-h-0 flex-1 overflow-y-auto p-4 md:p-6'>
      {showProjectHistory && <section aria-label='历史任务' className='mx-auto mb-4 max-w-5xl border-b pb-4'><div className='mb-2 flex items-center justify-between'><h2 className='font-semibold'>历史任务</h2><Button size='sm' disabled={!!busy} onClick={()=>setShowProjectHistory(false)}>关闭</Button></div>{(hasRunningTask || hasUnconfirmedRequest) && <p role='status' className='mb-2 text-xs text-amber-700'>任务仍在后台运行或结果尚未确认；切换只读取历史项目，不会取消任务或重新提交。</p>}{projectHistory.length ? <ul className='divide-y rounded-md border'>{projectHistory.map(item=><li key={item.id} className='flex flex-wrap items-center justify-between gap-2 p-3'><div className='min-w-0'><p className='truncate text-sm font-medium'>{item.title}</p><p className='text-xs text-muted-foreground'>{item.generatedVideoCount||0} 个已生成视频{item.task?.status ? ' · '+item.task.status : ''}</p></div><Button size='sm' disabled={!!busy || recording} onClick={()=>selectProject(item.id)}>打开任务</Button></li>)}</ul> : <p className='text-sm text-muted-foreground'>暂无历史任务</p>}</section>}
      {(serviceError || (stateChecked && !activeConfigured) || error || notice || (!referenceAudio && tab !== 'setup')) && <div className='mx-auto mb-4 max-w-5xl space-y-2'>
        {serviceError && <Notice text={serviceError} warning />}
        {stateChecked && !activeConfigured && !serviceError && !error && (configurationIssues.length > 0 ? configurationIssues.map((issue, index) => <Notice key={index} text={issue} warning />) : <Notice text='模型配置尚未完整，请检查本机大模型设置后刷新。' warning />)}
        {!referenceAudio && tab !== 'setup' && <Notice text='请上传本人参考图并准备 WAV / MP3 参考声音。' warning />}
        {(error || notice) && <Notice text={error || notice} warning={!!error} />}
      </div>}
      {tab === 'setup' && <ReferenceAssetsPanel nativeAudio onImportMedia={importMedia} onExtractVoice={extractVoice} onPreviewMedia={previewReferenceMedia} assets={assets} busy={!!busy} inFlight={inFlight} configured={completeConfigured || configured} sceneGroup={sceneGroup} setSceneGroup={setSceneGroup} recording={recording} recordingMs={recordingMs} enrolled={enrolled} voice={voice} onRefreshVoice={refreshVoice} onRecoverVoice={recoverVoice} onFiles={importImages} onRemove={removeAsset} onRecord={() => { if (recording) void stopRecording(); else startRecording(); }} onEnroll={enrollVoice} voicePreview={voiceAudition} onVoicePreview={previewVoice} onNext={() => setTab('shots')} />}
      {tab === 'shots' && <div className='mx-auto max-w-5xl space-y-4'><section className='rounded-lg border bg-card p-4 md:p-5'><div className='mb-3 flex flex-wrap items-center justify-between gap-3'><h2 className='font-semibold'>选择历史脚本或粘贴口播内容</h2><span className='text-xs text-muted-foreground'>仅提取最终脚本台词，整片一次生成</span></div><fieldset disabled={!!busy || recording || inFlight} className='min-w-0 space-y-3 disabled:opacity-60'><ScriptSourceFields source={source} setSource={value=>{if(value!==source && prepareScriptSelection())setSource(value);}} history={history} selectedHistoryId={selectedHistoryId} setSelectedHistoryId={value=>{if(value!==selectedHistoryId && prepareScriptSelection()){setSelectedHistoryId(value);setSelectedSnapshotId('');}}} selectedSnapshots={snapshots} selectedSnapshotId={selectedSnapshotId} setSelectedSnapshotId={value=>{if(value!==selectedSnapshotId && prepareScriptSelection())setSelectedSnapshotId(value);}} text={pastedText} setText={setPastedText} title={pastedTitle} setTitle={setPastedTitle} /><div className='flex flex-wrap gap-2'>{source === 'history' && <Button size='sm' onClick={loadHistory}>加载历史脚本</Button>}<Button size='sm' variant='primary' disabled={(source === 'text' ? !pastedText.trim() : !selectedHistoryId)} onClick={createProject}>保存口播项目</Button></div></fieldset></section>
        {(project && dialogueProjectId===project.id || source === 'text' && pastedText.trim()) ? <section className='space-y-4 rounded-lg border bg-card p-4 md:p-5'>
          <h2 className='font-semibold'>{project?.title || pastedTitle || '新建本人出镜任务'} · 整片原生口播</h2>
          {project && dialogueProjectId===project.id && project.task && <p role='status' className='text-sm text-muted-foreground'>{project?.task.mode==='single-pass'?'本项目已启动，修改内容请保存为新项目，避免覆盖已有结果。':'历史逐镜任务仅保留查看与分别保存，不会自动补做或拼接。请在上方新建项目使用整片模式。'}</p>}
          <form onSubmit={event=>{event.preventDefault();saveFullDialogue();}} className='space-y-2'>
            <label htmlFor='reference-full-dialogue' className='block text-sm font-medium'>完整台词（可直接编辑）</label>
            <textarea id='reference-full-dialogue' aria-label='数字人完整台词' aria-describedby='reference-dialogue-help' value={project && dialogueProjectId===project.id ? dialogueDraft : pastedText} onChange={event=>project && dialogueProjectId===project.id ? setDialogueDraft(event.target.value) : setPastedText(event.target.value)} readOnly={dialogueLocked} disabled={!!busy} maxLength={10000} rows={10} className='min-h-56 w-full rounded-md border bg-background p-3 text-sm leading-relaxed read-only:bg-muted'/>
            <div className='flex flex-wrap items-center justify-between gap-2'><p id='reference-dialogue-help' role='status' className='text-xs text-muted-foreground'>{dialogueLocked?'此任务已提交，原台词只读。请新建任务后编辑。':dialogueDirty?'修改将在生成前自动保存。':'可直接编辑；切换页签不会丢失草稿。'} {(project && dialogueProjectId===project.id ? dialogueDraft : pastedText).length}/10000</p>
            {project && !dialogueLocked && <Button size='sm' type='submit' disabled={!!busy||!dialogueDirty||!dialogueDraft.trim()||dialogueDraft.length>10000}>保存台词</Button>}</div>
          </form>
          <fieldset disabled={!!busy||inFlight||Boolean(project?.task)} className='flex flex-wrap gap-4 disabled:opacity-60'>
            <label className='text-sm'>整片画幅<select aria-label='整片画幅' value={settings.aspectRatio} onChange={event=>setSettings(s=>({...s,aspectRatio:event.target.value as ReferenceProjectSettings['aspectRatio']}))} className='ml-2 rounded-md border bg-background px-3 py-2'>{!capabilities.aspectRatios.includes(settings.aspectRatio) && <option value={settings.aspectRatio} disabled>{settings.aspectRatio}（当前模型不支持）</option>}{capabilities.aspectRatios.map(value=><option key={value} value={value}>{value}</option>)}</select></label>
            <label className='text-sm'>模型档位<select aria-label='模型分辨率' value={settings.resolution} onChange={event=>setSettings(s=>({...s,resolution:event.target.value as ReferenceProjectSettings['resolution']}))} className='ml-2 rounded-md border bg-background px-3 py-2'>{!capabilities.resolutions.includes(settings.resolution) && <option value={settings.resolution} disabled>{settings.resolution}（当前模型不支持）</option>}{capabilities.resolutions.map(value=><option key={value} value={value}>{value}</option>)}</select></label>
            <label className='text-sm'>口播语速<select aria-label='口播语速' value={settings.speechRate ?? 'normal'} onChange={event=>setSettings(s=>({...s,speechRate:event.target.value as ReferenceSpeechRate}))} className='ml-2 rounded-md border bg-background px-3 py-2'>{(['slow','normal','fast'] as const).map(rate=><option key={rate} value={rate}>{SPEECH_RATE_LABELS[rate]}</option>)}</select></label>
            <label className='text-sm'>整片时长<select aria-label='整片时长' aria-describedby='reference-narration-timing' value={settings.durationMode==='manual'?settings.durationSec??-1:-1} onChange={event=>setSettings(s=>({...s,durationMode:event.target.value==='-1'?'auto':'manual',durationSec:Number(event.target.value)}))} className='ml-2 rounded-md border bg-background px-3 py-2'><option value={-1}>模型智能时长</option>{Array.from({length:44},(_,i)=>i+2).map(seconds=><option key={seconds} value={seconds}>{seconds}秒</option>)}</select></label>
            <label className='text-sm'>参考声音<select aria-label='整片参考声音' value={referenceAudio?.id||''} onChange={event=>setReferenceAudioId(event.target.value)} className='ml-2 max-w-72 rounded-md border bg-background px-3 py-2'><option value='' disabled>请选择 WAV / MP3 录样</option>{referenceRecordings.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}</select></label>
          </fieldset>
          <p id='reference-narration-timing' aria-label='台词时长预估' aria-live='polite' className='mt-2 text-xs leading-relaxed text-muted-foreground'>{dialogueLocked?'本任务已提交，继续使用原时长与提示词；如需按新规则估算，请新建任务。':narrationTiming.speechUnits?<>预计口播约 {narrationTiming.estimatedSpeechSec} 秒，建议视频 {narrationTiming.recommendedDurationSec} 秒（仅估算，非实测朗读）。</>:'填写台词后按所选语速估算视频时长。'}</p>
          <label className='mt-3 flex items-center gap-2 text-sm'><input aria-label='字幕开关' type='checkbox' checked={settings.subtitles !== false} onChange={event=>setSettings(s=>({...s,subtitles:event.target.checked}))}/>字幕开关</label>{settings.subtitles !== false && <label className='mt-2 block text-sm'>原生字幕重点词<textarea aria-label='原生字幕重点词' value={subtitleKeywordsText} onChange={event=>setSubtitleKeywordsText(event.target.value)} className='mt-1 min-h-20 w-full rounded-md border bg-background p-2' placeholder='可选：输入台词中确实出现的重点词'/></label>}
          {settings.subtitles !== false && project?.plan?.nativeSubtitleKeywords?.length ? <p className='text-xs text-muted-foreground'>本次实际重点：{project?.plan.nativeSubtitleKeywords.join('、')}</p> : null}
          {project?.plan?.promptPreview && <details><summary className='cursor-pointer text-sm'>最近一次规划的完整提示词</summary><pre className='mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded border p-3 text-xs'>{project?.plan.promptPreview}</pre></details>}
          <div className='flex flex-wrap gap-2'><Button variant='primary' disabled={!!busy||recording||inFlight||!canGenerate||dialogueLocked} onClick={generateComplete}><WandSparkles/>一键生成完整视频</Button><Button size='sm' onClick={()=>setTab('jobs')}>查看任务与导出</Button></div>
        </section> : <p className='rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground'>选择脚本或粘贴台词即可生成；无需预先保存项目。参考素材不是要讲的台词。</p>}

      </div>}
      {tab === 'jobs' && <div className='mx-auto max-w-5xl space-y-4'>
        <ReferenceProjectTimeline task={project?.task}/>
        <section className='rounded-lg border bg-card p-4 md:p-5'>
          <h2 className='font-semibold'>{project?.title || '尚未创建项目'} · 完整成片</h2>
          {project?.task?.mode==='single-pass' && typeof project.task.settings.durationSec==='number' && <p className='mt-2 text-xs text-muted-foreground'>本次请求时长：{project.task.settings.durationSec===-1?'模型智能时长':project.task.settings.durationSec+'秒'}{project.task.settings.durationMode==='narration'?' · 按台词估算，不使用样音时长':''}</p>}
          {project?.task?.settings.speechRate && <p className='mt-2 text-xs text-muted-foreground'>本次口播语速：{SPEECH_RATE_LABELS[project.task.settings.speechRate]}</p>}
          <p className='mt-2 text-xs leading-relaxed text-muted-foreground'>这里只保留一个播放器。整片下载后即可预览和保存，不受字幕处理或总状态影响。历史任务只预览首个已有视频，保存时分别导出所有已下载片段，不拼接。</p>
          <div className='mt-3 flex flex-wrap items-center gap-2'>
            <Button size='sm' onClick={()=>setTab('shots')}>返回台词</Button>
            {project&&<Button size='sm' disabled={!!busy} onClick={()=>void run('project.status',refreshCompleteProject)}><RefreshCw/>刷新状态</Button>}
            {project?.task?.status==='running'&&<Button size='sm' disabled={!!busy} onClick={()=>controlComplete('project.pause')}>暂停任务</Button>}
            {project?.task?.mode==='single-pass'&&project.task.status==='paused'&&project.task.resumable&&<Button size='sm' disabled={!!busy} onClick={()=>controlComplete('project.resume')}>按原授权核查并继续</Button>}
            <Button size='sm' disabled={!!busy||!generatedReady} onClick={previewProject}>预览已生成视频</Button>
            <Button size='sm' variant='primary' disabled={!!busy||!generatedReady} onClick={exportProject}><Download/>保存已生成视频</Button>

          </div>
          {previewUrl ? <video aria-label='完整成片预览' controls playsInline preload='metadata' src={previewUrl} onError={event=>{void reportReferenceMediaFailure('video',event.currentTarget.error?.code).then(notifyError);}} style={{aspectRatio:project?.settings?.aspectRatio==='9:16'?'9 / 16':'16 / 9'}} className='mx-auto mt-4 max-h-[70vh] w-full rounded-md border bg-black object-contain'/> : <div className='mt-4 flex min-h-56 items-center justify-center rounded-md border border-dashed bg-muted p-6 text-center text-sm text-muted-foreground'>{project?.task?.status==='succeeded'?'成片已完成，可点击预览完整成片。':'完整成片将在任务完成后显示，过程中无需逐镜操作。'}</div>}
        </section>
      </div>}
    </div>
  </div>;
}

function Notice({ text, warning }: { text: string; warning?: boolean }) {
  return <div role={warning ? 'alert' : 'status'} className={'flex min-w-0 items-start gap-2 break-words rounded-md border p-3 text-sm ' + (warning ? 'border-amber-500/30 bg-amber-500/5 text-amber-800' : 'border-border bg-muted text-muted-foreground')}><CircleAlert className='mt-0.5 h-4 w-4 shrink-0' /><span className='min-w-0 break-all'>{text}</span></div>;
}

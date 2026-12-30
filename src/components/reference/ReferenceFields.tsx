import { reportReferenceMediaFailure } from '../../services/referenceDiagnostics';
import { notifyError } from '../ui/Toast';
import type { ReferenceVideoAsset } from '../../types/referenceVideo';
export type ReferenceTab = 'setup' | 'shots' | 'jobs';

export function ReferenceTabs({ tab, setTab }: { tab: ReferenceTab; setTab: (tab: ReferenceTab) => void }) {
  return (<div className="border-b bg-card px-4 md:px-6"><div className="flex gap-1 overflow-x-auto">{([['setup', '同意与素材'], ['shots', '完整台词'], ['jobs', '任务与导出']] as const).map(([id, label]) => <button key={id} type="button" aria-current={tab === id ? 'step' : undefined} onClick={() => setTab(id)} className={`border-b-2 px-3 py-3 text-sm font-medium ${tab === id ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground'}`}>{label}</button>)}</div></div>);
}

interface Option { id: string; title?: string }
interface HistoryFieldsProps {
  history: Option[]; selectedHistoryId: string; setSelectedHistoryId: (id: string) => void;
  selectedSnapshots: Option[]; selectedSnapshotId: string; setSelectedSnapshotId: (id: string) => void;
}

export function HistoryFields(props: HistoryFieldsProps) {
  return <><div className="min-w-0 flex-1 basis-56"><label className="text-xs text-muted-foreground" htmlFor="history-script">已归属脚本 / 快照</label><select id="history-script" value={props.selectedHistoryId} onChange={(event) => props.setSelectedHistoryId(event.target.value)} className="mt-1 min-h-10 w-full rounded-md border bg-background px-3 text-sm"><option value="">请选择历史脚本</option>{props.history.map((item) => <option key={item.id} value={item.id}>{item.title || item.id}</option>)}</select></div><div className="min-w-0 flex-1 basis-56"><label className="text-xs text-muted-foreground" htmlFor="history-snapshot">指定快照</label><select id="history-snapshot" value={props.selectedSnapshotId} onChange={(event) => props.setSelectedSnapshotId(event.target.value)} className="mt-1 min-h-10 w-full rounded-md border bg-background px-3 text-sm"><option value="">使用脚本当前版本</option>{props.selectedSnapshots.map((item) => <option key={item.id} value={item.id}>{item.title || item.id}</option>)}</select></div></>;
}

export function ScriptSourceFields({ source, setSource, history, selectedHistoryId, setSelectedHistoryId, selectedSnapshots, selectedSnapshotId, setSelectedSnapshotId, text, setText, title, setTitle }: {
  source: 'history' | 'text'; setSource: (value: 'history' | 'text') => void;
  history: Option[]; selectedHistoryId: string; setSelectedHistoryId: (id: string) => void;
  selectedSnapshots: Option[]; selectedSnapshotId: string; setSelectedSnapshotId: (id: string) => void;
  text: string; setText: (value: string) => void; title: string; setTitle: (value: string) => void;
}) {
  return <div className="space-y-3"><div className="flex gap-2">{(['history', 'text'] as const).map((item) => <button key={item} type="button" aria-pressed={source === item} onClick={() => setSource(item)} className="rounded-md border px-3 py-2 text-sm aria-pressed:bg-foreground aria-pressed:text-card">{item === 'history' ? '使用历史脚本' : '直接粘贴脚本'}</button>)}</div>{source === 'history' ? <HistoryFields history={history} selectedHistoryId={selectedHistoryId} setSelectedHistoryId={setSelectedHistoryId} selectedSnapshots={selectedSnapshots} selectedSnapshotId={selectedSnapshotId} setSelectedSnapshotId={setSelectedSnapshotId} /> : <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_220px]"><div><label htmlFor="pasted-script" className="text-xs text-muted-foreground">脚本内容（最多 10000 字）</label><textarea id="pasted-script" maxLength={10000} value={text} onChange={(event) => setText(event.target.value)} className="mt-1 min-h-36 w-full rounded-md border bg-background p-3 text-sm" /><p className="mt-1 text-xs text-muted-foreground">按段落或长度拆镜头，不改写原文。{text.length}/10000</p></div><div><label htmlFor="pasted-title" className="text-xs text-muted-foreground">项目标题（可选）</label><input id="pasted-title" value={title} onChange={(event) => setTitle(event.target.value)} className="mt-1 min-h-10 w-full rounded-md border bg-background px-3 text-sm" /></div></div>}</div>;
}

export function AssetGallery({ assets, busy, onRemove }: { assets: ReferenceVideoAsset[]; busy: boolean; onRemove: (asset: ReferenceVideoAsset) => void }) {
  return <div className="grid gap-2 sm:grid-cols-2">{assets.map((asset) => <div key={asset.id} className="flex min-w-0 items-center gap-3 rounded-md border p-3">{asset.previewUrl ? <img src={asset.previewUrl} onError={() => { void reportReferenceMediaFailure('image').then(notifyError); }} alt={asset.name} className="h-14 w-14 shrink-0 rounded-md border object-cover" /> : <div className="h-14 w-14 shrink-0 rounded-md border bg-muted" />}<div className="min-w-0 flex-1"><p className="truncate text-sm">{asset.name}</p><p className="text-xs text-muted-foreground">{asset.role === 'portrait' ? '人像参考' : `其他参考${asset.sceneGroup ? ` · ${asset.sceneGroup}` : ' · 全镜通用'}`}{asset.isPrimary ? ' · 主图' : ''}</p></div><button type="button" aria-label={`移除 ${asset.name}`} onClick={() => onRemove(asset)} disabled={busy} className="rounded-md px-2 py-2 text-xs hover:bg-muted disabled:opacity-45">移除</button></div>)}</div>;
}

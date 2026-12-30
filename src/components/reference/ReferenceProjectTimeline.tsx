import type { ReferenceProjectStage, ReferenceProjectTask } from '../../types/referenceProject';
const legacyStages: Array<[ReferenceProjectStage,string]> = [['preflight','素材校验'],['voice','生成口播'],['visual','统一画面'],['video','生成视频'],['subtitles','对齐字幕'],['compose','合成成片'],['complete','完成']];
const states = {running:'处理中',paused:'已暂停',failed:'未完成',succeeded:'已完成'};
export function ReferenceProjectTimeline({task}:{task?:ReferenceProjectTask}) {
  const stages:Array<[ReferenceProjectStage,string]>=task && !task.mode?legacyStages:[['preflight','素材校验'],['visual','整理参考'],['video','一次整片生成'],['download','下载原视频'],['subtitles','结果核对'],['complete','完成']];
  const current=task?stages.findIndex(([id])=>id===task.stage):-1;
  return <section aria-label='整片任务状态' className='min-w-0 max-w-full rounded-lg border bg-card p-4 md:p-5'>
    <div className='flex flex-wrap items-center justify-between gap-2'><h3 className='font-semibold'>整片任务进度</h3><p role='status' aria-live='polite' className='text-sm text-muted-foreground'>{task?states[task.status]:'尚未开始'}{task?.stage==='video'&&task.mode!=='single-pass'?' · '+task.completedSegments+'/'+task.totalSegments+' 段（后台自动处理）':''}</p></div>
    <div className='mt-5 overflow-x-auto pb-2'><ol aria-label='整片生成步骤' className='flex min-w-[650px] items-start'>{stages.map(([id,label],index)=>{
      const done=task?.status==='succeeded'||index<current;const active=index===current&&task?.status!=='succeeded';
      const color=done?'border-emerald-600 bg-emerald-600 text-white':active?(task?.status==='running'?'border-primary bg-primary text-primary-foreground':'border-amber-600 bg-amber-50 text-amber-800'):'border-border bg-background text-muted-foreground';
      return <li key={id} aria-current={active?'step':undefined} className='relative flex flex-1 flex-col items-center gap-2 px-1 text-center'>
        {index<stages.length-1&&<span aria-hidden='true' className={'absolute left-1/2 top-4 h-0.5 w-full '+(done?'bg-emerald-600':'bg-border')}/>}
        <span aria-hidden='true' className={'relative z-10 flex h-8 w-8 items-center justify-center rounded-full border-2 text-xs font-semibold '+color}>{done?'✓':index+1}</span>
        <span className={'text-xs '+(active?'font-semibold':'text-muted-foreground')}>{label}</span><span className='sr-only'>{done?'已完成':active?'当前步骤':'待处理'}</span>
      </li>;
    })}</ol></div>
    {task?.mode==='single-pass'&&<p className='mt-3 text-xs text-muted-foreground'>整片生成阶段会提示视频模型生成原生字幕；并非本地烧录，也不保证最终字幕效果。</p>}
    {task&&<p className='mt-3 text-xs text-muted-foreground'>模型档位 {task.settings.resolution} · {task.settings.aspectRatio} · 已使用 {task.paidOperations}/{task.maxPaidOperations} 次授权收费操作（不是费用金额）</p>}
    {task?.providerFailure&&<div className='mt-3 space-y-1 break-words rounded-md border p-3 text-xs'>
      <p>HTTP {task.providerFailure.httpStatus||'未知'} · {task.providerFailure.providerCode||'未返回业务码'}{task.providerFailure.parameter?' · 涉及参数 '+task.providerFailure.parameter:''}</p>
      {task.providerFailure.providerRequestId&&<p className='break-all'>供应商请求编号：{task.providerFailure.providerRequestId}</p>}
      {task.providerFailure?.providerMessage&&<p data-testid='provider-error-detail'>供应商说明（已脱敏）：{task.providerFailure.providerMessage}</p>}
      <p>{task.providerFailure.disposition==='unknown'?'结果未确认，仅核查原请求；不会自动重发。':'供应商已返回拒绝状态；不会自动重发。'}</p>
    </div>}
    {task?.message&&<p role='alert' className='mt-3 break-words rounded-md border border-amber-500/30 p-3 text-sm text-amber-800'>{task.message}</p>}
  </section>;
}

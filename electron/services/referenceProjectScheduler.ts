/** 主进程按账号持有调度，页面卸载不影响任务；每步仍进入现有账号串行队列。 */
export class ReferenceProjectScheduler {
  private readonly active = new Map<string, {stopped:boolean;timer?:ReturnType<typeof setTimeout>}>();
  constructor(private readonly delayMs=1500) {}
  ensure(key:string,advance:()=>Promise<boolean>):void{
    if(this.active.has(key))return;const entry:{stopped:boolean;timer?:ReturnType<typeof setTimeout>}={stopped:false};this.active.set(key,entry);
    const tick=async()=>{
      if(entry.stopped)return;let again=false;try{again=await advance();}catch{/* 权限失效时停止，合法会话从持久化状态恢复。 */}
      if(entry.stopped||!again){if(this.active.get(key)===entry)this.active.delete(key);return;}
      entry.timer=setTimeout(()=>void tick(),this.delayMs);entry.timer.unref?.();
    };
    entry.timer=setTimeout(()=>void tick(),0);entry.timer.unref?.();
  }
  stop(key:string):void{const entry=this.active.get(key);if(entry){entry.stopped=true;if(entry.timer)clearTimeout(entry.timer);this.active.delete(key);}}
}

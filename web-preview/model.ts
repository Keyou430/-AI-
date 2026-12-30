import history from './fixtures.json';
export { history };
export const groups = { portrait: '人物', window: '窗边工作台', shelf: '书架角落' } as const;
export type Group = keyof typeof groups;
export type Scene = Exclude<Group, 'portrait'>;
export type Kind = 'likeness' | 'voice';
export interface RefImage { id: string; name: string; src: string; local?: boolean }
export interface Shot { id: string; title: string; line: string; note: string; scene: Scene; audio: string; heard: boolean; confirmed: boolean }
export interface State { consent: Record<Kind, boolean>; images: Record<Group, RefImage[]>; primary: Record<Group, string>; project: string; shots: Shot[] }
export function initial(): State {
  const refs = (ids: string[], names: string[]) => ids.map((id,i) => ({id, name:names[i], src:'./art/'+id+'.svg'}));
  return {consent:{likeness:false,voice:false},images:{portrait:refs(['front','turn'],['正面','微侧面']),window:refs(['window-a','window-b'],['窗光 · 正向','窗光 · 反向']),shelf:refs(['shelf-a','shelf-b'],['书架 · 左侧','书架 · 右侧'])},primary:{portrait:'front',window:'window-a',shelf:'shelf-a'},project:'',shots:[]};
}
export type Action = { type:'consent'; kind:Kind; granted:boolean } | { type:'add'; group:Group; items:RefImage[] } | {type:'primary'; group:Group; id:string} | {type:'create'; script:string; version:string} | {type:'scene'; shot:string; scene:Scene} | {type:'heard'|'confirm'; shot:string};
export const permitted = (s:State) => s.consent.likeness && s.consent.voice;
export const ready = (s:State) => permitted(s) && s.shots.length>0 && s.shots.every(x=>x.confirmed);
export const selected = (s:State,g:Group) => s.images[g].find(x=>x.id===s.primary[g])!;
export function reduce(s:State,a:Action):State {
  if(a.type==='consent') return {...s,consent:{...s.consent,[a.kind]:a.granted},shots:a.granted?s.shots:s.shots.map(x=>({...x,confirmed:false,heard:a.kind==='voice'?false:x.heard}))};
  if(a.type==='add') {if(!s.consent.likeness || !a.items.length || s.images[a.group].length+a.items.length>8)return s;return {...s,images:{...s.images,[a.group]:[...s.images[a.group],...a.items]}};}
  if(a.type==='primary'){if(!s.images[a.group].some(x=>x.id===a.id)||s.primary[a.group]===a.id)return s;return {...s,primary:{...s.primary,[a.group]:a.id},shots:s.shots.map(x=>a.group==='portrait'||x.scene===a.group?{...x,confirmed:false}:x)};}
  if(a.type==='create'){const script=history.find(x=>x.id===a.script);const v=a.version?script?.versions.find(x=>x.id===a.version):script?.versions[0];if(!script||!v||!permitted(s))return s;return {...s,project:script.title+' / '+v.title,shots:v.shots.map(x=>({...x,scene:x.scene==='window'?'window':'shelf',audio:'./audio/'+x.id+'.wav',heard:false,confirmed:false}))};}
  if(!permitted(s))return s;
  const index=s.shots.findIndex(x=>x.id===a.shot);if(index<0)return s;
  const shot=s.shots[index];let next:Shot;
  // 换景只让画面确认失效，不换音轨，也不清除试听记录。
  if(a.type==='scene')next=a.scene===shot.scene?shot:{...shot,scene:a.scene,confirmed:false};
  else if(a.type==='heard')next={...shot,heard:true};
  else if(shot.heard && (index===0 || s.shots[0].confirmed))next={...shot,confirmed:true};
  else return s;
  return {...s,shots:s.shots.map((x,i)=>i===index?next:x)};
}

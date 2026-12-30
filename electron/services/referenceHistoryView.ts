import type { DBHistoryRecord } from '../db/sqliteService';

// 历史修改轮次只存原文。能识别的分镜提取声音栏；不猜测未标明的台词，交给用户标定。
function historicalShots(raw: string) {
  const blocks = Array.from(raw.matchAll(/【镜头\s*([^|｜】]+)[|｜]([^】]*)】([\s\S]*?)(?=【镜头\s*[^】]+】|$)/g));
  return blocks.map((m, i) => {
    // 显式声音栏可以跨多行；以下一栏目为边界，不能把动作、运镜或分隔线读成台词。
    const body = m[3].replace(/^[\t ]*—{3,}[\t \r]*$/gm, '').trim();
    const fields = [...body.matchAll(/(?:^|\n|[▪•])[\t \uFE0E\uFE0F]*(?:[-*][\t ]*)?(人员动作分工|运镜与拍摄执行标准|声音内容|口播台词|台词)[\t ]*[：:][\t ]*/g)];
    const soundIndex = fields.findIndex(field => ['声音内容', '口播台词', '台词'].includes(field[1]));
    const marked = fields[soundIndex];
    const audioContent = marked ? body.slice(marked.index! + marked[0].length, fields[soundIndex + 1]?.index ?? body.length).trim() : '';
    return {shotNumber:i+1,timeRange:m[2].trim(),audioContent,isAmbientOnly:audioContent.startsWith('仅环境音'),actionDivision:m[3].trim(),cameraExecution:''};
  });
}

export function referenceHistoryItem(row: DBHistoryRecord) {
  return {id:row.id, title:row.title, rawGeneratedScript:row.rawGeneratedScript, parsedStructure:row.parsedStructure,
    snapshots:row.refinementHistory.map(v => ({id:v.id,title:'第 '+v.round+' 轮', rawGeneratedScript:v.scriptSnapshot, parsedStructure:{shots:historicalShots(v.scriptSnapshot)}}))};
}

import type {ReferenceNarrationTiming,ReferenceSpeechRate} from '../../src/types/referenceProject';

// 工程预估值，不是供应商参数或实测速度；预留标点停顿、开口/收尾和8%余量。
const speechUnitsPerSecond:Record<ReferenceSpeechRate,number>={slow:3.5,normal:4.5,fast:5.5};
export function estimateReferenceNarrationTiming(text:string,speechRate:ReferenceSpeechRate='normal'):ReferenceNarrationTiming {
  let speechUnits=0;
  const normalized=text.trim().replace(/^口播[：:]\s*/, '');
  // 数字按保守读法计数；小数点和百分号按发音补足，不误当句末停顿。
  let remaining=normalized.replace(/[0-9]+(?:[.,][0-9]+)*(?:[%％])?/g,token=>{
    speechUnits+=(token.match(/[0-9]/g)||[]).length+(token.match(/[.]/g)||[]).length+(/[%％]/.test(token)?3:0);
    return '';
  });
  remaining=remaining.replace(/[A-Za-z]+(?:['’][A-Za-z]+)*/g,word=>{
    speechUnits+=/^[A-Z]{2,}$/.test(word)?word.length:Math.max(2,Math.ceil(word.length/3));
    return '';
  });
  speechUnits+=(remaining.match(/[\p{L}\p{N}]/gu)||[]).length;
  let pauseSec=0;
  // 连续标点/换行只计一次停顿，避免句号加换行被重复放大。
  for(const group of remaining.match(/[。！？!?，,、：:；;.\r\n]+/g)||[])pauseSec+=/[。！？!?;.；]/.test(group)?0.55:/[\r\n]/.test(group)?0.35:0.22;
  const estimatedSpeechSec=speechUnits?Math.ceil((speechUnits/(speechUnitsPerSecond[speechRate]??speechUnitsPerSecond.normal)+pauseSec)*10)/10:0;
  return {version:1,speechUnits,estimatedSpeechSec,recommendedDurationSec:Math.max(2,Math.ceil(estimatedSpeechSec*1.08+1.2))};
}

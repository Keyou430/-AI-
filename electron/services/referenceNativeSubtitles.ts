const MAX_KEYWORDS = 12;
const MAX_KEYWORD_LENGTH = 20;
const controls = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(31) + String.fromCharCode(127) + ']');
function problem(message: string): never {
  throw Object.assign(new Error(message), { code: 'INVALID_SUBTITLE_KEYWORDS' });
}
export function validateNativeSubtitleKeywords(value: unknown): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_KEYWORDS) problem('字幕重点词须为最多12项的列表');
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') problem('字幕重点词必须为文字');
    const word = item.trim();
    if (!word || Array.from(word).length > MAX_KEYWORD_LENGTH || controls.test(word)) problem('单个字幕重点词须为1～20字，且不能包含控制字符');
    if (!result.includes(word)) result.push(word);
  }
  return result;
}
/** 只从原台词提取可解释的候选，不调用其他模型，也不把候选当成已生成的字幕。 */
export function buildNativeSubtitlePrompt(narration: string, requested?: string[]): { prompt: string; keywords: string[] } {
  if (typeof narration !== 'string' || !narration.trim()) throw Object.assign(new Error('请填写完整口播台词'), {code:'INVALID_NARRATION'});
  if (narration.length > 25000) throw Object.assign(new Error('完整台词与提示词合计超过25000字符，请缩短；不会自动拆段'), {code:'SINGLE_PROMPT_TOO_LONG'});
  const manual = validateNativeSubtitleKeywords(requested) || [];
  if (manual.some(word => !narration.includes(word))) problem('字幕重点词必须来自当前口播台词，请修改后重新规划');
  const newline = String.fromCharCode(10);
  const sentences = narration.split(newline).flatMap(line => line.match(/[^。！？!?；;]+[。！？!?；;]*/gu) || []).map(line => line.trim()).filter(Boolean);
  const keywords = [...manual];
  const add = (word: string) => {
    if (word && Array.from(word).length <= MAX_KEYWORD_LENGTH && narration.includes(word) && !keywords.includes(word) && keywords.length < MAX_KEYWORDS) keywords.push(word);
  };
  for (const sentence of sentences) {
    for (const match of sentence.matchAll(/(?:关键(?:是|在于)?|重点(?:是|在于)?|核心(?:是|在于)?|记住|必须|只需)[：:，, ]*([^，,。！？!?；;：:]+)/gu)) {
      const phrase = match[1].trim();
      if (Array.from(phrase).length >= 2 && Array.from(phrase).length <= 8) add(phrase);
    }
    for (const match of sentence.matchAll(/[0-9]+(?:[.,][0-9]+)?(?:万元|亿元|小时|分钟|公里|个月|百分比|%|％|元|万|亿|年|月|日|天|秒|倍|条|个|人|次|米)?/gu)) add(match[0]);
    for (const match of sentence.matchAll(/[一二三四五六七八九十百千万两]+(?:万元|小时|分钟|个月|元|天|秒|倍|条|次)/gu)) add(match[0]);
  }
  // 外层角引号用于口播标记，字幕采用 JSON 字符串引用；嵌套标点以转义保留，不改变存储的原台词。
  const speech = (value: string) => JSON.stringify(value).slice(1, -1).replaceAll('「', String.fromCharCode(92) + 'u300c').replaceAll('」', String.fromCharCode(92) + 'u300d');
  const lines = sentences.map((sentence,index) => '第' + (index+1) + '句口播：「' + speech(sentence) + '」' + newline + '字幕：' + JSON.stringify(sentence));
  const prompt = [
    '原生画面字幕要求：以下口播和字幕是同一句内容的两种标记，不要重复朗读；转义仅表示原文标点，不朗读反斜杠或样式说明。',
    ...lines,
    '字幕随对应口播逐句显示在画面底部安全区域，简体中文，白字黑描边，重点要求黄色加粗，单次不超过两行；不遮挡人脸或平台水印。',
    keywords.length ? '重点词：' + JSON.stringify(keywords) + '。仅将当前句中实际出现的重点词显示为黄色加粗，其余文字保持白色；每句最多两处且高亮不超过半句，不能整句标黄，也不能把重点词另加进台词。' : '没有额外重点词时保持白色字幕，不凭空增加文案。',
    '只生成视频画面中的原生字幕，不生成字幕说明页或伪造SRT时间轴。',
  ].join(newline);
  return {prompt,keywords};
}

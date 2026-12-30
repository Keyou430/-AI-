import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import ts from 'typescript';

const read = (file: string) => fs.readFile(path.resolve(file), 'utf8');

test('native subtitle UI explains model-rendered subtitles and shows actual planned keywords', async () => {
  const view = await read('src/views/ReferenceVideoView.tsx');
  assert.match(view, /subtitleKeywords/);
  assert.match(view, /nativeSubtitleKeywords/);
  assert.match(view, /promptPreview/);
  assert.match(view, /不保证|无法保证/);
  assert.match(view, /原生字幕/);
  assert.match(view, /parseNativeSubtitleKeywords[\s\S]*controls\.test\(keyword\)[\s\S]*budget > 25000/);
});

test('project header always offers acknowledged new task and history selection', async () => {
  const view = await read('src/views/ReferenceVideoView.tsx');
  assert.match(view, /project\.new/);
  assert.match(view, /acknowledgeActiveTasks:\s*true/);
  assert.match(view, /project\.list/);
  assert.match(view, /project\.select/);
  assert.match(view, /hasUnconfirmedRequest/);
  assert.match(view, /hasRunningTask/);
  assert.match(view, /新建任务/);
  assert.match(view, /历史任务/);
  assert.match(view, /未保存/);
  assert.match(view, /保留|不会取消/);
});

test('project switch invalidates late preview and status responses', async () => {
  const view = await read('src/views/ReferenceVideoView.tsx');
  assert.match(view, /projectEpoch/);
  assert.match(view, /epoch\s*===\s*projectEpoch\.current/);
  assert.match(view, /setPreviewUrl\(''\)/);
});

test('timeline keeps progress and errors without technical subtitle reminders', async () => {
  const timeline = await read('src/components/reference/ReferenceProjectTimeline.tsx');
  assert.match(timeline, /整片任务进度/);
  assert.ok(timeline.includes('task?.message'));
  assert.doesNotMatch(timeline, /原生字幕|并非本地烧录/);
});

test('authorized UI files transpile without TypeScript syntax diagnostics', async () => {
  for (const file of ['src/views/ReferenceVideoView.tsx', 'src/components/reference/ReferenceProjectTimeline.tsx']) {
    const source = await read(file);
    const result = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 }, reportDiagnostics: true });
    assert.deepEqual(result.diagnostics?.filter(item => item.category === ts.DiagnosticCategory.Error), [], file);
  }
});

test('history project switching remains available while a task is running or unconfirmed', async () => {
  const view = await read('src/views/ReferenceVideoView.tsx');
  assert.doesNotMatch(view, /disabled=\{!!busy \|\| recording \|\| hasRunningTask \|\| hasUnconfirmedRequest\} onClick=\{\(\)=>selectProject/);
  assert.doesNotMatch(view, /function selectProject\(projectId:string\) \{ if\(busyRef\.current\|\|recording\|\|hasRunningTask\|\|hasUnconfirmedRequest\)return;/);
  assert.match(view, /selectProject\(projectId:string\) \{ if\(busyRef\.current\|\|recording\)return;/);
  assert.match(view, /任务仍在后台运行或结果尚未确认/);
});

test('history selection restores project settings with plan fallback and clears stale keywords', async () => {
  const view = await read('src/views/ReferenceVideoView.tsx');
  assert.match(view, /project\?\.settings \?\? project\?\.plan\?\.settings/);
  assert.match(view, /subtitleKeywords:\s*\[\]/);
});

test('new task requires only busy or recording, and preserves returned background flags', async () => {
  const view = await read('src/views/ReferenceVideoView.tsx');
  assert.match(view, /function startNewProject\(\) \{ if\(busyRef\.current\|\|recording\)return;/);
  assert.doesNotMatch(view, /function startNewProject\(\) \{ if\(busyRef\.current\|\|recording\|\|hasUnconfirmedRequest\)return;/);
  assert.match(view, /project\.new[\s\S]*hasRunningTask:boolean;hasUnconfirmedRequest:boolean/);
  assert.match(view, /setHasRunningTask\(data\.hasRunningTask\);setHasUnconfirmedRequest\(data\.hasUnconfirmedRequest\)/);
});

test('history selection opens jobs directly when the selected project already has video', async () => {
  const view = await read('src/views/ReferenceVideoView.tsx');
  assert.match(view, /setTab\(data\.project\?\.generatedVideoCount \? 'jobs' : 'shots'\)/);
});

test('native keyword textarea preserves raw separators until generation', async () => {
  const view = await read('src/views/ReferenceVideoView.tsx');
  assert.match(view, /value=\{subtitleKeywordsText\}/);
  assert.match(view, /const \[subtitleKeywordsText, setSubtitleKeywordsText\]/);
  assert.match(view, /onChange=\{event=>setSubtitleKeywordsText\(event\.target\.value\)\}/);
  assert.doesNotMatch(view, /onChange=\{event=>setSettings\(current=>\(\{\.\.\.current,subtitleKeywords:parseNativeSubtitleKeywords/);
});

test('native keyword validation runs inside the generation callback and reports errors through run', async () => {
  const view = await read('src/views/ReferenceVideoView.tsx');
  assert.match(view, /function generateComplete\(\)[\s\S]*void run\('project\.start',\s*async\s*\(\)\s*=>\s*\{/);
  assert.match(view, /const nativeSubtitleKeywords = settings\.subtitles === false \? \[\] : parseNativeSubtitleKeywords\(subtitleKeywordsText\)/);
  assert.match(view, /const finalSettings:[\s\S]*subtitleKeywords:\s*nativeSubtitleKeywords[\s\S]*settings:\s*finalSettings/);
  assert.match(view, /parseNativeSubtitleKeywords[\s\S]*throw new Error/);
});

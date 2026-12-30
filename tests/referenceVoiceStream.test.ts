import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReferenceProvider } from '../electron/services/referenceProviderAdapter';
import { DashScopeReferenceProvider } from '../electron/services/referenceModelRuntime';
import { createLocalReferenceRuntime } from '../electron/services/referenceLocalRuntime';
import { referenceProfileId } from '../electron/services/referenceProviderRouting';
import type { ReferenceRouting } from '../electron/services/referenceProviderTypes';
import { RuntimeLogger } from '../electron/services/runtimeLogger';

const lf = String.fromCharCode(10);
const secret = 'stream-test-secret-not-for-logs';
const privateText = '私密试听台词，不得写入日志';
const profile = { role: 'voice' as const, protocol: 'dashscope-cosyvoice' as const, endpoint: 'https://workspace.cn-beijing.maas.aliyuncs.com', model: 'cosyvoice-v3.5-plus', apiKey: secret };
const input = { model: profile.model, providerId: 'voice-fixture', text: privateText };
const wav = Buffer.alloc(48);
wav.write('RIFF', 0); wav.writeUInt32LE(40, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22); wav.writeUInt32LE(24000, 24); wav.writeUInt32LE(48000, 28);
wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(4, 40);
const audioDataUrl = 'data:audio/wav;base64,' + wav.toString('base64');
const event = (output: unknown, eol = lf) => 'event:result' + eol + 'data:' + JSON.stringify({ output }) + eol + eol;
function complete(eol = lf) {
  return ': keepalive' + eol + eol + event({ type: 'sentence-begin', original_text: privateText }, eol)
    + event({ type: 'sentence-synthesis', audio: { data: wav.subarray(0, 25).toString('base64') } }, eol)
    + event({ type: 'sentence-synthesis', audio: { data: wav.subarray(25).toString('base64') } }, eol)
    + event({ audio: { data: '', url: 'http://unused.example/audio.wav?signature=' + secret }, finish_reason: 'stop' }, eol);
}
function stream(text: string, chunkSize = 7): Response {
  const bytes = Buffer.from(text); let offset = 0;
  return new Response(new ReadableStream({ pull(controller) {
    if (offset === bytes.length) { controller.close(); return; }
    const next = Math.min(offset + chunkSize, bytes.length); controller.enqueue(bytes.subarray(offset, next)); offset = next;
  } }), { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });
}

for (const eol of [lf, String.fromCharCode(13, 10), String.fromCharCode(13)]) test('SSE returns a complete local WAV across UTF-8 and event boundaries: ' + JSON.stringify(eol), async () => {
  let requests = 0;
  const provider = createReferenceProvider(profile, async (url, init) => {
    requests++; assert.equal(String(url), profile.endpoint + '/api/v1/services/audio/tts/SpeechSynthesizer');
    assert.equal(new Headers(init?.headers).get('X-DashScope-SSE'), 'enable');
    assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + secret);
    assert.equal(init?.redirect, 'error');
    assert.deepEqual(JSON.parse(String(init?.body)), { model: profile.model, input: { text: privateText, voice: input.providerId, format: 'wav', sample_rate: 24000 } });
    return stream(complete(eol));
  });
  assert.deepEqual(await provider.previewVoice(input), { audioDataUrl }); assert.equal(requests, 1);
});

test('legacy native CosyVoice entry shares the streaming synthesis path', async () => {
  const provider = new DashScopeReferenceProvider('cosyvoice', profile.endpoint, secret, profile.model, async (_url, init) => {
    assert.equal(new Headers(init?.headers).get('X-DashScope-SSE'), 'enable'); return stream(complete());
  });
  assert.deepEqual(await provider.previewVoice(input), { audioDataUrl });
});

const cases = [
  { name: 'truncated audio without stop', text: event({ audio: { data: wav.toString('base64') } }), code: 'PROVIDER_AUDIO_STREAM_INCOMPLETE' },
  { name: 'empty completed stream', text: event({ finish_reason: 'stop' }), code: 'PROVIDER_AUDIO_URL_MISSING' },
  { name: 'invalid JSON', text: 'data:{invalid' + lf + lf, code: 'PROVIDER_RESPONSE_NOT_JSON' },
  { name: 'invalid base64', text: event({ audio: { data: '!!!!' }, finish_reason: 'stop' }), code: 'PROVIDER_AUDIO_STREAM_INVALID' },
  { name: 'non-WAV payload', text: event({ audio: { data: Buffer.from(secret).toString('base64') }, finish_reason: 'stop' }), code: 'PROVIDER_AUDIO_STREAM_INVALID' },
  { name: 'upstream error after partial audio', text: event({ audio: { data: wav.subarray(0, 25).toString('base64') } }) + 'event:error' + lf + 'data:' + JSON.stringify({ code: 'InvalidParameter', message: secret }) + lf + lf, code: 'PROVIDER_BUSINESS_ERROR' },
  { name: 'error event without code', text: 'event:error' + lf + 'data:' + JSON.stringify({ message: secret }) + lf + lf, code: 'PROVIDER_BUSINESS_ERROR' },
  { name: 'untrusted URL without audio', text: event({ audio: { url: 'https://unapproved.example/audio.wav' }, finish_reason: 'stop' }), code: 'PROVIDER_AUDIO_HOST_REJECTED' },
];
for (const fixture of cases) test('SSE fails closed without retry: ' + fixture.name, async () => {
  let calls = 0; const provider = createReferenceProvider(profile, async () => { calls++; return stream(fixture.text); });
  await assert.rejects(provider.previewVoice(input), (error: any) => { assert.equal(error.code, fixture.code); assert.equal(error.message.includes(secret), false); return true; });
  assert.equal(calls, 1);
});

test('an aborted response body remains AbortError and never triggers resubmission', async () => {
  let calls = 0; const provider = createReferenceProvider(profile, async () => {
    calls++; return new Response(new ReadableStream({ start(controller) { controller.error(new DOMException('cancelled', 'AbortError')); } }), { headers: { 'Content-Type': 'text/event-stream' } });
  });
  await assert.rejects(provider.previewVoice(input), { name: 'AbortError' }); assert.equal(calls, 1);
});

for (const op of ['voice.preview', 'shot.audio']) for (const success of [true, false]) test(op + ' streaming persistence and request protection: success=' + success, async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'voice-stream-'));
  t.after(async () => { assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); await fs.rm(directory, { recursive: true, force: true }); });
  const logger = new RuntimeLogger(path.join(directory, 'logs')); const id = referenceProfileId(profile);
  const routing: ReferenceRouting = { active: { voice: id, frame: '', video: '' }, profiles: { [id]: profile } };
  let synthesisCalls = 0; let downloads = 0;
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/customization')) { const body = JSON.parse(String(init?.body)); return Response.json({ output: body.input.action === 'create_voice' ? { voice_id: input.providerId } : { status: 'OK' } }); }
    if (String(url).endsWith('/SpeechSynthesizer')) { synthesisCalls++; return stream(success ? complete() : event({ audio: { data: wav.subarray(0, 20).toString('base64') } })); }
    downloads++; throw new Error('Streaming synthesis must not download an unrelated audio URL');
  };
  const options = { dataDirectory: path.join(directory, 'runtime'), ownerId: 'fixture-owner', fetch: fetchImpl, logger };
  let runtime = createLocalReferenceRuntime(options); const call = (request: Record<string, unknown>) => runtime.call({ ...request, referenceRouting: routing });
  await call({ op: 'consent.set', scope: 'voice', granted: true, noticeVersion: 'test', purpose: 'offline', requestId: 'consent' });
  const voice = await call({ op: 'voice.enroll', audio: audioDataUrl, requestId: 'enroll', costConfirmed: true });
  const request = { op, voiceId: voice.voiceId, text: privateText, requestId: 'synthesis-once', costConfirmed: true };
  if (success) {
    const result = await call(request); assert.equal(result.content, audioDataUrl); assert.ok(result.assetId);
    assert.deepEqual(await call(request), result); runtime = createLocalReferenceRuntime(options);
    assert.deepEqual(await call(request), result);
    assert.equal((await call({ op: 'asset.get', assetId: result.assetId })).content, audioDataUrl);
  } else {
    await assert.rejects(call(request), (error: any) => error.code === 'PROVIDER_ERROR');
    await assert.rejects(call(request), (error: any) => error.code === 'SUBMISSION_UNKNOWN');
    runtime = createLocalReferenceRuntime(options); await assert.rejects(call(request), (error: any) => error.code === 'SUBMISSION_UNKNOWN');
  }
  assert.equal(synthesisCalls, 1); assert.equal(downloads, 0);
  const logs = (await Promise.all((await fs.readdir(path.join(directory, 'logs'))).map(file => fs.readFile(path.join(directory, 'logs', file), 'utf8')))).join('');
  for (const value of [secret, privateText, audioDataUrl, wav.toString('base64')]) assert.equal(logs.includes(value), false);
  if (!success) assert.ok(logs.includes('PROVIDER_AUDIO_STREAM_INCOMPLETE'));
});
test('complete final event is accepted at EOF without a trailing blank line', async () => {
  const provider = createReferenceProvider(profile, async () => stream(complete().trimEnd()));
  assert.deepEqual(await provider.previewVoice(input), { audioDataUrl });
});

test('completed audio cancels the SSE reader without waiting for the connection to close', async () => {
  let cancelled = false;
  const provider = createReferenceProvider(profile, async () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(Buffer.from(complete())); },
    cancel() { cancelled = true; },
  }), { headers: { 'Content-Type': 'text/event-stream' } }));
  assert.deepEqual(await provider.previewVoice(input), { audioDataUrl }); assert.equal(cancelled, true);
});

test('a URL-only completed SSE result still uses the unchanged approved-host validation', async () => {
  const assetUrl = 'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/audio.wav?signature=fixture';
  const provider = createReferenceProvider(profile, async () => stream(event({ audio: { url: assetUrl }, finish_reason: 'stop' })));
  assert.deepEqual(await provider.previewVoice(input), { assetUrl });
});

test('an oversized SSE event is rejected before JSON parsing or any retry', async () => {
  let calls = 0; const provider = createReferenceProvider(profile, async () => {
    calls++; return stream('data:' + 'x'.repeat(70 * 1024 * 1024), 72 * 1024 * 1024);
  });
  await assert.rejects(provider.previewVoice(input), (error: any) => error.code === 'PROVIDER_AUDIO_TOO_LARGE');
  assert.equal(calls, 1);
});
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createReferenceProvider } from '../electron/services/referenceProviderAdapter';
import { createLocalReferenceRuntime } from '../electron/services/referenceLocalRuntime';
import { referenceProfileId } from '../electron/services/referenceProviderRouting';
import type { ReferenceRouting } from '../electron/services/referenceProviderTypes';
import { RuntimeLogger, summarizeRuntimeError } from '../electron/services/runtimeLogger';

const secret = 'fixture-key-not-for-logs';
const privateText = 'private-preview-text-not-for-logs';
const profile = { role: 'voice' as const, protocol: 'dashscope-cosyvoice' as const, endpoint: 'https://workspace.cn-beijing.maas.aliyuncs.com', model: 'cosyvoice-v3.5-plus', apiKey: secret };
const assetUrl = 'https://dashscope-result-bj.oss-cn-beijing.aliyuncs.com/audio.wav?signature=private-signature';
const audio = 'data:audio/wav;base64,' + Buffer.from('RIFF-offline-wave-fixture').toString('base64');
const input = { model: profile.model, providerId: 'fixture-voice', text: privateText };

test('CosyVoice non-streaming HTTP contract preserves the approved signed audio URL', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const provider = createReferenceProvider(profile, async (url, init) => {
    calls.push({ url: String(url), init });
    return Response.json({ output: { audio: { data: '', url: assetUrl }, finish_reason: 'stop' }, usage: { characters: 4 }, request_id: 'offline-fixture' });
  });
  assert.deepEqual(await provider.previewVoice(input), { assetUrl });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, profile.endpoint + '/api/v1/services/audio/tts/SpeechSynthesizer');
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), { model: profile.model, input: { text: privateText, voice: input.providerId, format: 'wav', sample_rate: 24000 } });
  assert.equal(calls[0].init?.redirect, 'error');
});

const failures: Array<{ name: string; response: () => Response; code: string; status?: number }> = [
  { name: 'HTTP 200 HTML', response: () => new Response('<html>' + secret + '</html>'), code: 'PROVIDER_RESPONSE_NOT_JSON', status: 200 },
  { name: 'HTTP 200 null', response: () => Response.json(null), code: 'PROVIDER_RESPONSE_INVALID', status: 200 },
  { name: 'HTTP 200 array', response: () => Response.json([]), code: 'PROVIDER_RESPONSE_INVALID', status: 200 },
  { name: 'HTTP 429 JSON', response: () => Response.json({ code: 'Throttling', message: secret }, { status: 429 }), code: 'PROVIDER_HTTP_ERROR', status: 429 },
  { name: 'HTTP 502 text', response: () => new Response(secret, { status: 502 }), code: 'PROVIDER_HTTP_ERROR', status: 502 },
  { name: 'HTTP 200 business error', response: () => Response.json({ code: 'InvalidParameter', message: secret, request_id: privateText }), code: 'PROVIDER_BUSINESS_ERROR' },
  { name: 'HTTP 200 missing audio', response: () => Response.json({ output: {} }), code: 'PROVIDER_AUDIO_URL_MISSING' },
  { name: 'HTTP 200 empty audio URL', response: () => Response.json({ output: { audio: { url: '' } } }), code: 'PROVIDER_AUDIO_URL_MISSING' },
  { name: 'HTTP 200 malformed URL', response: () => Response.json({ output: { audio: { url: privateText } } }), code: 'PROVIDER_AUDIO_URL_INVALID' },
  { name: 'HTTP audio URL remains blocked', response: () => Response.json({ output: { audio: { url: assetUrl.replace('https:', 'http:') } } }), code: 'PROVIDER_AUDIO_URL_INSECURE' },
  { name: 'unapproved HTTPS host remains blocked', response: () => Response.json({ output: { audio: { url: 'https://unapproved.example/audio.wav?key=' + secret } } }), code: 'PROVIDER_AUDIO_HOST_REJECTED' },
  { name: 'credential-bearing URL remains blocked', response: () => Response.json({ output: { audio: { url: assetUrl.replace('https://', 'https://user:' + secret + '@') } } }), code: 'PROVIDER_AUDIO_URL_UNSAFE' },
  { name: 'URL fragment remains blocked', response: () => Response.json({ output: { audio: { url: assetUrl + '#' + secret } } }), code: 'PROVIDER_AUDIO_URL_UNSAFE' },
];

for (const fixture of failures) test('voice response diagnostics: ' + fixture.name, async () => {
  let requests = 0;
  const provider = createReferenceProvider(profile, async () => { requests++; return fixture.response(); });
  await assert.rejects(provider.previewVoice(input), (error: any) => {
    assert.equal(error.code, fixture.code);
    if (fixture.status !== undefined) assert.equal(error.status, fixture.status);
    const logged = JSON.stringify(summarizeRuntimeError(error));
    for (const value of [secret, privateText, 'private-signature', assetUrl]) assert.equal(logged.includes(value), false);
    return true;
  });
  assert.equal(requests, 1, 'a diagnostic failure must never resend a paid request');
});

for (const op of ['voice.preview', 'shot.audio']) test(op + ' reports the safe failure and preserves paid-request protection across restart', async t => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'voice-response-'));
  t.after(async () => { assert.equal(path.dirname(directory), path.resolve(os.tmpdir())); await fs.rm(directory, { recursive: true, force: true }); });
  const logger = new RuntimeLogger(path.join(directory, 'logs'));
  const profileId = referenceProfileId(profile);
  const routing: ReferenceRouting = { active: { voice: profileId, frame: '', video: '' }, profiles: { [profileId]: profile } };
  let synthesisCalls = 0;
  let downloadCalls = 0;
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/customization')) {
      const request = JSON.parse(String(init?.body));
      return Response.json({ output: request.input.action === 'create_voice' ? { voice_id: 'fixture-voice' } : { status: 'OK' } });
    }
    if (String(url).endsWith('/SpeechSynthesizer')) { synthesisCalls++; return Response.json({ output: {}, message: secret }); }
    downloadCalls++;
    throw new Error('No asset download is allowed without an approved URL');
  };
  const options = { dataDirectory: path.join(directory, 'runtime'), ownerId: 'fixture-owner', fetch: fetchImpl, logger };
  let runtime = createLocalReferenceRuntime(options);
  const call = (request: Record<string, unknown>) => runtime.call({ ...request, referenceRouting: routing });
  await call({ op: 'consent.set', scope: 'voice', granted: true, noticeVersion: 'test', purpose: 'offline test', requestId: 'consent' });
  const voice = await call({ op: 'voice.enroll', audio, requestId: 'enroll', costConfirmed: true });
  const request = { op, voiceId: voice.voiceId, text: privateText, requestId: 'failed-synthesis', costConfirmed: true };
  await assert.rejects(call(request), (error: any) => error.code === 'PROVIDER_ERROR' && error.message.includes('供应商未返回可用的音频下载地址'));
  await assert.rejects(call(request), (error: any) => error.code === 'SUBMISSION_UNKNOWN');
  runtime = createLocalReferenceRuntime(options);
  await assert.rejects(call(request), (error: any) => error.code === 'SUBMISSION_UNKNOWN');
  assert.equal(synthesisCalls, 1);
  assert.equal(downloadCalls, 0);
  const files = await fs.readdir(path.join(directory, 'logs'));
  const logs = (await Promise.all(files.map(file => fs.readFile(path.join(directory, 'logs', file), 'utf8')))).join('');
  const entries = logs.trim().split(String.fromCharCode(10)).map(line => JSON.parse(line));
  assert.ok(entries.some(entry => entry.event === 'reference.model.failed' && entry.kind === op && entry.error?.code === 'PROVIDER_AUDIO_URL_MISSING'));
  for (const value of [secret, privateText, audio, 'Authorization']) assert.equal(logs.includes(value), false);
});
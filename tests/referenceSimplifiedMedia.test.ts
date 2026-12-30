import assert from 'node:assert/strict';
import test from 'node:test';
import { validateVoiceRange, validateReferenceVideoBatch, parseReferenceProbe } from '../electron/services/referenceMediaImport';
import { validateReferenceS2VInputs, uploadReferenceS2VInputs, uploadNativeReferenceInputs } from '../electron/services/referenceVideoUpload';
import { createReferenceProvider, validateNativeSingleVideoProfile } from '../electron/services/referenceProviderAdapter';
import { getReferenceVideoCapabilities } from '../electron/shared/referenceVideoCapabilities';

const data = (mime: string, size: number) => `data:${mime};base64,${Buffer.alloc(size).toString('base64')}`;
const nativeProfile = { protocol: 'dashscope-happywan' as const, endpoint: 'https://ws.example.maas.aliyuncs.com', apiKey: 'fixture', model: 'happywan-prime' };

test('voice extraction accepts 2–45 seconds and source inspection starts at 2 seconds', () => {
  assert.deepEqual(validateVoiceRange(60_000, 0, 2_000, true), { startMs: 0, endMs: 2_000 });
  assert.deepEqual(validateVoiceRange(60_000, 0, 45_000, true), { startMs: 0, endMs: 45_000 });
  assert.throws(() => validateVoiceRange(60_000, 0, 1_999, true));
  assert.throws(() => validateVoiceRange(60_000, 0, 45_001, true));
  const probe = (duration: string) => parseReferenceProbe({ format: { duration }, streams: [{ codec_type: 'audio', codec_name: 'mp3' }] }, '.mp3', 1024, 'voiceSource');
  assert.equal(probe('2').durationMs, 2_000);
  assert.throws(() => probe('1.999'));
});

test('reference video limits are per item and by duration/count, not aggregate bytes', () => {
  validateReferenceVideoBatch([
    { durationMs: 22_500, size: 200 * 1024 * 1024 },
    { durationMs: 22_500, size: 200 * 1024 * 1024 },
  ]);
  assert.throws(() => validateReferenceVideoBatch([{ durationMs: 2_000, size: 200 * 1024 * 1024 + 1 }]));
  assert.throws(() => validateReferenceVideoBatch(Array.from({ length: 11 }, () => ({ durationMs: 2_000, size: 1 }))));
  assert.throws(() => validateReferenceVideoBatch([{ durationMs: 45_001, size: 1 }]));
  assert.throws(() => validateReferenceVideoBatch([{ durationMs: 30_000, size: 1 }, { durationMs: 15_001, size: 1 }]));
});

test('native reference audio accepts MP3 and WAV while legacy S2V limits remain separate', () => {
  assert.doesNotThrow(() => validateReferenceS2VInputs({ imageUrl: 'https://assets.example.test/image.png', audioUrl: data('audio/mpeg', 1024) }));
  assert.doesNotThrow(() => validateReferenceS2VInputs({ imageUrl: 'https://assets.example.test/image.png', audioUrl: data('audio/wav', 1024) }));
  assert.throws(() => validateReferenceS2VInputs({ imageUrl: 'https://assets.example.test/image.png', audioUrl: data('audio/ogg', 128) }));
  let policies = 0;
  let uploads = 0;
  const fetchImpl = (async () => { uploads++; return new Response(null, { status: 200 }); }) as typeof fetch;
  return uploadReferenceS2VInputs({ imageUrl: 'https://assets.example.test/image.png', audioUrl: 'https://assets.example.test/audio.mp3' }, async () => { policies++; return {}; }, fetchImpl).then(result => {
    assert.equal(result.ossResourceResolve, false);
    assert.equal(policies, 0);
    assert.equal(uploads, 0);
  });
});

test('native inline media stays direct below 5 MiB and mixed URLs upload only large MP3/WAV data', async () => {
  const urls = Array.from({ length: 49 }, (_, i) => `https://assets.example.test/${i}.png`);
  let policyCalls = 0;
  let uploadCalls = 0;
  const unusedFetch = (async () => { uploadCalls++; return new Response(null, { status: 200 }); }) as typeof fetch;
  const smallAudio = data('audio/mp3', 1024);
  const small = await uploadNativeReferenceInputs({ imageUrl: 'https://assets.example.test/main.png', audioUrl: smallAudio, referenceImageDataUrls: urls }, async () => { policyCalls++; return {}; }, unusedFetch);
  assert.equal(small.imageUrl, 'https://assets.example.test/main.png');
  assert.equal(small.audioUrl, smallAudio);
  assert.equal(small.referenceImageUrls.length, 49);
  assert.equal(small.ossResourceResolve, false);
  assert.equal(policyCalls, 0);
  assert.equal(uploadCalls, 0);
  await assert.rejects(uploadNativeReferenceInputs({ imageUrl: 'https://assets.example.test/main.png', audioUrl: 'https://assets.example.test/audio.mp3', referenceImageDataUrls: [...urls, 'https://assets.example.test/too-many.png'] }, async () => ({}), unusedFetch));

  for (const mime of ['audio/mpeg', 'audio/mp3', 'audio/wav']) {
    let policies = 0;
    const uploadedTypes: string[] = [];
    const nativeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      assert.equal(init?.method, 'POST');
      const form = init?.body as FormData;
      uploadedTypes.push((form.get('file') as Blob).type);
      return new Response(null, { status: 200 });
    }) as typeof fetch;
    const remoteImage = 'https://assets.example.test/remote.png';
    const result = await uploadNativeReferenceInputs({ imageUrl: remoteImage, audioUrl: data(mime, 4 * 1024 * 1024) }, async () => {
      policies++;
      return { data: { upload_host: 'https://dashscope-cn-beijing.oss-cn-beijing.aliyuncs.com', upload_dir: 'tmp/native', oss_access_key_id: 'fixture', policy: 'fixture', signature: 'fixture', x_oss_object_acl: 'private', x_oss_forbid_overwrite: 'true' } };
    }, nativeFetch);
    assert.equal(result.imageUrl, remoteImage);
    assert.match(result.audioUrl, /^oss:\/\/tmp\/native\//);
    assert.equal(result.ossResourceResolve, true);
    assert.equal(policies, 1);
    assert.deepEqual(uploadedTypes, [mime]);
  }
});

test('public native profile preflight validates exact models but remains compatible without model', () => {
  const base = { protocol: 'dashscope-happywan', endpoint: 'https://ws.example.maas.aliyuncs.com' };
  assert.doesNotThrow(() => validateNativeSingleVideoProfile(base));
  for (const model of ['happywan', 'happywan-prime', 'happywan-prime-us']) assert.doesNotThrow(() => validateNativeSingleVideoProfile({ ...base, model }));
  assert.throws(() => validateNativeSingleVideoProfile({ ...base, model: 'happywan-test' }), (error: any) => error.code === 'HAPPYWAN_MODEL_UNSUPPORTED');
});

test('shared capability matrix keeps 4K on Prime and UHD/DCI at 4K only', () => {
  assert.equal(getReferenceVideoCapabilities('happywan').resolutions.includes('4K'), false);
  assert.equal(getReferenceVideoCapabilities('happywan-prime', '4K').aspectRatios.includes('UHD'), true);
  assert.equal(getReferenceVideoCapabilities('happywan-prime', '720P').aspectRatios.includes('DCI'), false);
  assert.equal(getReferenceVideoCapabilities('happywan-prime-us', '4K').resolutions.includes('4K'), true);
});

test('native provider preserves smart duration and exact resolution/aspect ratio; legacy protocol rejects native-only values', async () => {
  const requests: Array<{ url: string; body: any }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return new Response(JSON.stringify({ output: { task_id: 'task-1' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;
  const provider = createReferenceProvider(nativeProfile, fetchImpl);
  await provider.submitShot({ imageUrl: 'https://assets.example.test/image.png', audioUrl: 'https://assets.example.test/audio.mp3', nativeAudio: true, resolution: '4K', aspectRatio: 'DCI', durationSec: -1, prompt: 'native whole video', riskConfirmed: true });
  assert.equal(requests[0].body.parameters.duration, -1);
  assert.equal(requests[0].body.parameters.resolution, '4K');
  assert.equal(requests[0].body.parameters.ratio, 'DCI');
  const standard = createReferenceProvider({ ...nativeProfile, model: 'happywan' }, fetchImpl);
  await assert.rejects(standard.submitShot({ imageUrl: 'https://assets.example.test/image.png', audioUrl: 'https://assets.example.test/audio.mp3', nativeAudio: true, resolution: '4K', aspectRatio: '16:9', durationSec: 3, prompt: 'native whole video', riskConfirmed: true }));
  assert.equal(requests.length, 1);
  const legacy = createReferenceProvider({ ...nativeProfile, protocol: 'reference-v1' as const }, fetchImpl);
  await assert.rejects(legacy.submitShot({ imageUrl: 'x', audioUrl: 'y', nativeAudio: true, resolution: '4K', aspectRatio: 'DCI', durationSec: -1, prompt: 'native whole video', riskConfirmed: true }));
});

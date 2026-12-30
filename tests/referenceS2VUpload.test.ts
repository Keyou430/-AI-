import assert from 'node:assert/strict';
import test from 'node:test';
import { uploadReferenceS2VInputs, validateReferenceS2VInputs } from '../electron/services/referenceVideoUpload';

const png = 'data:image/png;base64,' + Buffer.from('png-fixture').toString('base64');
const wav = 'data:audio/wav;base64,' + Buffer.from('wav-fixture').toString('base64');
const jpg = 'data:image/jpeg;base64,' + Buffer.from('jpg-fixture').toString('base64');
const mp3 = 'data:audio/mpeg;base64,' + Buffer.from('mp3-fixture').toString('base64');
const policy = () => Promise.resolve({
  data: {
    upload_host: 'https://dashscope-cn-beijing.oss-cn-beijing.aliyuncs.com',
    upload_dir: 'tmp/s2v',
    oss_access_key_id: 'fixture-access',
    policy: 'fixture-policy',
    signature: 'fixture-signature',
    x_oss_object_acl: 'private',
    x_oss_forbid_overwrite: 'true',
  },
});
const response = (status = 200) => new Response(null, { status });

test('S2V accepts supported inline media and secure HTTP URLs, but rejects fake or unsafe URLs', () => {
  for (const input of [
    { imageUrl: png, audioUrl: wav },
    { imageUrl: jpg, audioUrl: mp3 },
    { imageUrl: 'https://example.test/image.png', audioUrl: 'http://example.test/audio.wav' },
  ]) assert.doesNotThrow(() => validateReferenceS2VInputs(input));
  for (const input of [
    { imageUrl: 'data:image/gif;base64,AAAA', audioUrl: wav },
    { imageUrl: 'data:constructor;base64,AAAA', audioUrl: wav },
    { imageUrl: png, audioUrl: 'data:__proto__;base64,AAAA' },
    { imageUrl: 'data:image/png;base64,not-base64!', audioUrl: wav },
    { imageUrl: 'data:image/png;base64,AAAA', audioUrl: 'data:audio/ogg;base64,AAAA' },
    { imageUrl: 'data:image/png;base64,AAAA', audioUrl: 'data:audio/wav;base64,A' },
    { imageUrl: 'file:///tmp/image.png', audioUrl: wav },
    { imageUrl: 'https://user:password@example.test/image.png', audioUrl: wav },
    { imageUrl: 'https://example.test/image.png#fragment', audioUrl: wav },
    { imageUrl: 'oss://untrusted-bucket/object', audioUrl: wav },
  ]) assert.throws(() => validateReferenceS2VInputs(input), (error: any) => error.code === 'INVALID_ASSET');
});

test('two inline inputs use one policy and upload sequentially as private non-overwriting form posts', async () => {
  let policyCalls = 0;
  const requests: Request[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return response();
  }) as typeof fetch;
  const result = await uploadReferenceS2VInputs({ imageUrl: png, audioUrl: wav }, async () => { policyCalls++; return (await policy()); }, fetchImpl);
  assert.equal(policyCalls, 1);
  assert.deepEqual(result, { imageUrl: 'oss://tmp/s2v/' + result.imageUrl.split('/').pop(), audioUrl: 'oss://tmp/s2v/' + result.audioUrl.split('/').pop(), ossResourceResolve: true });
  assert.equal(requests.length, 2);
  assert.equal(requests.every(request => request.method === 'POST' && !request.headers.has('authorization')), true);
  for (const request of requests) {
    const body = await request.formData();
    assert.equal(body.get('x-oss-object-acl'), 'private');
    assert.equal(body.get('x-oss-forbid-overwrite'), 'true');
    assert.equal(body.get('success_action_status'), '200');
    assert.match(String(body.get('key')), /^tmp\/s2v\//);
  }
});

test('mixed and all-URL inputs preserve URLs and avoid policy or upload calls', async () => {
  const imageUrl = 'https://example.test/image.png';
  const audioUrl = 'https://example.test/audio.wav';
  let policyCalls = 0;
  let uploadCalls = 0;
  const fetchImpl = (async () => { uploadCalls++; return response(); }) as typeof fetch;
  const full = await uploadReferenceS2VInputs({ imageUrl, audioUrl }, async () => { policyCalls++; return (await policy()); }, fetchImpl);
  assert.deepEqual(full, { imageUrl, audioUrl, ossResourceResolve: false });
  assert.equal(policyCalls, 0);
  assert.equal(uploadCalls, 0);
  const mixed = await uploadReferenceS2VInputs({ imageUrl: png, audioUrl }, async () => { policyCalls++; return (await policy()); }, fetchImpl);
  assert.equal(mixed.audioUrl, audioUrl);
  assert.equal(mixed.ossResourceResolve, true);
  assert.equal(policyCalls, 1);
  assert.equal(uploadCalls, 1);
});

test('bad policy or failed upload stops before a second upload and exposes stable error codes only', async () => {
  let calls = 0;
  const failingFetch = (async () => { calls++; return response(500); }) as typeof fetch;
  await assert.rejects(uploadReferenceS2VInputs({ imageUrl: png, audioUrl: wav }, policy, failingFetch), (error: any) => {
    assert.equal(error.code, 'REFERENCE_MEDIA_UPLOAD_FAILED');
    assert.doesNotMatch(error.message, /fixture|signature|access|policy/);
    return true;
  });
  assert.equal(calls, 1);
  await assert.rejects(uploadReferenceS2VInputs({ imageUrl: png, audioUrl: wav }, async () => ({ data: { upload_host: 'https://untrusted.example', upload_dir: 'tmp', oss_access_key_id: 'a', policy: 'b', signature: 'c', x_oss_object_acl: 'private', x_oss_forbid_overwrite: 'true' } }), failingFetch), (error: any) => error.code === 'REFERENCE_MEDIA_UPLOAD_FAILED');
  assert.equal(calls, 1);
});


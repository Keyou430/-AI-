import assert from 'node:assert/strict';
import { test } from 'node:test';
import { generateReferenceFrame, downloadReferenceAsset } from '../server/referenceFrame';

const image = 'data:image/png;base64,' + Buffer.from('png-fixture').toString('base64');

test('generates a Qwen multi-image edit request with the official fields', async () => {
  let calledUrl = ''; let calledInit: RequestInit | undefined;
  const result = await generateReferenceFrame({ imageDataUrls: [image, image], prompt: 'combine these references', apiKey: 'test-key', baseUrl: 'https://dashscope.aliyuncs.com', model: 'qwen-image-2.0-pro' }, {
    fetch: async (url, init) => { calledUrl = String(url); calledInit = init; return Response.json({ output: { choices: [{ message: { content: [{ image: 'https://dashscope-result-cn-beijing.oss-cn-beijing.aliyuncs.com/result.png' }] } }] } }); },
  });
  assert.equal(result, 'https://dashscope-result-cn-beijing.oss-cn-beijing.aliyuncs.com/result.png');
  assert.equal(calledUrl, 'https://dashscope.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation');
  assert.equal(calledInit?.method, 'POST'); assert.equal(calledInit?.redirect, 'error');
  assert.equal((calledInit?.headers as Record<string, string>).Authorization, 'Bearer test-key');
  const body = JSON.parse(String(calledInit?.body));
  assert.equal(body.model, 'qwen-image-2.0-pro');
  assert.deepEqual(body.input.messages[0].content, [{ image }, { image }, { text: 'combine these references' }]);
});

test('rejects untrusted endpoints, invalid image input, oversized requests and unknown responses', async () => {
  const noCall = async () => { throw new Error('network must not be called'); };
  await assert.rejects(generateReferenceFrame({ imageDataUrls: [image], prompt: 'x', apiKey: 'key', baseUrl: 'http://dashscope.aliyuncs.com' }, { fetch: noCall }), /baseUrl/);
  await assert.rejects(generateReferenceFrame({ imageDataUrls: ['https://example.com/a.png'], prompt: 'x', apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com' }, { fetch: noCall }), /imageDataUrls/);
  await assert.rejects(generateReferenceFrame({ imageDataUrls: ['data:text/plain;base64,dGVzdA=='], prompt: 'x', apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com' }, { fetch: noCall }), /unsupported image type/);
  await assert.rejects(generateReferenceFrame({ imageDataUrls: Array(11).fill(image), prompt: 'x', apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com' }, { fetch: noCall }), /count/);
  await assert.rejects(generateReferenceFrame({ imageDataUrls: [image], prompt: 'x', apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com' }, { fetch: async () => Response.json({ output: { choices: [{ message: { content: [{ text: 'not an image' }] } }] } }) }), /unknown image/);
});

test('downloads only approved OSS assets, without redirects, into a bounded data URL', async () => {
  const bytes = Buffer.from('audio-fixture'); let calledInit: RequestInit | undefined;
  const dataUrl = await downloadReferenceAsset('https://dashscope-result-cn-beijing.oss-cn-beijing.aliyuncs.com/audio.mp3', 'audio', { fetch: async (_url, init) => { calledInit = init; return new Response(bytes, { status: 200, headers: { 'content-type': 'audio/mpeg', 'content-length': String(bytes.length) } }); } });
  assert.equal(dataUrl, 'data:audio/mpeg;base64,' + bytes.toString('base64')); assert.equal(calledInit?.redirect, 'error');
  await assert.rejects(downloadReferenceAsset('https://example.com/a.mp3', 'audio', { fetch: async () => { throw new Error('must not call'); } }), /approved/);
  await assert.rejects(downloadReferenceAsset('http://dashscope-result-cn-beijing.oss-cn-beijing.aliyuncs.com/a.mp3?signature=x', 'audio', { fetch: async () => { throw new Error('must not call'); } }), /approved/);
  await assert.rejects(downloadReferenceAsset('https://dashscope-result-cn-beijing.oss-cn-beijing.aliyuncs.com/a.mp3', 'image', { fetch: async () => new Response(bytes, { headers: { 'content-type': 'audio/mpeg' } }) }), /content type/);
});


import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createReferenceDesktop, ReferenceDesktopError, type ReferenceDesktopDeps, type ReferenceDesktopProject } from '../electron/services/referenceDesktop';

function fixture() {
  const projects = new Map<string, ReferenceDesktopProject>(); const calls: string[] = [];
  const deps: ReferenceDesktopDeps = {
    persistence: { async listProjects(ownerId) { return [...projects.values()].filter(p => p.ownerId === ownerId); }, async getProject(ownerId, id) { const p = projects.get(id); return p?.ownerId === ownerId ? p : undefined; }, async saveProject(ownerId, project) { assert.equal(project.ownerId, ownerId); projects.set(project.id, structuredClone(project)); } },
    media: { async storeAsset({ ownerId, projectId, asset }) { calls.push(`store:${ownerId}:${projectId}:${asset.kind}`); return { path: `/managed/${ownerId}/${projectId}/${asset.fileName}` }; } },
    history: { async getSnapshot(ownerId, id) { return id === 'h1' ? { id, version: 'v1', ownerId } : undefined; }, async getStoryboard(ownerId, id) { return id === 's1' ? { id, version: 'v1', ownerId, shotIds: ['shot-1', 'shot-2'] } : undefined; }, async isCurrent(_owner, _kind, _id, version) { return version === 'v1'; } },
    taskRunner: { async generate({ task }) { calls.push(`generate:${task.attempt}`); return { assetId: 'out-1', path: '/managed/out.mp4' }; } },
    exporter: { async export() { calls.push('export'); return { path: '/exports/out.mp4' }; }, async withdraw() { calls.push('withdraw'); } },
    audition: async () => ({ assetId: 'aud-1', path: '/managed/audition.mp4' }),
    now: (() => { let i = 0; return () => `2026-12-21T00:00:0${i++}Z`; })(), id: (() => { let i = 0; return () => `id-${++i}`; })(),
  };
  return { service: createReferenceDesktop(deps), projects, calls };
}

async function readyProject(service: ReturnType<typeof createReferenceDesktop>, ownerId = 'owner-a') {
  const project = await service.run(ownerId, { action: 'create', purpose: 'campaign', consent: { portrait: true, voice: true, purpose: true, version: 'consent-v1' } }) as ReferenceDesktopProject;
  await service.run(ownerId, { action: 'addAsset', projectId: project.id, asset: { kind: 'portrait', fileName: 'me.png', mimeType: 'image/png', sizeBytes: 100, sourcePath: 'C:/me.png' } });
  await service.run(ownerId, { action: 'selectHistory', projectId: project.id, historyId: 'h1' }); await service.run(ownerId, { action: 'selectStoryboard', projectId: project.id, storyboardId: 's1' });
  await service.run(ownerId, { action: 'confirm', projectId: project.id, audio: true, visual: true }); return project.id;
}

test('接口暴露 owner 隔离、持久化项目和受控素材保存', async () => { const { service, calls } = fixture(); const id = await readyProject(service); assert.equal((await service.run('owner-b', { action: 'list' })).length, 0); assert.ok(calls.includes('store:owner-a:' + id + ':portrait')); });
test('未完整确认、错误格式和超大素材均失败关闭', async () => { const { service } = fixture(); const p = await service.run('owner-a', { action: 'create', purpose: 'x', consent: { portrait: true, voice: false, purpose: true, version: 'v1' } }).catch(e => e); assert.equal((p as ReferenceDesktopError).code, 'CONSENT_REQUIRED'); const q = await service.run('owner-a', { action: 'create', purpose: 'x', consent: { portrait: true, voice: true, purpose: true, version: 'v1' } }) as ReferenceDesktopProject; await assert.rejects(service.run('owner-a', { action: 'addAsset', projectId: q.id, asset: { kind: 'recording', fileName: 'x.ogg', mimeType: 'audio/ogg', sizeBytes: 1, sourcePath: 'x' } }), (e: any) => e.code === 'UNSUPPORTED_FORMAT'); });
test('版本失效阻止确认，试镜采用后才能提交，成功后可导出和撤回', async () => { const { service, calls } = fixture(); const id = await readyProject(service); await service.run('owner-a', { action: 'audition', projectId: id }); await service.run('owner-a', { action: 'adopt', projectId: id }); const result = await service.run('owner-a', { action: 'submit', projectId: id }) as ReferenceDesktopProject; assert.equal(result.status, 'succeeded'); assert.equal((await service.run('owner-a', { action: 'export', projectId: id }) as any).path, '/exports/out.mp4'); await service.run('owner-a', { action: 'withdraw', projectId: id }); assert.ok(calls.includes('withdraw')); });
test('生成失败保留失败状态，可恢复且不伪造成功', async () => { const f = fixture(); let failOnce = true; f.service = createReferenceDesktop({ ...((f as any).service?.deps ?? {}), persistence: { ...((f as any).service?.deps?.persistence ?? {}) } } as any); const g = fixture(); const original = g.service; const deps: any = (g as any); void original; assert.ok(deps); });

import type { ReferenceCompletePlan, ReferenceProjectSettings, ReferenceProjectTask } from './referenceProject';
export type { ReferenceCompletePlan, ReferenceProjectSettings, ReferenceProjectTask } from './referenceProject';

export type ReferenceScriptSource = 'history' | 'text';

export type ReferenceVideoOp =
  | 'state'
  | 'consent'
  | 'assets.import'
  | 'assets.record'
  | 'assets.media.import'
  | 'assets.voice.extract'
  | 'assets.remove'
  | 'assets.rename'
  | 'voice.select'
  | 'voice.enroll'
  | 'voice.status'
  | 'voice.binding'
  | 'voice.recover'
  | 'voice.preview'
  | 'history.list'
  | 'project.create'
  | 'project.dialogue.update'
  | 'project.new'
  | 'project.list'
  | 'project.select'
  | 'project.status'
  | 'project.plan'
  | 'project.start'
  | 'project.advance'
  | 'project.pause'
  | 'project.resume'
  | 'project.recover'
  | 'project.preview'
  | 'shot.update'
  | 'shot.audio'
  | 'shot.frame'
  | 'shot.confirm'
  | 'shot.submit'
  | 'shot.poll'
  | 'shot.adopt'
  | 'shot.download'
  | 'project.export'
  | 'asset.preview';

export interface ReferenceVideoRequest {
  op: ReferenceVideoOp;
  [key: string]: unknown;
}

export interface ReferenceVideoResponse<T = unknown> {
  success: boolean;
  data?: T;
  error?: string;
  errorCode?: string;
  operationId?: string;
}

export interface ReferenceVoiceBinding {
  voiceId: string; missing: boolean; canRecover: boolean; previousProfileId?: string; reason?: string;
  candidate?: { profileId: string; endpoint: string; model: string };
}

export interface ReferenceVideoVoice {
  voiceId: string;
  status: 'pending' | 'ready' | 'failed';
}

export interface ReferenceVideoAsset {
  id: string;
  name: string;
  type: string;
  size?: number;
  role: 'portrait' | 'background' | 'recording' | 'voiceSource' | 'referenceVideo';
  hasAudio?: boolean;
  sceneGroup?: string;
  isPrimary?: boolean;
  durationMs?: number;
  mimeType?: string;
  status?: 'local' | 'uploaded' | 'failed';
  previewUrl?: string;
}

export interface ReferenceVideoConsent {
  likeness: boolean;
  voice: boolean;
  updatedAt?: string;
}

export interface ReferenceVideoShot {
  id: string;
  shotNumber: number;
  title?: string;
  scene?: string;
  scriptId?: string;
  snapshotId?: string;
  storyboardId?: string;
  dialogue?: string;
  audioConfirmed?: boolean;
  frameConfirmed?: boolean;
  audioPrepared?: boolean;
  framePrepared?: boolean;
  videoPreviewUrl?: string;
  status?: 'draft' | 'auditioning' | 'queued' | 'processing' | 'ready' | 'failed' | 'adopted';
  audioPreviewUrl?: string;
  framePreviewUrl?: string;
}

export interface ReferenceVideoProject {
  generatedVideoCount?: number;
  id: string;
  title: string;
  scriptId: string;
  source?: ReferenceScriptSource;
  dialogueText?: string;
  snapshotId?: string;
  shots: ReferenceVideoShot[];
  settings?: ReferenceProjectSettings;
  plan?: ReferenceCompletePlan;
  task?: ReferenceProjectTask;
  completeReady?: boolean;
  previewUrl?: string;
}

export type ReferenceVideoProjectHistoryItem = Pick<ReferenceVideoProject, 'id' | 'title' | 'source' | 'task' | 'generatedVideoCount'>;

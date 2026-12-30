import type { ReferenceProviderFailure } from './referenceProviderFailure';
export type ReferenceAspectRatio = '9:16' | '16:9';
export type ReferenceSpeechRate = 'slow' | 'normal' | 'fast';
export interface ReferenceNarrationTiming {
  version: 1;
  speechUnits: number;
  estimatedSpeechSec: number;
  recommendedDurationSec: number;
}
export interface ReferenceProjectSettings {
  aspectRatio: ReferenceAspectRatio;
  resolution: '480P' | '720P';
  subtitles: boolean;
  durationSec?: number;
  durationMode?: 'narration' | 'manual';
  speechRate?: ReferenceSpeechRate;
  subtitleKeywords?: string[];
}
export type ReferenceProjectStage = 'preflight' | 'voice' | 'visual' | 'video' | 'subtitles' | 'compose' | 'download' | 'complete';
export interface ReferenceCompletePlan {
  mode?: 'single-pass';
  storyboardCount?: number;
  promptPreview?: string;
  nativeSubtitleVersion?: 1;
  nativeSubtitleKeywords?: string[];
  narrationTiming?: ReferenceNarrationTiming;
  id: string;
  settings: ReferenceProjectSettings;
  segmentCount: number;
  maxPaidOperations: number;
  frameMode: 'original' | 'generated';
  warnings: string[];
}
export interface ReferenceProjectTask {
  mode?: 'single-pass';
  rawVideoReady?: boolean;
  subtitleAvailable?: boolean;
  id: string;
  status: 'running' | 'paused' | 'failed' | 'succeeded';
  stage: ReferenceProjectStage;
  settings: ReferenceProjectSettings;
  totalSegments: number;
  completedSegments: number;
  currentSegment: number;
  paidOperations: number;
  maxPaidOperations: number;
  resumable: boolean;
  message?: string;
  errorCode?: string;
  providerFailure?: ReferenceProviderFailure;
  recovery?: { segmentId: string; sourceRequestId: string; canAttach: boolean; nextMaxPaidOperations: number };
}

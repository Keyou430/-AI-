export type ReferenceRole = 'voice' | 'frame' | 'video';
export type ReferenceProtocol = 'dashscope-cosyvoice' | 'dashscope-image' | 'dashscope-happywan' | 'dashscope-wan-s2v' | 'reference-v1';
export type ReferenceCredentialSource = 'own' | 'llm' | 'image' | 'voice';
export interface ReferenceModelInput { protocol: ReferenceProtocol; endpoint: string; model: string; credentialSource: ReferenceCredentialSource; apiKey?: string }
export type ReferenceSettingsInput = Record<ReferenceRole, ReferenceModelInput>;
export type ReferenceSettings = Record<ReferenceRole, Omit<ReferenceModelInput, 'apiKey'> & {keyConfigured: boolean}>;
export interface ResolvedReferenceModel { role: ReferenceRole; protocol: ReferenceProtocol; endpoint: string; model: string; apiKey: string }
/** 仅主进程/服务间传递。归档在原有加密配置中，UI 只读取公开状态。 */
export interface ReferenceRouting { active: Record<ReferenceRole, string>; profiles: Record<string, ResolvedReferenceModel> }

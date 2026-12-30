import { useMemo } from 'react';
import { Button } from './ui/Button';
import type { ProviderSettingsInput } from '../../electron/services/providerTypes';
import { REFERENCE_DEFAULTS } from '../../electron/services/referenceProviderConfig';

type ReferenceRole = 'voice' | 'frame' | 'video';
type ReferenceProtocol =
  | 'dashscope-cosyvoice'
  | 'dashscope-image'
  | 'dashscope-happywan'
  | 'dashscope-wan-s2v'
  | 'reference-v1';
type CredentialSource = 'own' | 'llm' | 'image' | 'voice';

interface ReferenceProviderItem {
  protocol: ReferenceProtocol;
  endpoint: string;
  model: string;
  credentialSource: CredentialSource;
  apiKey?: string;
  keyConfigured?: boolean;
}

type ReferenceProviderMap = Record<ReferenceRole, ReferenceProviderItem>;
type ReferenceSettingsInput = ProviderSettingsInput & { reference?: Partial<ReferenceProviderMap> };

interface ReferenceProviderFieldsProps {
  input: ProviderSettingsInput;
  onChange: (patch: Partial<ProviderSettingsInput>) => void;
}

const roleTitles: Record<ReferenceRole, string> = {
  voice: '本人音色与口播',
  frame: '分镜确认图',
  video: '对口型视频',
};

const protocolOptions: Record<ReferenceRole, readonly { value: ReferenceProtocol; label: string }[]> = {
  voice: [
    { value: 'dashscope-cosyvoice', label: '百炼 CosyVoice' },
    { value: 'reference-v1', label: '自定义 / reference-v1' },
  ],
  frame: [
    { value: 'dashscope-image', label: '百炼图像模型' },
    { value: 'reference-v1', label: '自定义 / reference-v1' },
  ],
  video: [
    { value: 'dashscope-happywan', label: '百炼 HappyWan' },
    { value: 'dashscope-wan-s2v', label: '百炼 Wan-S2V' },
    { value: 'reference-v1', label: '自定义 / reference-v1' },
  ],
};

const credentialOptions: Record<ReferenceRole, readonly { value: CredentialSource; label: string }[]> = {
  voice: [
    { value: 'own', label: '本项密钥' },
    { value: 'llm', label: '复用大模型密钥' },
    { value: 'image', label: '复用图像密钥' },
  ],
  frame: [
    { value: 'own', label: '本项密钥' },
    { value: 'llm', label: '复用大模型密钥' },
    { value: 'image', label: '复用图像密钥' },
    { value: 'voice', label: '复用声音参考密钥' },
  ],
  video: [
    { value: 'own', label: '本项密钥' },
    { value: 'llm', label: '复用大模型密钥' },
    { value: 'image', label: '复用图像密钥' },
    { value: 'voice', label: '复用声音参考密钥' },
  ],
};

const emptyItem = (role: ReferenceRole): ReferenceProviderItem => ({
  protocol: protocolOptions[role][0].value,
  endpoint: '',
  model: '',
  credentialSource: 'own',
});

function copyItem(value: Partial<ReferenceProviderItem> | undefined, role: ReferenceRole): ReferenceProviderItem {
  return { ...emptyItem(role), ...value };
}

function originOf(value: string): string {
  try {
    return new URL(value).origin;
  } catch {
    return '';
  }
}

function sourceEndpoint(source: CredentialSource, input: ProviderSettingsInput, reference: ReferenceProviderMap): string {
  if (source === 'llm') return input.llmBaseUrl;
  if (source === 'image') return input.imageEndpoint || '';
  if (source === 'voice') return reference.voice.endpoint;
  return '';
}

function ReferenceProviderCard({
  role,
  item,
  input,
  reference,
  onUpdate,
  onReset,
}: {
  role: ReferenceRole;
  item: ReferenceProviderItem;
  input: ProviderSettingsInput;
  reference: ReferenceProviderMap;
  onUpdate: (patch: Partial<ReferenceProviderItem>) => void;
  onReset: () => void;
}) {
  const reuseOrigin = item.credentialSource === 'own' ? '' : originOf(sourceEndpoint(item.credentialSource, input, reference));
  const endpointOrigin = originOf(item.endpoint);
  const hasOriginMismatch = item.credentialSource !== 'own' && !!endpointOrigin && !!reuseOrigin && endpointOrigin !== reuseOrigin;

  return (
    <section className="space-y-4 border-t border-border pt-4 first:border-t-0 first:pt-0" aria-labelledby={`reference-${role}-title`}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 id={`reference-${role}-title`} className="section-title">{roleTitles[role]}</h3>
          <p className="mt-1 text-xs text-muted-foreground">
            {role === 'voice' ? '用本人样音创建音色，再朗读所选台词。' : role === 'frame' ? '用人物与背景多图生成可核对的画面。' : '用确认画面和已试听音轨生成视频。'}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">{role !== 'voice' && <Button size="sm" variant="secondary" disabled={!reference.voice.endpoint} onClick={() => onUpdate({endpoint:reference.voice.endpoint,credentialSource:'voice',apiKey:''})}>复用音色服务地址与密钥</Button>}<Button size="sm" variant="ghost" onClick={onReset}>恢复默认</Button></div>
      </div>

      <div className="grid min-w-0 gap-4 md:grid-cols-2">
        <label className="block space-y-1.5 text-xs font-medium text-muted-foreground">
          协议
          <select className="field" value={item.protocol} onChange={event => onUpdate({ protocol: event.target.value as ReferenceProtocol })}>
            {protocolOptions[role].map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="block space-y-1.5 text-xs font-medium text-muted-foreground">
          模型 ID
          <input className="field" type="text" autoComplete="off" value={item.model} placeholder="自由填写模型 ID" onChange={event => onUpdate({ model: event.target.value })} />
        </label>
        <label className="block space-y-1.5 text-xs font-medium text-muted-foreground md:col-span-2">
          HTTPS 基础地址
          <input className="field" type="url" inputMode="url" autoComplete="off" value={item.endpoint} placeholder="https://业务空间.地域.maas.aliyuncs.com" onChange={event => onUpdate({ endpoint: event.target.value })} />
        </label>
        <label className="block space-y-1.5 text-xs font-medium text-muted-foreground">
          密钥来源
          <select className="field" value={item.credentialSource} onChange={event => onUpdate({ credentialSource: event.target.value as CredentialSource, ...(event.target.value !== 'own' ? { apiKey: '' } : {}) })}>
            {credentialOptions[role].map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </label>
        <label className="block space-y-1.5 text-xs font-medium text-muted-foreground">
          本项 API 密钥
          <input className="field" type="password" autoComplete="new-password" disabled={item.credentialSource !== 'own'} value={item.apiKey || ''} placeholder={item.credentialSource === 'own' ? '留空保留同一地址已保存的密钥' : '当前使用所选来源的密钥'} onChange={event => onUpdate({ apiKey: event.target.value })} />
        </label>
      </div>

      <div className="space-y-1 text-xs text-muted-foreground">
        <p>仅同源地址可以复用密钥；切换到新协议时，需要对应的协议适配。</p>
        {item.protocol === 'reference-v1' && <p>reference-v1 是本项目标准适配网关，不是第三方通用 API。</p>}
        {hasOriginMismatch && <p role="alert" className="text-destructive">当前密钥来源与本项基础地址不是同源地址，不允许复用，请填写本项密钥。</p>}
      </div>
    </section>
  );
}

export function ReferenceProviderFields({ input, onChange }: ReferenceProviderFieldsProps) {
  const referenceInput = input as ReferenceSettingsInput;
  const reference = useMemo<ReferenceProviderMap>(() => ({
    voice: copyItem(referenceInput.reference?.voice || (REFERENCE_DEFAULTS as Partial<ReferenceProviderMap>).voice, 'voice'),
    frame: copyItem(referenceInput.reference?.frame || (REFERENCE_DEFAULTS as Partial<ReferenceProviderMap>).frame, 'frame'),
    video: copyItem(referenceInput.reference?.video || (REFERENCE_DEFAULTS as Partial<ReferenceProviderMap>).video, 'video'),
  }), [referenceInput.reference]);

  const updateRole = (role: ReferenceRole, patch: Partial<ReferenceProviderItem>) => {
    const nextReference = { ...reference, [role]: { ...reference[role], ...patch } };
    onChange({ reference: nextReference } as Partial<ProviderSettingsInput>);
  };

  const resetRole = (role: ReferenceRole) => {
    const defaults = REFERENCE_DEFAULTS as Partial<ReferenceProviderMap>;
    updateRole(role, copyItem(defaults[role], role));
  };

  return (
    <div className="space-y-5">
      <div>
        <h2 className="section-title">本人出镜模型</h2>
        <p className="mt-1 text-xs text-muted-foreground">在原有加密设置中保存。百炼仅为默认，可切换兼容地址与模型；新协议通过适配网关接入。</p>
      </div>
      {(['voice', 'frame', 'video'] as const).map(role => (
        <ReferenceProviderCard key={role} role={role} item={reference[role]} input={input} reference={reference} onUpdate={patch => updateRole(role, patch)} onReset={() => resetRole(role)} />
      ))}
    </div>
  );
}


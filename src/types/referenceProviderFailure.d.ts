/** 仅含校验、限长及脱敏后的诊断字段，不包含原始响应或请求头。 */
export interface ReferenceProviderFailure {
  disposition: 'rejected' | 'unknown';
  httpStatus?: number;
  providerCode?: string;
  /** 经密钥、原请求文本、地址及路径脱敏的供应商说明，最多512字符。 */
  providerMessage?: string;
  providerRequestId?: string;
  /** 仅表示错误文字提及该字段，不代表供应商确认此参数错误。 */
  parameter?: string;
}

// Only the public projection goes into Pinia. A pending key is kept in the
// settings dialog until explicit Save and is never sent for a format check.
export function aiDraft(s={}) {
  const command=String(s['ai.provider_cmd']||'');
  const route=['@platform','@midi-api'].includes(command)?command:'';
  return {enabled:s['ai.enabled']===true,route,command:route?'':command,
    source:route&&s['ai.source']!=='manual'?'environment':'manual',
    endpoint:String(s['ai.endpoint']||''),model:String(s['ai.model']||''),
    key:'',forget:false,available:false,stored:false,error:''};
}
export function aiFields(draft){
  const manual=draft.route&&draft.source==='manual';
  return {'ai.enabled':draft.enabled===true,'ai.provider_cmd':draft.route||draft.command.trim(),
    'ai.source':manual?'manual':'environment',
    'ai.endpoint':manual?draft.endpoint.trim():'','ai.model':manual?draft.model.trim():''};
}
export function aiIssue(draft) {
  if (!draft.route && ['@platform','@midi-api'].includes(draft.command.trim())) return 'command';
  if (draft.route && draft.source==='manual' && !draft.forget && draft.key &&
      !/^[\x21-\x7e]{1,4096}$/.test(draft.key)) return 'key-value';
  return '';
}
export function aiChange(draft){
  if(draft.forget)return {action:'forget'};
  if(draft.route&&draft.source==='manual'&&draft.key)return {action:'replace',value:draft.key};
  return {action:'keep'};
}
export function aiPreview(draft){
  const fields=aiFields(draft);
  return [fields['ai.provider_cmd'],{source:fields['ai.source'],endpoint:fields['ai.endpoint'],
    model:fields['ai.model'],action:aiChange(draft).action}];
}
export const AI_ERRORS={
  'not-configured':'请设置自备程序或平台',
  command:'请检查自备程序路径和参数',
  endpoint:'请检查平台地址、协议及模型设置',
  'key-storage':'本机凭据保护不可用，请改用启动环境或检查系统密钥服务。',
  'key-address':'之前的密钥绑定了另一个接口。请输入新密钥，或勾选移除已存密钥。',
  'key-value':'请仅填写密钥本身，不要添加空格、换行或 Bearer 前缀。',
  save:'设置保存失败'
};
